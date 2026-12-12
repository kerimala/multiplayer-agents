import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRelay, hostSettings } from './relay.mjs';
import { createRoom, joinRoom, sendMessage, mintInvite, readMessages } from './client.mjs';

const env = { MP_SELF_HOSTED: '1', DATA_DIR: '/data', BASE_URL: 'https://rooms.example.org',
  MP_ADMIN_KEY: 'x'.repeat(48) };

test('hosted configuration requires explicit private creation and a bare HTTPS origin', () => {
  assert.deepEqual(hostSettings({}), {});
  for (const invalid of [{ MP_SELF_HOSTED: '0' }, { DATA_DIR: '' }, { MP_ADMIN_KEY: undefined },
    { MP_ADMIN_KEY: 'short' }, { BASE_URL: 'https://name@rooms.example.org' },
    { BASE_URL: 'http://example.org' }, { BASE_URL: 'https://example.org/path' }])
    assert.throws(() => hostSettings({ ...env, ...invalid }));
  assert.equal(hostSettings(env).baseUrl, env.BASE_URL);
});

async function start(t, limits) {
  const dir = mkdtempSync(join(tmpdir(), 'mp-host-'));
  const opts = hostSettings({ ...env, DATA_DIR: dir });
  Object.assign(opts.limits, limits);
  const server = createRelay(opts);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); rmSync(dir, { recursive: true, force: true }); });
  return 'http://127.0.0.1:' + server.address().port;
}

test('health remains available at the request limit', async t => {
  const base = await start(t, { requests: 1 });
  await assert.rejects(createRoom(base), { status: 401 });
  await assert.rejects(createRoom(base), { status: 429 });
  assert.deepEqual(await (await fetch(base + '/healthz')).json(), { ok: true });
});

test('capacity, persisted ownership and confirmed retirement', async t => {
  const serverUrl = await start(t, { rooms: 1, members: 2, writes: 1 });
  const create = () => createRoom(serverUrl, { adminKey: env.MP_ADMIN_KEY });
  const { roomId, ownerToken, joinUrl } = await create();
  assert.equal(new URL(joinUrl).origin, env.BASE_URL);
  const owner = { serverUrl, roomId, token: ownerToken };
  const peer = await joinRoom(joinUrl.replace(env.BASE_URL, serverUrl), 'ben');
  await assert.rejects(create(), { status: 429 });
  const next = await mintInvite(owner);
  await assert.rejects(joinRoom(next.joinUrl.replace(env.BASE_URL, serverUrl), 'lee'), { status: 429 });
  await assert.rejects(sendMessage(peer, { text: 'over budget' }), { status: 429 });
  const remove = (cfg, confirm) => fetch(serverUrl + '/rooms/' + roomId + '/room', {
    method: 'DELETE', headers: { authorization: 'Bearer ' + cfg.token, 'content-type': 'application/json' },
    body: JSON.stringify({ confirm }),
  }).then(r => r.status);
  assert.equal(await remove(peer, roomId), 403);
  assert.equal(await remove(owner, 'wrong'), 400);
  const waiting = assert.rejects(readMessages(peer, { wait: 10 }), { status: 404 });
  assert.equal(await remove(owner, roomId), 200);
  await waiting;
  await assert.rejects(readMessages(owner), { status: 404 });
  assert.notEqual((await create()).roomId, roomId);
});
