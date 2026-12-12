import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRelay } from './rust-fixture.mjs';
import { createRoom, joinRoom, sendMessage, mintInvite, readMessages } from './client.mjs';

const adminKey = 'x'.repeat(48);
const baseUrl = 'https://rooms.example.org';
async function start(t) {
  const dir = mkdtempSync(join(tmpdir(), 'mp-host-'));
  const server = createRelay({ dir, adminKey, hosted: true });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await server.close(); rmSync(dir, { recursive: true, force: true }); });
  return 'http://127.0.0.1:' + server.address().port;
}

test('health remains available at the request limit', async t => {
  const base = await start(t);
  await assert.rejects(createRoom(base), { status: 401 });
  for (let i = 1; i < 600; i++) await (await fetch(base + '/missing')).text();
  await assert.rejects(createRoom(base), { status: 429 });
  assert.deepEqual(await (await fetch(base + '/healthz')).json(), { ok: true });
});

test('capacity, persisted ownership and confirmed retirement', async t => {
  const serverUrl = await start(t);
  const create = () => createRoom(serverUrl, { adminKey: adminKey });
  const { roomId, ownerToken, joinUrl } = await create();
  assert.equal(new URL(joinUrl).origin, baseUrl);
  const owner = { serverUrl, roomId, token: ownerToken };
  const peer = await joinRoom(joinUrl.replace(baseUrl, serverUrl), 'ben');
  for (let i = 1; i < 100; i++) await create();
  await assert.rejects(create(), { status: 429 });
  for (let i = 2; i < 64; i++) {
    const next = await mintInvite(owner);
    await joinRoom(next.joinUrl.replace(baseUrl, serverUrl), 'm' + i);
  }
  const last = await mintInvite(owner);
  await assert.rejects(joinRoom(last.joinUrl.replace(baseUrl, serverUrl), 'lee'), { status: 429 });
  for (let i = 63; i < 120; i++) await sendMessage(peer, { text: 'budget' });
  await assert.rejects(sendMessage(peer, { text: 'over budget' }), { status: 429 });
  const remove = (cfg, confirm) => fetch(serverUrl + '/rooms/' + roomId + '/room', {
    method: 'DELETE', headers: { authorization: 'Bearer ' + cfg.token, 'content-type': 'application/json' },
    body: JSON.stringify({ confirm }),
  }).then(r => r.status);
  assert.equal(await remove(peer, roomId), 403);
  assert.equal(await remove(owner, 'wrong'), 400);
  const waiting = assert.rejects(readMessages(peer, { after: 1000, wait: 10 }), { status: 404 });
  assert.equal(await remove(owner, roomId), 200);
  await waiting;
  await assert.rejects(readMessages(owner), { status: 404 });
  assert.notEqual((await create()).roomId, roomId);
});
