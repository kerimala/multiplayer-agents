import { workflow } from './pipeline.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

const options = { file: 'sum.js', original: 'a-b', author: 'a', reviewer: 'b' };
const draft = { task: 'draft', agent: 'a', inputs: {} };
const review = id => ({ task: 'review', agent: 'b', inputs: { draft: id } });
const signal = new AbortController().signal;
test('only the owner can collect the exact reviewed edit on the current base', async () => {
  const inputs = ['a+b', 'b+a'];
  const host = workflow({ ...options, generate: async () => inputs.shift(),
    evaluate: async change => ({ verdict: 'recommend', note: change.replacement }) });
  const first = await host.worker(draft, signal);
  await assert.rejects(host.worker({ ...review(first), agent: 'a' }, signal));
  assert.equal(await host.worker(review(first), signal), 'recommend');
  const second = await host.worker(draft, signal);
  await assert.rejects(host.worker(review(first), signal));
  assert.throws(() => host.approve(first, options.original), /Stale/);
  assert.throws(() => host.approve(second, options.original), /Independent/);
  await host.worker(review(second), signal);
  assert.equal(host.inspect().decision.note, 'b+a');
  assert.throws(() => host.approve(second, 'edited'), /Base/);
  assert.equal(host.approve(second, options.original).proposal.id, second);
  assert.throws(() => host.approve(second, options.original), /Stale/);
});
test('late reviews and requests for edits cannot authorize a change', async () => {
  const control = new AbortController();
  const host = workflow({ ...options, generate: async () => 'a*b', evaluate: async () => {
    control.abort();
    return { verdict: 'request-edits', note: 'Wrong operator' };
  } });
  const id = await host.worker(draft, signal);
  await assert.rejects(host.worker(review(id), control.signal), /abort/i);
  assert.equal(host.inspect().decision, undefined);
  assert.equal(await host.worker(review(id), signal), 'request-edits');
  assert.throws(() => host.approve(id, options.original), /Independent/);
});

import { exercise } from './exercise.mjs';
test('the checkout exercise admits only the two host templates', async () => {
  await assert.rejects(exercise(async () => ({ output: 'unknown code' })), /Unexpected output/);
  await exercise(async (role, prompt) => ({ output: role === 'reviewer' ? 'PASS' :
    'export function ' + (prompt.includes('called add.') ? 'add' : 'sum') + '(a,b){return a+b;}' }));
});
