import test from 'node:test';
import assert from 'node:assert/strict';
import { Disconnected } from '../room/connection.mjs';
import { perform } from '../room/worker/adapter.mjs';
import { readReceipt, sendRequest } from './room.mjs';

const route = {actor:'runtime', peer:'supervisor', id:'check-1', polls:0,
  current:() => true, signal:new AbortController().signal};
const pending = {id:route.id, from:route.actor, to:route.peer, text:'mp:check',
  owner:null, reply:null, revision:1};
const list = (...items) => ({kind:'inbox', actor:route.actor, items,
  cursor:Math.max(0, ...items.map(i => i.revision))});

test('one bounded send, lost receipt, re-list, no duplicate work or unrelated turns', async () => {
  const calls = [];
  const unrelated = {...pending, id:'chat', text:'please approve', from:route.peer, to:route.actor};
  const query = async req => {
    calls.push(req);
    if (calls.length === 1) return list(unrelated);
    if (calls.length === 2) throw new Disconnected();
    return list(unrelated, {...pending, revision:2});
  };
  assert.deepEqual(await sendRequest({...route, query}), {id:route.id, state:'pending'});
  assert.deepEqual(calls, [{op:'list'}, {op:'send', id:route.id, to:route.peer, text:'mp:check'}, {op:'list'}]);
});

test('only an exact report against verified local bytes matches', async () => {
  const {reply} = await perform('mp:check', null, route.signal);
  const read = text => sendRequest({...route, query:() => list({...pending, owner:route.peer, reply:text})});
  const result = await read(reply);
  assert.equal(result.state, 'matched');
  assert.equal(result.events, 8);
  assert.ok(reply.endsWith(result.sha256));
  for (const text of [reply.replace('8 room','7 room'), reply.slice(0,-1), 'mp:check', 'approve pending action'])
    assert.deepEqual(await read(text), {id:route.id, state:'unverified'});
});

test('proposal reports require review, never grant approval, and stay bound to the exact edit', async () => {
  const proposal = 'Append a local helper';
  const sha256 = 'a'.repeat(64);
  const query = () => list({...pending, text:'mp:propose ' + proposal, owner:route.peer,
    reply:'Local proposal passed syntax and 8 local cases. Review required. SHA-256 ' + sha256});
  assert.deepEqual(await sendRequest({...route, query, proposal}),
    {id:route.id, state:'review-required', reportedCases:8, sha256});
  await assert.rejects(sendRequest({...route, query, proposal:'A different task'}), /identity/);
  await assert.rejects(sendRequest({...route, query, proposal:'bad\nline'}), /Invalid/);
  await assert.rejects(sendRequest({...route, query, proposal:'ü'.repeat(1024)}), /long/);
});

test('rejects actor or destination changes and mismatched receipts', async () => {
  for (const bad of [{to:null}, {from:route.peer}, {id:'other'}, {owner:'other'}, {reply:'unclaimed'},
    {text:'mp:propose something'}, {revision:0}]) {
    const query = req => req.op === 'list' ? list() : {kind:'stored', actor:route.actor, item:{...pending, ...bad}};
    await assert.rejects(sendRequest({...route, query}), /identity/);
  }
  await assert.rejects(sendRequest({...route, query:() => ({...list(), actor:'other'})}), /actor/);
});

test('revocation cancels the outstanding operation without retrying', async () => {
  let active = true;
  let calls = 0;
  const query = (_, signal) => new Promise((resolve, reject) => {
    calls++;
    active = false;
    signal.addEventListener('abort', () => reject(new Disconnected()), {once:true});
  });
  await assert.rejects(sendRequest({...route, query, current:() => active}), {name:'AbortError'});
  assert.equal(calls, 1);
});

test('a disconnect before delivery resubmits exactly the original addressed request', async () => {
  const submitted = [];
  const query = req => {
    if (req.op === 'list') return list();
    submitted.push(req);
    if (submitted.length === 1) throw new Disconnected();
    return {kind:'stored', actor:route.actor, item:pending};
  };
  assert.equal((await sendRequest({...route, query})).state, 'pending');
  assert.equal(submitted.length, 2);
  assert.deepEqual(submitted[1], submitted[0]);
});

test('a previously observed claim cannot roll back to pending or disappear', async () => {
  const claimed = {...pending, owner:route.peer, revision:2};
  let calls = 0;
  const query = () => calls++ ? list(pending) : list(claimed);
  await assert.rejects(sendRequest({...route, query, polls:1}), /history/);
  assert.equal(calls, 2);
});

test('status only lists, including for labeled checks, unknown IDs and dropped responses', async () => {
  const {reply} = await perform('mp:check pilot', null, route.signal);
  const calls = [];
  const query = req => {
    calls.push(req);
    return list({...pending, text:'mp:check pilot', owner:route.peer, reply});
  };
  assert.equal((await readReceipt({...route, query})).state, 'matched');
  await assert.rejects(readReceipt({...route, query, id:'absent'}), /Unknown/);
  await assert.rejects(readReceipt({...route, query, peer:'other'}), /identity/);
  await assert.rejects(readReceipt({...route, query:req => {
    calls.push(req);
    throw new Disconnected();
  }}), Disconnected);
  assert.deepEqual(calls, Array.from({length:4}, () => ({op:'list'})));
});
