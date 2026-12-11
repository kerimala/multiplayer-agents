import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import replay from '../supervisor/replay.js';

for (const name of ['recovery', 'stop']) {
  test('CLI handoff · ' + name, () => {
    const read = path => replay.parse(readFileSync(path, 'utf8'));
    const expected = read(new URL('../../docs/fixtures/' + name + '.jsonl', import.meta.url));
    const actual = read(resolve('target/handoff', name + '.jsonl'));
    assert.deepEqual(actual.warnings, []);
    assert.deepEqual(actual.events, expected.events);
    const {events} = actual;
    const run = replay.at(events, events.length);
    assert.ok([...run.agents.values()].every(agent => !agent.active));
    if (name === 'stop') {
      assert.equal(run.outcome, 'stopped');
      assert.equal(run.tasks.get('pages').history[0].status, 'stopped');
      assert.equal(run.tasks.get('index').history.length, 0);
    } else {
      assert.equal(run.outcome, 'success');
      const stale = events.find(e => e.reason === 'stale_attempt');
      const pages = run.tasks.get('pages');
      assert.equal(pages.history[0].status, 'expired');
      assert.equal(pages.winner.agent, 'nova');
      assert.ok(pages.winner.end < stale.seq);
      assert.deepEqual(replay.at(events, stale.seq), replay.at(events, stale.seq - 1));
      assert.deepEqual(events.find(e => e.task === 'index').inputs, { pages: 'pages.v2' });
    }
  });
}

import { verifyHistory } from './proof.mjs';
const source = readFileSync(new URL('../../docs/fixtures/room-source.jsonl', import.meta.url));
const history = readFileSync(new URL('../../docs/fixtures/room.jsonl', import.meta.url), 'utf8');

test('independent device run agrees with the exact source bytes', () => {
  assert.equal(verifyHistory(history, source), 8);
  assert.throws(() => verifyHistory(history, Buffer.concat([source, Buffer.from('\n')])));
  assert.throws(() => verifyHistory(history.slice(0, history.lastIndexOf('{"v":')) , source));
});

test('a different final digest cannot pass as a valid handoff', () => {
  const frames = history.trim().split('\n').map(line => JSON.parse(line));
  frames.at(-2).result = '0'.repeat(64);
  const tampered = frames.map(e => JSON.stringify(e)).join('\n');
  // The trace is still a valid generic v1 run. The pilot has stricter semantics.
  assert.deepEqual(replay.parse(tampered).warnings, []);
  assert.throws(() => verifyHistory(tampered, source), /does not match/);
});
