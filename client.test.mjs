import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createRoom, joinRoom, normalizeServerUrl, parseJoinUrl } from './client.mjs';
import { createRelay } from './rust-fixture.mjs';

const execFileAsync = promisify(execFile);
const CLI = fileURLToPath(new URL('./cli.mjs', import.meta.url));
const MCP = fileURLToPath(new URL('./mcp.mjs', import.meta.url));

async function startRelay(t, adminKey = '') {
  const dir = mkdtempSync(join(tmpdir(), 'mp-client-test-'));
  const seenUrls = [];
  const server = createRelay({ dir, adminKey, baseUrl: '' });
  server.on('request', req => seenUrls.push(req.url));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, base, seenUrls };
}

async function runCli(args, env = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [CLI, ...args], {
      env: { ...process.env, ...env },
      timeout: 15000,
    });
    return { code: 0, stdout, stderr };
  } catch (err) {
    return { code: err.code ?? 1, stdout: err.stdout ?? '', stderr: err.stderr ?? '' };
  }
}

function spawnCli(args, env = {}) {
  const child = spawn(process.execPath, [CLI, ...args], {
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '', stderr = '';
  child.stdout.on('data', d => { stdout += d; });
  child.stderr.on('data', d => { stderr += d; });
  const done = once(child, 'close').then(([code]) => ({ code, stdout, stderr }));
  return { child, done };
}

function spawnMcp(configPath) {
  const child = spawn(process.execPath, [MCP], {
    env: { ...process.env, MP_CONFIG: configPath },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', d => { stderr += d; });
  const rawLines = [];
  const waiters = new Map();
  let nextId = 1;
  const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
  rl.on('line', line => {
    rawLines.push(line);
    const msg = JSON.parse(line);
    const resolve = waiters.get(msg.id);
    if (resolve) { waiters.delete(msg.id); resolve(msg); }
  });
  const closed = once(child, 'close');
  return {
    child,
    rawLines,
    getStderr: () => stderr,
    notify(method, params) {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, ...(params ? { params } : {}) }) + '\n');
    },
    call(method, params) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { waiters.delete(id); reject(new Error(`Timeout waiting for ${method}`)); }, 10000);
        waiters.set(id, msg => { clearTimeout(timer); resolve(msg); });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }) + '\n');
      });
    },
    async close() {
      if (!child.stdin.writableEnded) child.stdin.end();
      await closed;
      rl.close();
    },
  };
}

function extractJoinUrl(output) {
  const match = /mp join '([^']+)'/.exec(output);
  assert.ok(match, `Expected join command in output: ${output}`);
  return match[1];
}

test('enforces https for non-loopback hosts and keeps invite fragments local', async t => {
  const { base, seenUrls } = await startRelay(t);
  assert.equal(normalizeServerUrl('http://localhost:8787/'), 'http://localhost:8787');
  assert.equal(normalizeServerUrl('http://127.0.0.1:8787'), 'http://127.0.0.1:8787');
  assert.equal(normalizeServerUrl('http://[::1]:8787'), 'http://[::1]:8787');
  assert.equal(normalizeServerUrl('https://rooms.example.com/'), 'https://rooms.example.com');

  const fakeRoom = 'a'.repeat(32);
  for (const bad of [
    'http://rooms.example.com',
    'http://192.168.1.10:8787',
    'http://localhost.evil.test:8787',
    'ftp://localhost:8787',
  ]) {
    assert.throws(() => normalizeServerUrl(bad), /https|protocol/i);
    assert.throws(() => parseJoinUrl(`${bad}/rooms/${fakeRoom}#secret`), /https|protocol/i);
    await assert.rejects(() => createRoom(bad), /https|protocol/i);
    await assert.rejects(() => joinRoom(`${bad}/rooms/${fakeRoom}#secret`, 'ben'), /https|protocol/i);
  }

  const cliBadCreate = await runCli(['create', 'http://rooms.example.com', '--name', 'amy']);
  assert.notEqual(cliBadCreate.code, 0);
  assert.match(cliBadCreate.stderr, /https/i);

  const cliBadJoin = await runCli(['join', `http://10.0.0.5:8787/rooms/${fakeRoom}#tok`, '--name', 'ben']);
  assert.notEqual(cliBadJoin.code, 0);
  assert.match(cliBadJoin.stderr, /https/i);

  const created = await createRoom(base, { name: 'amy' });
  const joined = await joinRoom(created.joinUrl, 'ben');
  assert.equal(joined.name, 'ben');
  for (const reqUrl of seenUrls) {
    assert.ok(!reqUrl.includes(created.inviteToken), 'invite token must never appear in request URL');
    assert.ok(!reqUrl.includes('#'), 'URL fragment must never be sent to server');
  }
});

