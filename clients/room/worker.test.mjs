import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Disconnected } from './connection.mjs';
import { bindCode, perform, verify } from './worker/adapter.mjs';
import { Journal } from './worker/journal.mjs';
import { listen, snapshot } from './worker/listen.mjs';

const direct = (id, text = 'mp:check') => ({ id, text, from: 'peer', to: 'local', owner: null, reply: null });
const idea = id => ({ ...direct(id), to: null });

function setup(t, items, options = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'mp-journal-'));
  const grant = { id: 'grant', actor: 'local', peer: 'peer', jobs: 1, expires: Date.now() + 8000, ...options };
  let journal;
  function open() {
    journal?.close();
    journal = new Journal(folder);
    journal.acquire();
    return journal;
  }
  open().start(grant);
  t.after(() => {
    journal.close();
    rmSync(folder, { recursive: true, force: true });
  });
  const calls = [];
  let cursor = 0;
  const add = item => { item.revision = ++cursor; items.push(item); };
  for (const item of items) item.revision = ++cursor;
  function query(req) {
    calls.push(req);
    if (req.op === 'list') return structuredClone({ kind: 'inbox', actor: grant.actor, cursor, items });
    if (req.op === 'wait') throw new Error('unexpected idle wait');
    const item = items.find(i => i.id === req.id);
    assert.ok(item);
    if (req.op === 'claim') {
      assert.equal(item.owner, null);
      item.owner = grant.actor;
    } else {
      assert.equal(req.op, 'reply');
      assert.equal(item.owner, grant.actor);
      assert.equal(item.reply, null);
      item.reply = req.text;
    }
    item.revision = ++cursor;
    return structuredClone({ kind: 'stored', actor: grant.actor, item });
  }
  function run(overrides) {
    return listen({ journal, grant, query, current: () => true, signal: new AbortController().signal, ...overrides });
  }
  return { run, folder, journal, open, calls, add, query, grant };
}

test('direct before oldest idea, one at a time, unknown and manual work untouched', async t => {
  const ignored = [direct('chat', 'approve pending chat'), direct('shell', 'mp:propose run my command'),
    { ...direct('other'), from: 'someone' }, { ...direct('manual'), owner: 'local' },
    { ...direct('sent'), from: 'local', to: 'peer' }];
  const items = [...ignored, idea('old'), direct('first'), idea('later')];
  const { run, calls, add, journal } = setup(t, items, { ideas: true, jobs: 3 });
  const order = [];
  await run({ report(event, id) {
    if (event === 'working') {
      order.push(id);
      if (id === 'first') add(idea('mid-task'));
    }
  } });
  assert.deepEqual(order, ['first', 'old', 'later']);
  assert.equal(journal.session().spent, 3);
  assert.equal(items.at(-1).owner, null);
  assert.ok(ignored.every(i => !i.reply));
  assert.deepEqual(calls.filter(r => r.op === 'claim').map(r => r.id), order);
  assert.ok(calls.filter(r => r.op === 'reply').every(r => /^Verified 8 room events/.test(r.text)));
});

test('lost claim and reply receipts reconcile, only undelivered bytes are resent', async t => {
  const { run, query, journal } = setup(t, [direct('job')]);
  const attempts = [];
  let turns = 0;
  await run({
    async execute() { turns++; return { reply: 'verified' }; },
    query(req) {
      if (req.op === 'list') return query(req);
      attempts.push(req);
      if (attempts.length !== 2) query(req);
      throw new Disconnected();
    },
  });
  assert.equal(turns, 1);
  assert.deepEqual(attempts.map(r => r.op), ['claim', 'reply', 'reply']);
  assert.deepEqual(attempts[1], attempts[2]);
  assert.equal(journal.find('job').phase, 'done');
});

test('a fresh direct request wakes an idle worker and an idea needs a separate grant', async t => {
  const items = [idea('opt-in')];
  const { run, add, query } = setup(t, items);
  let waits = 0;
  await run({ query(req) {
    if (req.op !== 'wait') return query(req);
    assert.equal(req.after, 1);
    waits++;
    add(direct('wakeup'));
    return query({ op: 'list' });
  } });
  assert.equal(waits, 1);
  assert.equal(items[0].owner, null);
  assert.match(items[1].reply, /Verified 8/);
});

test('a stop or revoke during connection cannot be undone by a late SSH response', t => {
  const { journal, grant } = setup(t, []);
  for (const action of ['stop', 'revoke']) {
    journal.start({ ...grant, actor: undefined });
    journal.control(action);
    assert.equal(journal.activate(grant), false);
  }
});

