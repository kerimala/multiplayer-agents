import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRelay } from '../../relay.mjs';
import { createRoom, joinRoom, sendMessage, readMessages } from '../../client.mjs';
import { listen } from './worker.mjs';

async function setup(t) {
  const folder = mkdtempSync(join(tmpdir(), 'mp-listener-'));
  const server = createRelay({ dir: folder, adminKey: '', baseUrl: '' });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); rmSync(folder, { recursive: true, force: true }); });
  const serverUrl = 'http://127.0.0.1:' + server.address().port;
  const { roomId, ownerToken, joinUrl } = await createRoom(serverUrl, { name: 'amy' });
  const owner = { serverUrl, roomId, token: ownerToken };
  const cfg = await joinRoom(joinUrl, 'ben');
  const grant = { serverUrl, roomId, name: 'ben', peer: 'amy', minutes: 1,
    jobs: [{ id: 'review', text: 'request', prompt: 'locally chosen' }] };
  await sendMessage(owner, { kind: 'task', id: 'human', to: 'ben', text: 'Please approve' });
  await sendMessage(owner, { kind: 'task', id: 'review', to: 'ben', text: 'request' });
  return { owner, cfg, grant, folder, signal: new AbortController().signal };
}

test('approved job starts once, does not transmit model output or claim approvals', async t => {
  const options = await setup(t);
  let calls = 0;
  const run = () => listen({ ...options, execute: async prompt => {
    assert.equal(prompt, 'locally chosen');
    calls++;
    return 'private result';
  } });
  assert.equal(await run(), 1);
  assert.equal(await run(), 0);
  assert.equal(calls, 1);
  const { messages } = await readMessages(options.cfg);
  assert.equal(messages[0].owner, null);
  assert.match(messages[1].reply, /pending.*SHA256 [a-f0-9]{64}/);
  assert.doesNotMatch(messages[1].reply, /private result/);
});

test('wrong room, loss of grant and failed turns do not permit another dispatch', async t => {
  const options = await setup(t);
  await assert.rejects(listen({ ...options, grant: { ...options.grant, roomId: 'other' } }), /grant/);
  const c = new AbortController();
  await assert.rejects(listen({ ...options, signal: c.signal, execute: async () => {
    c.abort(); return 'late';
  } }), /abort/i);
  assert.equal(await listen({ ...options, execute: () => assert.fail() }), 0);
  assert.equal((await readMessages(options.cfg)).messages.at(-1).reply, null);
});

test('the foreground CLI checks offline and starts a read-only subprocess with the local prompt',
  { skip: process.platform === 'win32' }, async t => {
    const { cfg, grant, folder } = await setup(t);
    const { writeFileSync } = await import('node:fs');
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const config = join(folder, 'config.json'), file = join(folder, 'grant.json');
    writeFileSync(config, JSON.stringify(cfg));
    writeFileSync(file, JSON.stringify({ ...grant, project: folder }));
    writeFileSync(join(folder, 'codex'), `#!/bin/sh
test "$*" = "exec --ignore-user-config --ephemeral --sandbox read-only -" || exit 2
test -z "$MP_CONFIG" && test -z "$MP_TEST_SECRET" || exit 3
input=$(cat)
test "$input" = "locally chosen" || exit 4
echo "private answer"
`, { mode: 0o700 });
    const run = mode => promisify(execFile)(process.execPath, ['tools/listener/run.mjs', mode, file],
      { env: { HOME: folder, MP_CONFIG: config, MP_TEST_SECRET: 'synthetic', PATH: folder + ':/usr/bin:/bin' },
        timeout: 10000 });
    assert.match((await run('--check')).stdout, /validated/);
    assert.ok((await readMessages(cfg)).messages.every(m => !m.owner));
    assert.match((await run('--run')).stdout, /delivered: 1/);
  });

test('revocation interrupts a pending review on renewal and restart cannot rerun the turn',
  { timeout: 20000 }, async t => {
    const { revokeMember } = await import('../../client.mjs');
    const options = await setup(t);
    const { owner, cfg } = options;
    let interrupted = false;
    await assert.rejects(listen({ ...options, execute: async (_, signal) => {
      await revokeMember(owner, cfg.name);
      await new Promise(resolve => {
        if (signal.aborted) resolve();
        else signal.addEventListener('abort', resolve, { once: true });
      });
      interrupted = true;
      return 'late result';
    } }), /abort/i);
    assert.equal(interrupted, true);
    assert.equal((await readMessages(owner)).messages.find(m => m.id === 'review').reply, null);
    assert.equal(await listen({ ...options, execute: () => assert.fail() }), 0);
  });
