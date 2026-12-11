import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { chmod, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apple, ollama } from './local.mjs';
import { bindProviders } from './index.mjs';

const model = 'local:small', digest = 'a'.repeat(64);
const record = { name: model, digest, size: 1234, details: { format: 'gguf' } };
const runWith = adapter => bindProviders([['test', adapter]], { calls: 2, timeoutMs: 2000 });

async function daemon(t, handler) {
  const host = createServer(handler);
  host.listen(0, '127.0.0.1');
  await once(host, 'listening');
  t.after(() => { host.close(); host.closeAllConnections(); });
  return { host, port: host.address().port };
}

test('loopback submits only approved prompt, model and token budget', async t => {
  const { port } = await daemon(t, async (req, res) => {
    assert.equal(req.headers.authorization, undefined);
    assert.equal(req.headers.cookie, undefined);
    if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [record] }));
    assert.equal(req.url, '/api/generate');
    let body = '';
    for await (const part of req) body += part;
    assert.deepEqual(JSON.parse(body), { model, prompt: 'example', stream: false, keep_alive: '1m',
      options: { temperature: 0, num_predict: 12 } });
    res.end(JSON.stringify({ model, done: true, done_reason: 'stop', eval_count: 2, response: 'ok' }));
  });
  const result = await runWith(ollama({ model, digest, port, maxTokens: 12 }))('test', 'example');
  assert.equal(result.output, 'ok');
});

test('reject changed manifest, remote entry and redirects before disclosing text', async t => {
  const invalid = [{ ...record, digest: 'c'.repeat(64) }, { ...record, remote_host: 'other' }];
  let count = 0;
  const { port } = await daemon(t, (req, res) => {
    count++;
    assert.equal(req.url, '/api/tags');
    if (invalid.length) return res.end(JSON.stringify({ models: [invalid.shift()] }));
    res.writeHead(302, { location: '/different' });
    res.end();
  });
  for (let i = 0; i < 3; i++)
    await assert.rejects(runWith(ollama({ model, digest, port }))('test', 'private'), /Provider failed/);
  assert.equal(count, 3);
  assert.throws(() => ollama({ model: 'remote:cloud', port, digest }));
  assert.throws(() => ollama({ model, port, digest, maxTokens: 0 }));
  assert.throws(() => apple({ binary: 'relative' }));
});

test('reject truncated or over-budget model responses', async t => {
  const { port } = await daemon(t, (req, res) => res.end(JSON.stringify(req.url === '/api/tags'
    ? { models: [record] }
    : { model, done: true, done_reason: 'length', eval_count: 80, response: 'partial' })));
  await assert.rejects(runWith(ollama({ model, digest, port, maxTokens: 64 }))('test', 'x'), /failed/);
});

test('cancellation and provider outage never trigger fallback', async t => {
  const { port, host } = await daemon(t, () => {});
  const controller = new AbortController();
  const run = runWith(ollama({ model, port, digest }));
  const pending = run('test', 'x', controller.signal);
  await once(host, 'request');
  controller.abort();
  await assert.rejects(pending, /cancelled/);
  host.close();
  host.closeAllConnections();
  await assert.rejects(runWith(ollama({ model, port, digest }))('test', 'x'), /failed/);
});

test('bridge receives no host credentials and no prompt in argv', {skip: process.platform === 'win32'}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'mp-bridge-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const binary = join(root, 'test bridge');
  await writeFile(binary, '#!/bin/sh\n[ -z "$MP_TEST_SECRET" ] && [ "$#" = 1 ] && [ "$1" = 8 ] && cat\n');
  await chmod(binary, 0o700);
  process.env.MP_TEST_SECRET = 'synthetic';
  try {
    assert.equal((await runWith(apple({ binary, maxTokens: 8 }))('test', 'text')).output, 'text');
  } finally { delete process.env.MP_TEST_SECRET; }
});