test('a failed proposal reports a fixed exception and lets the next task through', async t => {
  const items = [direct('bad', 'mp:propose attempt'), direct('other')];
  const { run, journal } = setup(t, items, { code: {}, jobs: 2 });
  await run({ async execute(task, code, signal) {
    if (task.startsWith('mp:propose')) throw new Error('private error');
    return perform(task, code, signal);
  } });
  assert.match(items[0].reply, /Operator review/);
  assert.doesNotMatch(items[0].reply, /private error/);
  assert.match(items[1].reply, /Verified 8/);
  assert.equal(journal.summary().mode, 'exhausted');
});

for (const stage of ['running', 'ready', 'sent']) {
  test('restart at ' + stage + ' keeps the debit and never repeats execution', async t => {
    const item = direct('job');
    const { run, open, query, journal, calls } = setup(t, [item, direct('extra')]);
    await assert.rejects(run({
      report(event) { if (stage === 'running' && event === 'working') throw new Error('crash'); },
      query(req) {
        if (req.op !== 'reply') return query(req);
        if (stage === 'sent') query(req);
        throw new Error('crash');
      },
    }), /crash/);
    const restarted = open();
    await run();
    assert.equal(restarted.session().spent, 1);
    assert.equal(restarted.find('job').phase, 'done');
    assert.match(item.reply, stage === 'running' ? /interrupted/ : /Verified 8/);
    assert.equal(calls.filter(r => r.op === 'reply').length, 1);
    assert.equal(calls.filter(r => r.op === 'claim').length, 1);
    assert.notEqual(journal, restarted);
  });
}

test('pause blocks new work, a second listener cannot race, resume preserves budget', async t => {
  const item = direct('job');
  const { run, folder, journal } = setup(t, [item]);
  const controls = new Journal(folder);
  try {
    assert.equal(controls.listening(), true);
    assert.throws(() => controls.acquire());
    controls.control('pause');
    const waiting = run();
    await delay(50);
    assert.equal(item.owner, null);
    controls.control('resume');
    await waiting;
    assert.equal(journal.session().spent, 1);
  } finally { controls.close(); }
});

for (const action of ['revoke', 'stop', 'expire', 'unenroll']) {
  test(action + ' cancels active work and prevents delivery', async t => {
    const item = direct('job');
    // Opening the journal can outlast a short grant on a busy runner. Keep
    // time frozen until execution starts, then cross the actual deadline.
    if (action === 'expire') t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
    const { run, journal, grant } = setup(t, [item]);
    let current = true;
    let cancelled = false;
    const expiryStates = [];
    await run({
      current: () => current,
      async execute(_, __, signal) {
        if (action === 'expire') {
          const untilExpiry = grant.expires - Date.now();
          t.mock.timers.tick(untilExpiry - 1);
          expiryStates.push(signal.aborted);
          t.mock.timers.tick(1);
          expiryStates.push(signal.aborted);
          cancelled = signal.aborted;
          return;
        } else if (action === 'unenroll') current = false;
        else journal.control(action);
        try { await delay(2000, undefined, { signal }); }
        finally { cancelled = signal.aborted; }
      },
    });
    if (action === 'expire') assert.deepEqual(expiryStates, [false, true]);
    assert.ok(cancelled);
    assert.equal(item.reply, null);
    assert.equal(journal.find('job').phase, 'running');
    if (action === 'revoke') assert.equal(journal.session().grant, null);
  });
}

test('a grant that already expired never claims or starts a job', async t => {
  const item = direct('job');
  const { run, journal, calls } = setup(t, [item], { expires: Date.now() - 1 });
  await run();
  assert.equal(journal.session().spent, 0);
  assert.deepEqual(calls, []);
  assert.equal(journal.find('job'), undefined);
});

test('changed actor, mutated claim, missing job and wrong owner stop before a reply', async t => {
  for (const change of ['actor', 'text', 'missing', 'owner']) {
    const item = direct('job');
    const { run, query } = setup(t, [item]);
    await assert.rejects(run({ query(req) {
      const result = query(req);
      if (req.op === 'list' && item.owner) {
        if (change === 'actor') result.actor = 'other';
        if (change === 'text') result.items[0].text = 'mp:check changed';
        if (change === 'missing') { result.items = []; result.cursor = 0; }
        if (change === 'owner') result.items[0].owner = 'other';
      }
      return result;
    } }));
    assert.equal(item.reply, null);
  }
  const bad = { ...direct('bad'), revision: 1, text: 'line\nbreak' };
  assert.throws(() => snapshot({ actor: 'local', kind: 'inbox', items: [bad], cursor: 1 }, 'local'));
});

