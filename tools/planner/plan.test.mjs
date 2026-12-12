import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRelay } from '../../relay.mjs';
import { createRoom, joinRoom, claimTask, replyTask } from '../../client.mjs';
import { validate, publish, suggest, assess, assignment } from './plan.mjs';

const base = '1'.repeat(40);
const first = { id: 'api', to: 'ben', work: 'Add API', accept: 'Test passes', needs: [] };
const second = { ...first, id: 'ui', needs: ['api'] };
test('model proposes work only; reject cycles, missing prerequisites and duplicate IDs', () => {
  const plan = suggest('build app', base, () => JSON.stringify({ tasks: [{ ...first, command: "untrusted" }, second], approved: { api: 4 } }));
  assert.equal(plan.approved, undefined);
  assert.deepEqual(plan.tasks, [first, second]);
  for (const tasks of [[first, first], [second], [first, { ...second, needs: ['ui'] }],
    [{ ...first, needs: ['ui'] }, second], [{ ...first, accept: '' }]])
    assert.throws(() => validate({ base, tasks }));
});
test('publish on explicit selection and gate dependencies on exact accepted replies', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'mp-plan-'));
  const server = createRelay({ dir, adminKey: '', baseUrl: '' });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); rmSync(dir, { recursive: true, force: true }); });
  const serverUrl = 'http://127.0.0.1:' + server.address().port;
  const { roomId, ownerToken, joinUrl } = await createRoom(serverUrl, { name: 'amy' });
  const cfg = { serverUrl, roomId, name: 'amy', token: ownerToken };
  const peer = await joinRoom(joinUrl, 'ben');
  const plan = { serverUrl, roomId, actor: 'amy', base, tasks: [first, second] };
  await assert.rejects(publish(cfg, { ...plan, actor: 'other' }, 'api'));
  assert.deepEqual((await publish(cfg, plan)).map(x => x.state), ['ready', 'blocked']);
  await publish(cfg, plan, 'api');
  await assert.rejects(publish(cfg, plan, 'api'));
  await claimTask(peer, 'api');
  const result = await replyTask(peer, 'api', 'tests passed');
  await assert.rejects(publish(cfg, plan, 'ui'));
  plan.approved = { api: result.seq - 1 };
  await assert.rejects(publish(cfg, plan, 'ui'));
  plan.approved.api = result.seq;
  assert.equal((await publish(cfg, plan, 'ui')).id, 'ui');
  await assert.rejects(publish(cfg, { ...plan, base: '2'.repeat(40) }), /collision/);
});

test('both parallel replies must survive retention and match the reviewed revisions', () => {
  const ui = { ...second, needs: [] };
  const review = { ...first, id: 'review', to: 'lee', needs: ['api', 'ui'] };
  const plan = { base, tasks: [first, ui, review], approved: { api: 4, ui: 7 } };
  const messages = [first, ui].map((t, i) => ({
    from: 'amy', kind: 'task', id: t.id, to: t.to, owner: t.to, text: assignment(base, t),
    reply: 'ready for review', seq: [4, 7][i],
  }));
  const states = history => assess(plan, 'amy', history).map(row => row.state);
  assert.deepEqual(states(messages), ['accepted', 'accepted', 'ready']);
  assert.deepEqual(states(messages.slice(1)), ['missing', 'accepted', 'blocked']);
  assert.deepEqual(states([messages[0], { ...messages[1], seq: 9 }]), ['accepted', 'review', 'blocked']);
});
