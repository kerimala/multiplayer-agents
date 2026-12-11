import test from 'node:test';
import assert from 'node:assert/strict';
import { pair } from './index.mjs';

test('a retry gets the original reply and a reply starts no new turn', async () => {
  let calls = 0;
  const room = pair({ left: () => 'left', right: m => { calls++; return m.text; }, turns: 2 });
  const a = room.fromLeft('1', 'review');
  assert.equal(room.fromLeft('1', 'review'), a);
  assert.throws(() => room.fromLeft('1', 'different'), /Conflicting/);
  assert.throws(() => room.fromLeft('2', 'later'), /Busy/);
  assert.equal((await a).text, 'review');
  assert.equal((await room.fromRight('1', 'yes')).text, 'left');
  assert.equal(calls, 1);
  assert.throws(() => room.fromRight('2', 'more'), /limit/);
});
test('revocation cancels delivery and rejects fresh work', async () => {
  let calls = 0;
  const r = pair({ left: () => '', right: () => { calls++; } });
  assert.throws(() => r.fromLeft('a', 'ü'.repeat(2049)), /Invalid/);
  const a = r.fromLeft('a', 'check');
  r.close();
  await assert.rejects(a, /closed/);
  assert.equal(calls, 0);
  assert.throws(() => r.fromRight('b', 'go'), /closed/);
});
test('a stalled handler closes the pair', async () => {
  const r = pair({ left: () => '', right: () => new Promise(() => {}), timeoutMs: 20 });
  await assert.rejects(r.fromLeft('a', 'check'), /timed out/);
  assert.throws(() => r.fromLeft('a', 'check'), /closed/);
});
