import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRelay } from '../../relay.mjs';
import { createRoom, joinRoom, claimTask, replyTask } from '../../client.mjs';
import { validate, publish as dispatch, suggest, assess, assignment } from './plan.mjs';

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
  const publish = (cfg, plan, id) => dispatch(cfg, plan, id, join(dir, 'records'));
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
  const race = await Promise.allSettled([publish(cfg, plan, 'api'), publish(cfg, plan, 'api')]);
  assert.equal(race.filter(r => r.status === 'fulfilled').length, 1);
  await assert.rejects(publish(cfg, plan, 'api'));
  await claimTask(peer, 'api');
  const result = await replyTask(peer, 'api', 'tests passed');
  await assert.rejects(publish(cfg, plan, 'ui'));
  const { sendMessage } = await import('../../client.mjs');
  const other = { ...plan, tasks: [{ ...first, id: 'expired' }] };
  await publish(cfg, other, 'expired');
  await claimTask(peer, 'expired');
  await replyTask(peer, 'expired', 'completed');
  plan.approved = { api: result.seq - 1 };
  await assert.rejects(publish(cfg, plan, 'ui'));
  plan.approved.api = result.seq;
  assert.equal((await publish(cfg, plan, 'ui')).id, 'ui');
  await assert.rejects(publish(cfg, { ...plan, base: '2'.repeat(40) }), /collision/);
  for (let i = 0; i < 500; i++) await sendMessage(cfg, { text: 'later' });
  assert.equal((await publish(cfg, other))[0].state, 'missing');
  await assert.rejects(publish(cfg, other, 'expired'), /unavailable/);
  await assert.rejects(publish(cfg, { ...other, base: '2'.repeat(40) }, 'expired'), /unavailable/);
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

test('a failed response leaves one private marker and blocks blind resends', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'mp-gap-'));
  let posts = 0;
  const server = createServer((req, res) => {
    req.resume();
    if (req.method === 'POST') {
      posts++;
      assert.equal(readdirSync(dir).length, 1);
      res.writeHead(503).end();
    } else res.end(JSON.stringify({ messages: [], cursor: 0 }));
  });
  t.after(() => { server.closeAllConnections(); server.close(); rmSync(dir, { recursive: true, force: true }); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const serverUrl = 'http://127.0.0.1:' + server.address().port;
  const cfg = { serverUrl, roomId: '1'.repeat(32), name: 'amy', token: 'synthetic' };
  const plan = { serverUrl, roomId: cfg.roomId, actor: 'amy', base, tasks: [first] };
  await assert.rejects(dispatch(cfg, plan, 'api', dir), /503/);
  const [file] = readdirSync(dir);
  assert.match(file, /^[a-f0-9]{64}$/);
  assert.match(readFileSync(join(dir, file), 'utf8'), /^[a-f0-9]{64}\n$/);
  assert.equal((await dispatch(cfg, plan, null, dir))[0].state, 'missing');
  await assert.rejects(dispatch(cfg, plan, 'api', dir), /unavailable/);
  assert.equal(posts, 1);
  const roomId = '2'.repeat(32);
  assert.equal((await dispatch({ ...cfg, roomId }, { ...plan, roomId }, null, dir))[0].state, 'ready');
});