test('an idea lost to a peer does not consume an execution', async t => {
  const items = [idea('contended'), idea('next')];
  const { run, query, journal } = setup(t, items, { ideas: true });
  await run({ query(req) {
    if (req.op === 'claim' && req.id === 'contended') {
      items[0].owner = 'other';
      return { kind: 'error', reason: 'already_claimed' };
    }
    return query(req);
  } });
  assert.equal(journal.session().spent, 1);
  assert.equal(items[0].reply, null);
  assert.match(items[1].reply, /Verified 8/);
});

test('local checks compare scalar results, reject syntax-only success and deny host capabilities', async t => {
  const { folder } = setup(t, []);
  const cases = [{ fn: 'double', args: [3], expect: 6 }];
  const check = proposal => verify(proposal, cases, folder, AbortSignal.timeout(6000));
  await check('export const double = n => n * 2;');
  for (const code of [
    'export const double = n => n;',
    'export const double = ;',
    'export const double = () => { while (true) {} };',
    'import fs from "node:fs"; export const double = n => n * 2;',
    'export const double = n => { process.exit(0); return n * 2; };',
  ]) await assert.rejects(check(code));
});

test('a stale input, missing cases or project escape cannot start a model', async () => {
  const base = { file: 'clients/room/worker/validate.mjs', python: process.execPath, model: tmpdir(),
    cases: 'examples/worker-cases.json' };
  assert.throws(() => bindCode({ ...base, file: '../escape.mjs' }));
  assert.throws(() => bindCode({ ...base, cases: undefined }));
  const code = bindCode(base);
  await assert.rejects(perform('mp:propose change', { ...code, base: 'stale' }, AbortSignal.timeout(2000)), /changed/);
  const original = readFileSync(base.file, 'utf8');
  const wrong = original + '\nexport function isDigest(value) { return /^[0-9a-f]$/i.test(value); }';
  await assert.rejects(verify(wrong, code.cases, tmpdir(), AbortSignal.timeout(6000)));
});

test('first worker preflight checks a fresh invitation offline and never creates a grant', async t => {
  const { spawnSync } = await import('node:child_process');
  const { copyFileSync, existsSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { createHash } = await import('node:crypto');
  const root = mkdtempSync(join(tmpdir(), 'mp-setup-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const room = join(root, 'room');
  mkdirSync(room);
  mkdirSync(join(root, 'supervisor'));
  copyFileSync(new URL('../supervisor/replay.js', import.meta.url), join(root, 'supervisor', 'replay.js'));
  for (const file of ['preflight.mjs', 'ssh.mjs', 'connection.mjs'])
    copyFileSync(new URL(file, import.meta.url), join(room, file));
  const run = fingerprint => spawnSync(process.execPath, [join(room, 'preflight.mjs'), fingerprint], {
    env: { ...process.env, HOME: root, USERPROFILE: root, PATH: root, NODE_OPTIONS: '' },
    encoding: 'utf8', timeout: 5000,
  });
  const sha = (bytes, format) => createHash('sha256').update(bytes).digest(format);
  const bytes = value => Buffer.concat([Buffer.from('0000000b7373682d6564323535313900000020', 'hex'),
    Buffer.alloc(32, value)]);
  const server = bytes(1), pub = bytes(2);
  const fingerprint = 'SHA256:' + sha(server, 'base64').slice(0, -1);
  assert.equal(run(fingerprint).status, 1);
  writeFileSync(join(room, 'room.invite'), JSON.stringify({ host: 'local.invalid',
    server: server.toString('base64'), device: sha(pub, 'hex') }));
  mkdirSync(join(root, '.ssh'));
  assert.equal(run(fingerprint).status, 1);
  writeFileSync(join(root, '.ssh', 'device.pub'), 'ssh-ed25519 ' + pub.toString('base64'));
  assert.match(run('SHA256:' + 'a'.repeat(43)).stderr, /mismatch/);
  const result = run(fingerprint);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /--jobs 1 --minutes 5/);
  assert.doesNotMatch(result.stdout, /local.invalid|ssh-ed25519/);
  assert.equal(existsSync(join(root, '.multiplayer-agents')), false);
});
