import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { demoPlan, serveRun } from './server.mjs';
import replay from '../supervisor/replay.js';

const exe = process.platform === 'win32' ? 'multiplayer.exe' : 'multiplayer';
const binary = fileURLToPath(new URL('../../target/debug/' + exe, import.meta.url));

async function setup(t, worker) {
  const local = await serveRun({binary, plan: demoPlan, worker});
  const {origin, operator, viewer} = local;
  t.after(() => local.close());
  function send(path, key = operator, headers = {}, body) {
    return fetch(origin + '/' + path, { method: 'POST', body,
      headers: {Origin: origin, Authorization: 'Bearer ' + key, ...headers} });
  }
  async function until(predicate, after = 0) {
    const end = Date.now() + 5000;
    while (Date.now() < end) {
      const response = await send('snapshot', viewer, {'X-After-Event': String(after)});
      assert.equal(response.status, 200);
      const data = await response.json();
      assert.equal(data.role, 'viewer');
      if (predicate(data)) return data;
      await wait(25);
    }
    assert.fail('Timed out waiting for run');
  }
  return {...local, send, until};
}

test('loopback host rejects bad origins, hostnames, commands and unauthorized roles', async t => {
  const {origin, operator, viewer, send} = await setup(t, () => assert.fail('unexpected dispatch'));
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  const page = await (await fetch(origin)).text();
  assert.ok(page.includes('Session token') && !page.includes(operator) && !page.includes(viewer));
  assert.equal((await fetch(origin + '/start')).status, 404);
  assert.equal((await fetch(origin + '/snapshot', {method:'POST'})).status, 403);
  assert.equal((await send('snapshot', 'wrong')).status, 401);
  assert.equal((await send('snapshot', operator, {Origin:'https://example.invalid'})).status, 403);
  const badHost = await new Promise((resolve, reject) => {
    request(origin, {headers:{Host:'example.invalid'}}, res => {
      res.resume();
      resolve(res.statusCode);
    }).on('error', reject).end();
  });
  assert.equal(badHost, 403);
  for (const command of ['start', 'pause', 'resume', 'stop']) {
    assert.equal((await send(command, viewer)).status, 403);
  }
  assert.equal((await send('complete')).status, 404);
  assert.equal((await send('start', operator, {}, 'anything')).status, 400);
  assert.equal((await send('snapshot', viewer, {'X-After-Event':'-1'})).status, 400);
  assert.equal((await send('snapshot', viewer, {'X-After-Event':'1'})).status, 409);
  assert.equal((await (await send('snapshot')).json()).state, 'ready');
});

test('operator pauses a real run, viewer catches up across resume with no duplicate dispatch', async t => {
  const work = [];
  const {viewer, send, until} = await setup(t, (event, signal) =>
    new Promise(resolve => work.push({event, signal, resolve})));
  assert.equal((await send('start')).status, 202);
  const first = await until(s => s.count === 2);
  assert.equal((await send('start')).status, 409);
  assert.equal((await send('pause')).status, 202);
  await until(s => s.state === 'paused');
  work[0].resolve('draft.v1');
  await until(s => s.state === 'paused' && s.count === 4);
  assert.equal(work.length, 1);
  assert.equal((await send('resume', viewer)).status, 403);
  assert.equal((await send('resume')).status, 202);
  await until(s => s.state === 'running' && s.count === 6);
  assert.equal(work[1].event.inputs.draft, 'draft.v1');
  work[1].resolve('review.v1');
  const rest = await until(s => s.state === 'success', first.count);
  assert.equal(work.length, 2);
  const full = [...first.rows, ...rest.rows];
  assert.deepEqual((await until(s => s.count === 8)).rows, full);
  const {events, warnings} = replay.parse(full.join('\n'));
  assert.deepEqual(warnings, []);
  assert.deepEqual(events.map(e => e.event),
    ['started','assigned','paused','completed','resumed','assigned','completed','finished']);
  assert.equal((await send('stop')).status, 409);
});

test('stop aborts pending work and a late reply cannot trigger a second task', async t => {
  let signal, finish, calls = 0;
  const {send, until} = await setup(t, (_, s) => {
    calls++;
    signal = s;
    return new Promise(resolve => { finish = resolve; });
  });
  await send('start');
  await until(s => s.count === 2);
  assert.equal((await send('stop')).status, 202);
  assert.ok(signal.aborted);
  finish('late.v1');
  const end = await until(s => s.state === 'stopped');
  assert.equal(calls, 1);
  assert.equal(end.count, 3);
  assert.equal(JSON.parse(end.rows[2]).outcome, 'stopped');
});

test('an adapter failure exhausts the plan without exposing private details', async t => {
  let calls = 0;
  const {send, until} = await setup(t, () => {
    if (calls++ === 0) return 'untrusted text';
    throw new Error('private');
  });
  await send('start');
  const end = await until(s => s.state === 'exhausted');
  assert.equal(calls, 2);
  assert.doesNotMatch(JSON.stringify(end.rows), /private|untrusted/);
});
