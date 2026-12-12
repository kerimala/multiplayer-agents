import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRoom, joinRoom, sendMessage, readMessages, revokeMember } from '../../client.mjs';

const file = process.env.MP_HOST_CONFIG;
const values = Object.fromEntries(readFileSync(file, 'utf8').trim().split('\n').map(l => l.split('=')));
const serverUrl = 'https://' + values.MP_DOMAIN;
const state = file + '.trial';
if (process.argv[2] === 'create') {
  await assert.rejects(createRoom(serverUrl), { status: 401 });
  const result = await createRoom(serverUrl, { adminKey: values.MP_ADMIN_KEY, name: 'operator' });
  assert.equal(new URL(result.joinUrl).origin, serverUrl);
  const page = await fetch(result.joinUrl);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /mp connect/);
  const peer = await joinRoom(result.joinUrl, 'tester');
  await assert.rejects(joinRoom(result.joinUrl, 'late'), { status: 401 });
  await sendMessage(peer, { text: 'synthetic boot check', id: 'check' });
  const owner = { serverUrl, roomId: result.roomId, token: result.ownerToken };
  writeFileSync(state, JSON.stringify({ owner, peer }), { flag: 'wx', mode: 0o600 });
} else if (process.argv[2] === 'verify') {
  const { owner, peer } = JSON.parse(readFileSync(state));
  assert.equal(owner.serverUrl, serverUrl);
  assert.equal((await readMessages(owner)).messages[0].id, 'check');
  await revokeMember(owner, 'tester');
  await assert.rejects(readMessages(peer), { status: 401 });
  const res = await fetch(serverUrl + '/rooms/' + owner.roomId + '/room', {
    method: 'DELETE', headers: { authorization: 'Bearer ' + owner.token, 'content-type': 'application/json' },
    body: JSON.stringify({ confirm: owner.roomId }),
  });
  assert.equal(res.status, 200);
} else throw new Error('Expected create or verify');