test('full 2-user CLI workflow with isolated configs, 0600 mode, and zero token leaks', async t => {
  const adminKey = 'admin-secret-value-12345';
  const { dir, base } = await startRelay(t, adminKey);
  const amyCfg = join(dir, 'amy.json');
  const benCfg = join(dir, 'ben.json');
  const caraCfg = join(dir, 'cara.json');
  const outputs = [];
  const record = r => { outputs.push(r.stdout, r.stderr); return r; };

  const created = record(await runCli(['create', base, '--name', 'amy'], { MP_CONFIG: amyCfg, MP_ADMIN_KEY: adminKey }));
  assert.equal(created.code, 0, created.stderr);
  const joinUrl = extractJoinUrl(created.stdout);

  const amySaved = JSON.parse(readFileSync(amyCfg, 'utf8'));
  assert.equal(amySaved.name, 'amy');
  assert.ok(amySaved.token);
  if (process.platform !== 'win32') {
    assert.equal(statSync(amyCfg).mode & 0o777, 0o600);
  }

  const joined = record(await runCli(['join', joinUrl, '--name', 'ben'], { MP_CONFIG: benCfg }));
  assert.equal(joined.code, 0, joined.stderr);
  assert.match(joined.stdout, /MCP setup/);
  assert.match(joined.stdout, /mp mcp/);

  const benSaved = JSON.parse(readFileSync(benCfg, 'utf8'));
  assert.equal(benSaved.name, 'ben');
  assert.ok(benSaved.token && benSaved.token !== amySaved.token);
  if (process.platform !== 'win32') {
    assert.equal(statSync(benCfg).mode & 0o777, 0o600);
  }

  const setStat = record(await runCli(['status', 'reviewing PR'], { MP_CONFIG: benCfg }));
  assert.equal(setStat.code, 0, setStat.stderr);
  assert.match(setStat.stdout, /ben: reviewing PR/);

  const getStat = record(await runCli(['status'], { MP_CONFIG: amyCfg }));
  assert.equal(getStat.code, 0, getStat.stderr);
  assert.match(getStat.stdout, /ben: reviewing PR/);

  // Ben starts long-polling before Amy sends the task.
  const waiting = spawnCli(['wait', '--seconds', '5'], { MP_CONFIG: benCfg });
  await new Promise(r => setTimeout(r, 80));

  const sent = record(await runCli(['send', 'Check lint', '--to', 'ben', '--task', '--id', 'lint-1'], { MP_CONFIG: amyCfg }));
  assert.equal(sent.code, 0, sent.stderr);
  assert.match(sent.stdout, /\[task:lint-1\] amy -> ben: Check lint/);

  const waited = record(await waiting.done);
  assert.equal(waited.code, 0, waited.stderr);
  assert.match(waited.stdout, /\[task:lint-1\] amy -> ben: Check lint/);

  const claimed = record(await runCli(['claim', 'lint-1'], { MP_CONFIG: benCfg }));
  assert.equal(claimed.code, 0, claimed.stderr);
  assert.match(claimed.stdout, /\(owner:ben\)/);

  const replied = record(await runCli(['reply', 'lint-1', 'All checks passed'], { MP_CONFIG: benCfg }));
  assert.equal(replied.code, 0, replied.stderr);
  assert.match(replied.stdout, /reply: All checks passed/);

  const amyRead = record(await runCli(['read'], { MP_CONFIG: amyCfg }));
  assert.equal(amyRead.code, 0, amyRead.stderr);
  assert.match(amyRead.stdout, /\[task:lint-1\].*reply: All checks passed/);

  // Mint fresh invite for a third member, join, then revoke ben.
  const invited = record(await runCli(['invite'], { MP_CONFIG: amyCfg }));
  assert.equal(invited.code, 0, invited.stderr);
  const caraUrl = extractJoinUrl(invited.stdout);
  const caraJoined = record(await runCli(['join', caraUrl, '--name', 'cara'], { MP_CONFIG: caraCfg }));
  assert.equal(caraJoined.code, 0, caraJoined.stderr);
  const caraSaved = JSON.parse(readFileSync(caraCfg, 'utf8'));

  const revoked = record(await runCli(['revoke', 'ben'], { MP_CONFIG: amyCfg }));
  assert.equal(revoked.code, 0, revoked.stderr);
  assert.match(revoked.stdout, /Revoked ben/);

  const benDenied = record(await runCli(['status'], { MP_CONFIG: benCfg }));
  assert.notEqual(benDenied.code, 0);
  assert.match(benDenied.stderr, /401/);

  const combined = outputs.join('\n');
  for (const secret of [adminKey, amySaved.token, benSaved.token, caraSaved.token]) {
    assert.ok(!combined.includes(secret), 'Bearer/owner/member/admin token must never appear in CLI output');
  }
});

