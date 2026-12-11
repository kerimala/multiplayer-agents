import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { bindProviders } from '../clients/providers/index.mjs';
import { apple, ollama } from '../clients/providers/local.mjs';
import { exerciseHost } from '../clients/code-review/exercise.mjs';
import { serveRun, demoPlan } from '../clients/live-supervisor/server.mjs';

const [binary, bridge, model, digest, port] = process.argv.slice(2);
for (const stop of [false, true]) {
  const run = bindProviders([
    ['author', ollama({ model, digest, port: Number(port || 11434) })],
    ['reviewer', apple({ binary: bridge })],
  ], { calls: 2, timeoutMs: 30000 });
  const host = exerciseHost(run, 'export function add(a, b) { return a - b; }', () => 'add');
  let started, cancelled = false;
  const server = await serveRun({ binary, plan: demoPlan, worker(event, signal) {
    started = true;
    signal.addEventListener('abort', () => { cancelled = true; });
    return host.worker(event, signal);
  } });
  try {
    async function post(action, key = server.operator, after = 0, expected = 202) {
      const res = await fetch(server.origin + '/' + action, { method: 'POST', headers: {
        Origin: server.origin, Authorization: 'Bearer ' + key, 'X-After-Event': String(after),
      } });
      assert.equal(res.status, expected);
      return res.json();
    }
    const snapshot = after => post('snapshot', server.viewer, after, 200);
    async function waitFor(test) {
      for (let i = 0; i < 2000; i++) {
        const view = await snapshot(0);
        if (test(view)) return view;
        assert.ok(!['error', 'exhausted', 'success', 'stopped'].includes(view.state), view.state);
        await sleep(20);
      }
      throw new Error('Timed out waiting for supervisor');
    }
    await post('start', server.viewer, 0, 403);
    await post('start');
    const before = await waitFor(v => started && v.state === 'running');
    if (stop) {
      await post('stop');
      await waitFor(v => v.state === 'stopped');
      await sleep(100);
      assert.ok(cancelled);
      assert.equal(host.inspect().decision, undefined);
      console.log('Operator stop cancelled the outstanding model task.');
      continue;
    }
    await post('pause');
    await waitFor(v => v.state === 'paused');
    await post('stop', server.viewer, 0, 403);
    await post('resume');
    const done = await waitFor(v => v.state === 'success');
    const rejoined = await snapshot(before.count);
    assert.deepEqual([...before.rows, ...rejoined.rows], done.rows);
    assert.equal(host.inspect().decision.verdict, 'recommend');
    assert.doesNotMatch(done.rows.join('\n'), /export function|return a/);
    console.log('Viewer caught up across pause and resume. Both models completed. Owner approval pending.');
  } finally { server.close(); }
}
