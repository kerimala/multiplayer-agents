import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import replay from '../supervisor/replay.js';

const lines = readFileSync(new URL('../../docs/fixtures/room.jsonl', import.meta.url), 'utf8').trim().split(/\r?\n/);
const first = lines[0] + '\n';
const trace = lines.join('\n') + '\n';

test('waits for complete events and follows a run to completion', () => {
  assert.equal(replay.follow('', Buffer.from(lines[0])), null);
  const a = replay.follow('', Buffer.from(first + '{'));
  assert.equal(a.raw, first);
  assert.equal(a.finished, false);
  assert.equal(replay.follow(first, Buffer.concat([Buffer.from(first), Buffer.of(0xc3)])), null);
  assert.equal(replay.follow(first, Buffer.from(trace)).finished, true);
});
test('refuses edits, gaps, invalid UTF-8 and unexpected trailing content', () => {
  assert.throws(() => replay.follow(first, Buffer.alloc(0)), /truncated/);
  assert.throws(() => replay.follow(first, Buffer.from(' ' + trace)), /changed/);
  assert.throws(() => replay.follow(first, Buffer.from(first + lines[2] + '\n')), /gap/);
  assert.throws(() => replay.follow('', Buffer.of(255, 10)));
  assert.throws(() => replay.follow('', Buffer.from(trace + '{')), /final event/);
  assert.throws(() => replay.follow('', Buffer.alloc(replay.maxBytes + 1)), /large/);
});
