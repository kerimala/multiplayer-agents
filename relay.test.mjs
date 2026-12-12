import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRelay } from './relay.mjs';

async function setup(t, adminKey = '') {
  const dir = mkdtempSync(join(tmpdir(), 'relay-test-'));
  let server, base;
  async function stop() {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  async function start() {
    server = createRelay({ dir, adminKey, baseUrl: '' });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    base = 'http://127.0.0.1:' + server.address().port;
  }
  await start();
  t.after(async () => { await stop(); rmSync(dir, { recursive: true, force: true }); });
  async function call(path, auth, body, method = body === undefined ? 'GET' : 'POST') {
    const headers = { 'content-type': 'application/json' };
    if (auth) headers.authorization = 'Bearer ' + auth;
    const res = await fetch(base + path, { method, headers, signal: AbortSignal.timeout(5000),
      body: typeof body === 'string' ? body : JSON.stringify(body) });
    assert.equal(res.headers.get('cache-control'), 'no-store');
    return { status: res.status, data: await res.json() };
  }
  const created = await call('/rooms', adminKey, { name: 'amy' });
  assert.equal(created.status, 201);
  const { roomId, ownerToken, inviteToken, joinUrl } = created.data;
  const root = '/rooms/' + roomId;
  const api = (path, ...args) => call(root + path, ...args);
  const enter = (name, invite = inviteToken) => api('/join', null, { name, inviteToken: invite });
  return { dir, call, api, enter, root, base, roomId, ownerToken, inviteToken, joinUrl,
    nextRequest: () => once(server, 'request'),
    async restart() { await stop(); await start(); } };
}

test('creation key, one-use invites, per-room identities and persisted token digests', async t => {
  const r = await setup(t, 'admin');
  assert.equal((await r.call('/rooms', null, {})).status, 401);
  assert.equal((await r.call('/rooms', 'wrong', {})).status, 401);
  assert.ok(r.joinUrl === r.base + r.root + '#' + r.inviteToken);
  assert.equal(Buffer.from(r.ownerToken, 'base64url').length, 32);
  assert.equal((await r.api('/messages', r.inviteToken)).status, 401);
  assert.equal((await r.enter('amy')).status, 409);
  const entries = await Promise.all([r.enter('ben'), r.enter('cara')]);
  assert.deepEqual(entries.map(e => e.status).sort(), [201, 401]);
  const { token } = entries.find(e => e.status === 201).data;
  assert.ok(token && token !== r.ownerToken);
  assert.equal((await r.api('/invites', token, {})).status, 403);
  const invite = (await r.api('/invites', r.ownerToken, {})).data;
  const saved = readFileSync(join(r.dir, r.roomId + '.json'), 'utf8');
  for (const secret of ['admin', r.ownerToken, token, invite.inviteToken]) assert.ok(!saved.includes(secret));
  await r.restart();
  assert.equal((await r.enter('later')).status, 401);
  assert.equal((await r.enter('later', invite.inviteToken)).status, 201);
  const other = (await r.call('/rooms', 'admin', {})).data;
  assert.equal((await r.api('/messages', other.ownerToken)).status, 401);
  assert.equal((await r.api('/messages', token)).status, 200);
});

test('one claim wins, a reply wakes waiters, and a lost receipt can be reread after restart', async t => {
  const { api, enter, ownerToken: amy, restart } = await setup(t);
  const ben = (await enter('ben')).data.token;
  const task = { id: 'check', text: 'Check the pipeline', kind: 'task' };
  const pending = api('/messages?wait=30', ben);
  const sent = await api('/messages', amy, task);
  assert.equal(sent.status, 201);
  assert.deepEqual((await pending).data, { cursor: 1, messages: [sent.data] });
  assert.equal(sent.data.from, 'amy');
  assert.equal((await api('/messages', amy, { ...task, text: 'replace' })).status, 409);
  const claim = '/tasks/check/claim';
  const claims = await Promise.all([api(claim, amy, {}), api(claim, ben, {})]);
  assert.deepEqual(claims.map(c => c.status).sort(), [200, 409]);
  const [winner, loser] = claims[0].status === 200 ? [amy, ben] : [ben, amy];
  const reply = '/tasks/check/reply';
  const answer = { text: 'Passed' };
  assert.equal((await api(reply, loser, answer)).status, 403);
  const waiting = api('/messages?after=2&wait=30', loser);
  const done = (await api(reply, winner, answer)).data;
  assert.equal(done.reply, 'Passed');
  assert.equal(done.seq, 3);
  assert.deepEqual((await waiting).data, { messages: [done], cursor: 3 });
  await restart();
  assert.deepEqual((await api(reply, winner, answer)).data, done);
  assert.equal((await api(reply, winner, { text: 'changed' })).status, 409);
  assert.deepEqual((await api('/messages', amy, task)).data, done);
  assert.deepEqual((await api('/messages?after=3&wait=0.01', ben)).data, { messages: [], cursor: 3 });
});

test('a long poll skips updates at or below its cursor', async t => {
  const { api, enter, ownerToken, nextRequest } = await setup(t);
  const peer = (await enter('ben')).data.token;
  const started = nextRequest();
  const waiting = api('/messages?after=1&wait=30', peer);
  await started;
  await api('/messages', ownerToken, { text: 'first' });
  const second = await api('/messages', ownerToken, { text: 'second' });
  assert.deepEqual((await waiting).data, { cursor: 2, messages: [second.data] });
});

test('tokens set authorship and presence, and revocation also ends outstanding reads', async t => {
  const { api, enter, ownerToken: amy } = await setup(t);
  const ben = (await enter('ben')).data.token;
  const task = { id: 'work', text: 'Review', kind: 'task', to: 'ben' };
  assert.equal((await api('/messages', ben, { ...task, from: 'amy' })).status, 403);
  await api('/messages', amy, task);
  assert.equal((await api('/tasks/work/claim', amy, {})).status, 403);
  assert.equal((await api('/tasks/work/claim', ben, { by: 'amy' })).status, 403);
  assert.equal((await api('/tasks/work/claim', ben, {})).status, 200);
  assert.equal((await api('/tasks/work/reply', ben, { by: 'amy', text: 'ok' })).status, 403);
  assert.equal((await api('/status', ben, { name: 'amy', workingOn: 'main' })).status, 403);
  const status = (await api('/status', ben, { workingOn: 'ci.yml' })).data;
  assert.equal(status.name, 'ben');
  assert.deepEqual((await api('/status', amy)).data.agents, [status]);
  const revoke = (key, name) => api('/members/' + name, key, undefined, 'DELETE');
  assert.equal((await revoke(ben, 'amy')).status, 403);
  assert.equal((await revoke(amy, 'amy')).status, 403);
  const waiting = api('/messages?after=2&wait=30', ben);
  assert.equal((await revoke(amy, 'ben')).status, 200);
  assert.equal((await waiting).status, 401);
  assert.equal((await api('/status', ben)).status, 401);
  assert.deepEqual((await api('/status', amy)).data.agents, []);
});

test('presence and unused invites expire without a cleanup job', async t => {
  const { api, enter, ownerToken } = await setup(t);
  const now = Date.now();
  t.mock.method(Date, 'now', () => now);
  await api('/status', ownerToken, { workingOn: 'tests' });
  Date.now.mock.mockImplementation(() => now + 900000);
  assert.deepEqual((await api('/status', ownerToken)).data.agents, []);
  assert.equal((await enter('late')).status, 401);
});

test('bounded input, inert message text and rolling retention without a full-room lockup', async t => {
  const { api, ownerToken: key } = await setup(t);
  const send = body => api('/messages', key, body);
  for (const bad of ['{', [], { text: ' ' }, { text: 'x', id: '../' }, { text: 'x', kind: 'run' },
    { text: 'z'.repeat(4097) }]) assert.equal((await send(bad)).status, 400);
  assert.equal((await send({ text: 'z'.repeat(17000) })).status, 413);
  assert.equal((await api('/messages?after=-1', key)).status, 400);
  assert.equal((await api('/messages?wait=oops', key)).status, 400);
  const text = '$(example)\n/approve <script>data</script>';
  const { data } = await send({ text });
  assert.equal(data.text, text);
  assert.equal(data.kind, 'message');
  assert.equal((await api('/tasks/' + data.id + '/claim', key, {})).status, 404);
  for (let i = 1; i <= 500; i++) assert.equal((await send({ text: 'ok' })).status, 201);
  const { data: page } = await api('/messages', key);
  assert.equal(page.cursor, 501);
  assert.equal(page.messages.length, 500);
  assert.equal(page.messages[0].seq, 2);
});

test('open tasks survive chat retention and restart; backpressure only blocks new work', async t => {
  const { api, ownerToken, restart } = await setup(t);
  const post = (id, kind = 'task') => api('/messages', ownerToken, { id, kind, text: id });
  for (let i = 0; i < 500; i++) assert.equal((await post('t' + i)).status, 201);
  assert.equal((await post('overflow')).status, 409);
  assert.equal((await post('chat', 'message')).status, 201);
  await restart();
  assert.equal((await api('/messages', ownerToken)).data.messages[0].id, 't0');
  assert.equal((await post('t0')).status, 200);
  await api('/tasks/t0/claim', ownerToken, {});
  await api('/tasks/t0/reply', ownerToken, { text: 'finished' });
  assert.equal((await post('overflow')).status, 201);
});

test('lease renewal, exact expiry, stale attempts and repeated final receipts', async t => {
  const { api, ownerToken: key } = await setup(t);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const call = (op, body) => api('/tasks/build/' + op, key, body);
  await api('/messages', key, { kind: 'task', id: 'build', text: 'Build' });
  assert.equal((await call('claim', { leaseSeconds: 1 })).status, 400);
  const { attempt } = (await call('claim', { leaseSeconds: 10, seq: 1 })).data;
  now += 9000;
  assert.equal((await call('renew', { attempt, leaseSeconds: 10 })).status, 200);
  now += 1000;
  assert.equal((await call('claim', { leaseSeconds: 10 })).status, 409);
  now += 9000;
  assert.equal((await call('reply', { attempt, text: 'late' })).status, 409);
  assert.equal((await call('renew', { attempt, leaseSeconds: 10 })).status, 409);
  assert.equal((await call('claim', { seq: 1, leaseSeconds: 10 })).status, 409);
  const next = (await call('claim', { leaseSeconds: 10 })).data;
  assert.notEqual(next.attempt, attempt);
  assert.equal((await call('reply', { attempt, text: 'late' })).status, 409);
  const answer = { attempt: next.attempt, text: 'done' };
  assert.equal((await call('reply', answer)).status, 200);
  now += 20000;
  assert.equal((await call('reply', answer)).status, 200);
  assert.equal((await call('claim', { leaseSeconds: 20 })).status, 409);
});

test('only the room owner can recover a stranded task at its current sequence', async t => {
  const { api, ownerToken, enter } = await setup(t);
  const peer = (await enter('peer')).data.token;
  await api('/messages', ownerToken, { kind: 'task', id: 't', text: 'test', to: 'peer' });
  const { seq } = (await api('/tasks/t/claim', peer, {})).data;
  const move = (actor, version) => api('/tasks/t/reassign', actor, { seq: version, to: 'amy' });
  assert.equal((await move(peer, seq)).status, 403);
  assert.equal((await move(ownerToken, seq - 1)).status, 409);
  assert.equal((await move(ownerToken, seq)).status, 200);
  assert.equal((await api('/tasks/t/reply', peer, { text: 'old' })).status, 403);
  assert.equal((await api('/tasks/t/claim', ownerToken, {})).status, 400);
  assert.equal((await api('/tasks/t/claim', ownerToken, { leaseSeconds: 60 })).status, 200);
});
