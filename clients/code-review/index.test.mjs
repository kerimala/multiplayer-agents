import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewSession } from './index.mjs';
const config = { author: 'dev-a', reviewer: 'dev-b', file: 'sum.js', original: 'return a - b' };

test('only the owner can collect the reviewed revision against the same base', () => {
  const { propose, review, accept } = reviewSession(config);
  const a = propose('return a * b');
  assert.throws(() => accept(a.id, config.original), /review required/);
  review(a.id, 'request-edits', 'Add the two arguments');
  assert.throws(() => accept(a.id, config.original), /review required/);
  const b = propose('return a + b');
  assert.throws(() => review(a.id, 'recommend', 'late'), /Stale/);
  review(b.id, 'recommend', 'Both arguments added');
  assert.throws(() => accept(b.id, 'new base'), /Base changed/);
  assert.equal(accept(b.id, config.original).proposal.replacement, 'return a + b');
  assert.throws(() => accept(b.id, config.original), /Stale/);
});
test('editing invalidates an earlier recommendation even with reused contents', () => {
  const s = reviewSession(config);
  const a = s.propose('return a + b');
  s.review(a.id, 'recommend', 'ok');
  const b = s.propose(a.replacement);
  assert.notEqual(a.id, b.id);
  assert.throws(() => s.accept(b.id, config.original), /review required/);
});
test('reject self-review and oversized changes', () => {
  assert.throws(() => reviewSession({ ...config, reviewer: config.author }), /Separate/);
  assert.throws(() => reviewSession(config).propose('x'.repeat(65537)), /oversized/);
});

test('a late review cannot approve an identical proposal after a session restart', () => {
  const first = reviewSession(config);
  const old = first.propose('return a + b');
  const late = first.review(old.id, 'recommend', 'Both inputs added');

  const restarted = reviewSession(config);
  const fresh = restarted.propose(old.replacement);
  assert.equal(fresh.revision, old.revision);
  assert.throws(() => restarted.review(late.id, late.verdict, late.note), /Stale proposal/);
  assert.throws(() => restarted.accept(fresh.id, config.original), /review required/);
  restarted.review(fresh.id, 'recommend', 'Checked the new run');
  assert.throws(() => restarted.accept(old.id, config.original), /Stale proposal/);
  assert.equal(restarted.accept(fresh.id, config.original).review.note, 'Checked the new run');
});
