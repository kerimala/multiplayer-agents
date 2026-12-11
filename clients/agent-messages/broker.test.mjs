import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { Disconnected } from '../room/connection.mjs';
import { Journal } from '../room/worker/journal.mjs';
import { listen } from '../room/worker/listen.mjs';
import { project } from '../room/worker/adapter.mjs';
import { readReceipt, sendRequest } from './room.mjs';

// Exercise the real broker and worker. Only the enrolled SSH bridge is replaced
// here by local test identities. Never load a private invitation in CI.
test('a live room worker handles one addressed check after a lost send receipt', {
  skip:process.platform === 'win32', timeout:15000,
}, async t => {
  const dir = mkdtempSync('/tmp/mp-send-');
  const broker = spawn(join(project, 'target/debug/multiplayer-room'),
    ['inbox',join(project,'examples/room.json'),'queue.sock',dir], {cwd:dir});
  const closed = once(broker, 'close');
  t.after(async () => {
    broker.kill();
    await closed;
    rmSync(dir, {recursive:true, force:true});
  });
  const path = join(dir, 'queue.sock');
  for (let n = 0; !existsSync(path) && n < 200; n++) await delay(20);
  assert.ok(existsSync(path), 'Build multiplayer-room first');
  const exchange = actor => async (request, signal) => {
    const socket = connect({path, signal});
    socket.write(actor + ' ' + JSON.stringify(request) + '\n');
    let body = '';
    socket.setEncoding('utf8');
    for await (const chunk of socket) body += chunk;
    return JSON.parse(body);
  };
  const runtime = exchange('runtime');
  const supervisor = exchange('supervisor');
  const signal = AbortSignal.timeout(10000);
  const current = () => true;
  await runtime({op:'send', id:'human', to:'supervisor', text:'Please approve'}, signal);
  const journal = new Journal(join(dir, 'journal'));
  t.after(() => journal.close());
  journal.acquire();
  const grant = {id:'local', actor:'supervisor', peer:'runtime', jobs:1, expires:Date.now()+10000};
  journal.start(grant);
  let sends = 0;
  async function query(req, signal) {
    const ack = await runtime(req, signal);
    if (req.op === 'send' && ++sends === 1) throw new Disconnected();
    return ack;
  }
  const route = {actor:'runtime', peer:'supervisor', id:'verify', query, current, signal};
  const [receipt] = await Promise.all([
    sendRequest(route), listen({grant, journal, query:supervisor, current, signal}),
  ]);
  assert.equal(receipt.state, 'matched');
  assert.deepEqual(await sendRequest(route), receipt);
  assert.deepEqual(await readReceipt(route), receipt);
  assert.equal(sends, 1);
  assert.equal(journal.session().spent, 1);
  const human = (await runtime({op:'list'}, signal)).items.find(item => item.id === 'human');
  assert.equal(human.owner, null);
  assert.equal(human.reply, null);
});
