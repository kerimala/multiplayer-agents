import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { createRelay } from '../../rust-fixture.mjs';
import { createRoom, joinRoom, sendMessage, saveConfig, revokeMember, loadConfig } from '../../client.mjs';

test('watch leaves the cursor alone and removes its file after revocation', { timeout: 25000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'mp-viewer-'));
  const server = createRelay({ dir, adminKey: '', baseUrl: '' });
  t.after(async () => {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const serverUrl = 'http://127.0.0.1:' + server.address().port;
  const { roomId, ownerToken, joinUrl } = await createRoom(serverUrl, { name: 'amy' });
  const owner = { serverUrl, roomId, token: ownerToken };
  const peer = await joinRoom(joinUrl, 'ben');
  const file = join(dir, 'config.json');
  saveConfig({ ...peer, cursor: 0 }, file);
  await sendMessage(owner, { kind: 'task', id: 'check', to: 'ben', text: 'Review the search results' });
  const child = spawn(process.execPath, ['cli.mjs', 'board'], {
    env: { ...process.env, MP_CONFIG: file, TMPDIR: dir, TMP: dir, TEMP: dir },
  });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  const exit = once(child, 'close');
  const lines = createInterface({ input: child.stdout });
  const [line] = await once(lines, 'line');
  const path = line.slice('Open the temporary local file: '.length);
  const html = readFileSync(path, 'utf8');
  assert.match(html, /Review the search results/);
  assert.ok(!html.includes(peer.token) && !html.includes(ownerToken));
  const open = join(path, '..', 'open.html');
  const replies = join(path, '..', 'replies.html');
  assert.match(readFileSync(open, 'utf8'), /Review the search results/);
  assert.match(readFileSync(replies, 'utf8'), /No replies yet/);
  await revokeMember(owner, 'ben');
  assert.equal((await exit)[0], 0);
  assert.equal(loadConfig(file).cursor, 0);
  for (const file of [path, open, replies]) assert.equal(existsSync(file), false);
});
