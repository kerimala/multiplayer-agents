import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRelay } from './relay.mjs';
import { createRoom, joinRoom, loadConfig, mintInvite } from './client.mjs';

test('a preview never redeems an invitation, and private connect preserves existing membership', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'mp-connect-'));
  const server = createRelay({ dir, adminKey: '', baseUrl: '' });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); rmSync(dir, { recursive: true, force: true }); });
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
