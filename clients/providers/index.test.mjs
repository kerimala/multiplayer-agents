import test from 'node:test';
import assert from 'node:assert/strict';
import { bindProviders } from './index.mjs';

test('host-selected handlers receive text and a cancellation signal only', async () => {
  const routes = new Map([['write', s => 'draft ' + s], ['review', s => 'review ' + s]]);
  const run = bindProviders(routes, { calls: 2 });
  routes.clear();
  await assert.rejects(run('other', 'x'), /approved/);
  const a = await run('write', 'x');
  const b = await run('review', a.output);
  assert.match(a.result, /^[0-9a-f]{64}$/);
  assert.notEqual(a.result, b.result);
  assert.equal(b.output, 'review draft x');
  await assert.rejects(run('write', 'x'), /budget/);
});
test('failed calls count and the host does not forward provider diagnostics', async () => {
  const run = bindProviders([['review', () => { throw new Error('private'); }]], { calls: 1 });
  await assert.rejects(run('review', 'x'), { message: 'Provider failed' });
  await assert.rejects(run('review', 'x'), /budget/);
});
test('an uncooperative provider retains its slot after timeout', async () => {
  const run = bindProviders([['review', () => new Promise(() => {})]], { calls: 2, timeoutMs: 20 });
  await assert.rejects(run('review', 'x'), /cancelled/);
  await assert.rejects(run('review', 'x'), /Busy/);
});
test('cancellation and oversized inputs fail before dispatch', async () => {
  let count = 0;
  const run = bindProviders([['review', () => { count++; return 'ok'; }]], { calls: 1 });
  await assert.rejects(run('review', 'x', AbortSignal.abort()));
  await assert.rejects(run('review', 'x'.repeat(16385)), /input/);
  assert.equal(count, 0);
  assert.equal((await run('review', 'ok')).output, 'ok');
});
