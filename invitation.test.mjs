import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRelay } from './rust-fixture.mjs';
import { createRoom, joinRoom, loadConfig, mintInvite } from './client.mjs';

test('a preview never redeems an invitation, and private connect preserves existing membership', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'mp-connect-'));
  const server = createRelay({ dir, adminKey: '', baseUrl: '' });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await server.close(); rmSync(dir, { recursive: true, force: true }); });
  const serverUrl = 'http://127.0.0.1:' + server.address().port;
  const { roomId, ownerToken, joinUrl, inviteToken } = await createRoom(serverUrl);
  const preview = await fetch(joinUrl);
  assert.equal(preview.status, 200);
  assert.match(preview.headers.get('content-security-policy'), /default-src 'none'/);
  const html = await preview.text();
  assert.match(html, /mp connect/);
  assert.ok(!html.includes(inviteToken) && !html.includes(roomId));
  assert.equal(await (await fetch(serverUrl + '/rooms/' + 'a'.repeat(32))).text(), html);
  const file = join(dir, 'member.json');
  const connect = async link => {
    const child = spawn(process.execPath, ['cli.mjs', 'connect', '--name', 'ben'],
      { env: { ...process.env, MP_CONFIG: file }, timeout: 12000 });
    let text = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { text += chunk; });
    child.stdin.on('error', () => {});
    child.stdin.end(link + '\n');
    const [code] = await once(child, 'close');
    assert.ok(!text.includes(new URL(link).hash.slice(1)) && !text.includes(ownerToken));
    return code;
  };
  assert.equal(await connect(joinUrl), 0);
  assert.equal(loadConfig(file).name, 'ben');
  await assert.rejects(joinRoom(joinUrl, 'lee'), { status: 401 });
  const other = await mintInvite({ serverUrl, roomId, token: ownerToken });
  assert.equal(await connect(other.joinUrl), 1);
  assert.equal((await joinRoom(other.joinUrl, 'lee')).name, 'lee');
});

test('doctor checks membership and leaves messages unread', async t => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { saveConfig, revokeMember, sendMessage } = await import('./client.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'mp-doctor-'));
  const server = createRelay({ dir });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await server.close(); rmSync(dir, { recursive: true, force: true }); });
  const serverUrl = 'http://127.0.0.1:' + server.address().port;
  const { roomId, ownerToken, joinUrl } = await createRoom(serverUrl);
  const owner = { serverUrl, roomId, token: ownerToken };
  const peer = await joinRoom(joinUrl, 'lee');
  const file = join(dir, 'config.json');
  saveConfig({ ...peer, cursor: 0 }, file);
  await sendMessage(owner, { text: 'synthetic' });
  const run = () => promisify(execFile)(process.execPath, ['cli.mjs', 'doctor'],
    { env: { ...process.env, MP_CONFIG: file }, timeout: 10000 });
  const { stdout } = await run();
  assert.match(stdout, /Room access verified/);
  assert.ok(!stdout.includes(peer.token) && !stdout.includes(roomId));
  assert.equal(loadConfig(file).cursor, 0);
  await revokeMember(owner, 'lee');
  await assert.rejects(run(), err => err.code === 1 && /Membership was rejected/.test(err.stderr));
});
