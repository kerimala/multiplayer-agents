import test from 'node:test';
import assert from 'node:assert/strict';
import { serveSession } from './server.mjs';
import { workerSession } from './worker-session.mjs';

test('room controls are scoped to one grant and replay only aggregate counts', async t => {
  let id = 'private', mode = 'active', enrolled = true;
  const journal = {
    session: () => ({ grant: { id, actor: 'local', project: 'approved' } }),
    summary: () => ({ mode, listening: true, spent: 1, limit: 3,
      jobs: [{ phase: 'running', id: 'secret', reply: 'private' }] }),
    db: { exec() {} }, close() {},
    control(action) { mode = { pause: 'paused', resume: 'active', stop: 'stopped' }[action]; return true; },
  };
  const host = { journal, current: () => enrolled, project: 'approved' };
  const server = await serveSession(workerSession(host));
  t.after(server.close);
  const post = (op, key = server.operator) => fetch(server.origin + '/' + op, {
    method: 'POST', headers: { Origin: server.origin, Authorization: 'Bearer ' + key },
  });
  const view = async () => (await post('snapshot', server.viewer)).json();
  assert.equal((await view()).worker.pending, 1);
  assert.doesNotMatch(JSON.stringify(await view()), /secret|private/);
  for (const action of ['pause', 'resume', 'stop'])
    assert.equal((await post(action, server.viewer)).status, 403);
  assert.equal((await post('start')).status, 409);
  for (const [action, expected] of [['pause', 'paused'], ['resume', 'running'], ['stop', 'stopped']]) {
    assert.equal((await post(action)).status, 202);
    assert.equal((await view()).state, expected);
  }
  mode = 'active';
  enrolled = false;
  assert.equal((await post('pause')).status, 409);
  enrolled = true;
  id = 'replacement';
  assert.equal((await view()).state, 'detached');
  assert.equal((await post('stop')).status, 409);
  assert.equal(mode, 'active');
});