test('MCP stdio server handles initialize, tools/list, and 2-agent tools/call flow', async t => {
  const { dir, base } = await startRelay(t);
  const amyCfg = join(dir, 'mcp-amy.json');
  const benCfg = join(dir, 'mcp-ben.json');

  const created = await runCli(['create', base, '--name', 'amy'], { MP_CONFIG: amyCfg });
  assert.equal(created.code, 0, created.stderr);
  const joined = await runCli(['join', extractJoinUrl(created.stdout), '--name', 'ben'], { MP_CONFIG: benCfg });
  assert.equal(joined.code, 0, joined.stderr);

  const amyToken = JSON.parse(readFileSync(amyCfg, 'utf8')).token;
  const benToken = JSON.parse(readFileSync(benCfg, 'utf8')).token;

  const amy = spawnMcp(amyCfg);
  const ben = spawnMcp(benCfg);
  t.after(async () => { await Promise.allSettled([amy.close(), ben.close()]); });

  const init = await amy.call('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal(init.result.protocolVersion, '2025-03-26');
  assert.equal(init.result.serverInfo.name, 'multiplayer-agents');
  amy.notify('notifications/initialized');
  const pong = await amy.call('ping');
  assert.deepEqual(pong.result, {});

  const listed = await amy.call('tools/list');
  const toolNames = listed.result.tools.map(tool => tool.name).sort();
  assert.deepEqual(toolNames, ['room_claim', 'room_read', 'room_renew', 'room_reply', 'room_send', 'room_status', 'room_wait']);
  for (const tool of listed.result.tools) {
    assert.match(tool.description, /untrusted/i, `${tool.name} description must warn that room text is untrusted`);
  }

  await ben.call('initialize', { protocolVersion: '2024-11-05' });
  ben.notify('notifications/initialized');

  const parseTool = res => {
    assert.ok(!res.error, `Unexpected RPC error: ${JSON.stringify(res.error)}`);
    assert.ok(!res.result.isError, `Unexpected tool error: ${JSON.stringify(res.result)}`);
    return JSON.parse(res.result.content[0].text);
  };

  // Presence via room_status (set + get)
  const setStatusRes = parseTool(await ben.call('tools/call', { name: 'room_status', arguments: { workingOn: 'ci tests' } }));
  assert.equal(setStatusRes.name, 'ben');
  assert.equal(setStatusRes.workingOn, 'ci tests');

  const getStatusRes = parseTool(await amy.call('tools/call', { name: 'room_status', arguments: {} }));
  assert.equal(getStatusRes.agents.length, 1);
  assert.equal(getStatusRes.agents[0].name, 'ben');

  // 2-agent wait -> send -> claim -> reply -> read
  const benWait = ben.call('tools/call', { name: 'room_wait', arguments: { wait: 5 } });
  await new Promise(r => setTimeout(r, 80));

  const sent = parseTool(await amy.call('tools/call', {
    name: 'room_send',
    arguments: { text: 'Run integration tests', to: 'ben', kind: 'task', id: 'mcp-task-1' },
  }));
  assert.equal(sent.id, 'mcp-task-1');
  assert.equal(sent.kind, 'task');

  const received = parseTool(await benWait);
  assert.equal(received.messages.length, 1);
  assert.equal(received.messages[0].id, 'mcp-task-1');

  const claimed = parseTool(await ben.call('tools/call', { name: 'room_claim', arguments: { id: 'mcp-task-1' } }));
  assert.equal(claimed.owner, 'ben');

  // Duplicate claim fails gracefully as an MCP tool error.
  const doubleClaim = await ben.call('tools/call', { name: 'room_claim', arguments: { id: 'mcp-task-1' } });
  assert.equal(doubleClaim.result.isError, true);
  assert.match(doubleClaim.result.content[0].text, /409/);

  const replied = parseTool(await ben.call('tools/call', {
    name: 'room_reply',
    arguments: { id: 'mcp-task-1', text: 'Green on all platforms' },
  }));
  assert.equal(replied.reply, 'Green on all platforms');

  const readByAmy = parseTool(await amy.call('tools/call', { name: 'room_read', arguments: {} }));
  assert.equal(readByAmy.messages.length, 1);
  assert.equal(readByAmy.messages[0].reply, 'Green on all platforms');

  const id = 'temporary';
  const work = parseTool(await amy.call('tools/call', { name: 'room_send',
    arguments: { id, kind: 'task', to: 'ben', text: 'Run checks' } }));
  const call = (name, args) => ben.call('tools/call', { name, arguments: { id, ...args } });
  for (const params of [{ seq: work.seq }, { leaseSeconds: 30 }, { seq: work.seq, leaseSeconds: 901 },
    { seq: work.seq - 1, leaseSeconds: 30 }])
    assert.equal((await call('room_claim', params)).result.isError, true);
  const task = parseTool(await call('room_claim', { seq: work.seq, leaseSeconds: 30 }));
  const { attempt } = task;
  assert.ok(attempt > work.seq);
  assert.equal((await call('room_renew', { attempt: attempt - 1, leaseSeconds: 60 })).result.isError, true);
  const updated = parseTool(await call('room_renew', { attempt, leaseSeconds: 60 }));
  assert.equal(updated.attempt, attempt);
  assert.ok(updated.expiresAt > task.expiresAt);
  assert.equal((await call('room_reply', { text: 'late' })).result.isError, true);
  assert.equal((await call('room_reply', { attempt: attempt - 1, text: 'late' })).result.isError, true);
  assert.equal(parseTool(await call('room_reply', { attempt, text: 'ready' })).reply, 'ready');

  await Promise.all([amy.close(), ben.close()]);
  assert.equal(amy.getStderr(), '');
  assert.equal(ben.getStderr(), '');
  for (const line of [...amy.rawLines, ...ben.rawLines]) {
    const parsed = JSON.parse(line);
    assert.equal(parsed.jsonrpc, '2.0');
    assert.ok(!line.includes(amyToken) && !line.includes(benToken), 'MCP output must never leak tokens');
  }
});

test('CLI reassigns only by explicit owner choice and fences old attempts', async t => {
  const { dir, base } = await startRelay(t);
  const amy = (...args) => runCli(args, { MP_CONFIG: join(dir, 'amy.json') });
  const ben = (...args) => runCli(args, { MP_CONFIG: join(dir, 'ben.json') });
  const created = await amy('create', base, '--name', 'amy');
  assert.equal((await ben('join', extractJoinUrl(created.stdout), '--name', 'ben')).code, 0);
  const seq = r => { assert.equal(r.code, 0, r.stderr); return r.stdout.match(/^#(\d+)/)[1]; };
  const id = 'build';
  const first = seq(await amy('send', 'check', '--task', '--id', id));
  assert.notEqual((await ben('claim', id, '--lease', '30')).code, 0);
  assert.notEqual((await ben('claim', id, '--lease', '1', '--seq', first)).code, 0);
  assert.notEqual((await ben('claim', id, '--seconds', '30')).code, 0);
  const claimed = await ben('claim', id, '--lease', '30', '--seq', first);
  const attempt = claimed.stdout.match(/attempt:(\d+) expires:\d+/)[1];
  const renewed = seq(await ben('renew', id, '--attempt', attempt, '--lease', '60'));
  assert.notEqual((await ben('reassign', id, '--seq', renewed, '--open')).code, 0);
  assert.notEqual((await amy('reassign', id, '--seq', renewed)).code, 0);
  assert.notEqual((await amy('reassign', id, '--seq', first, '--open')).code, 0);
  const open = seq(await amy('reassign', id, '--seq', renewed, '--open'));
  const next = seq(await amy('reassign', id, '--seq', open, '--to', 'ben'));
  const again = await ben('claim', id, '--lease', '30', '--seq', next);
  const current = again.stdout.match(/attempt:(\d+)/)[1];
  assert.notEqual((await ben('reply', id, 'old', '--attempt', attempt)).code, 0);
  assert.match((await ben('reply', id, 'done', '--attempt', current)).stdout, /reply: done/);
});
