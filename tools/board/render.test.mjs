import test from 'node:test';
import assert from 'node:assert/strict';
import { render } from './render.mjs';

test('escape room text and keep the local file free of scripts and network requests', () => {
  const input = '<script>alert(1)</script>';
  const page = render({ messages: [{ kind: 'task', id: 'one', text: input, reply: input, owner: 'amy' }],
    agents: [{ name: 'ben', workingOn: input }], token: 'synthetic-secret', refresh: true });
  assert.doesNotMatch(page, /<script|synthetic-secret|https?:|<iframe/i);
  assert.match(page, /&lt;script&gt;/);
  assert.match(page, /default-src 'none'/);
  assert.match(page, /http-equiv="refresh"/);
});
test('distinguish expired ownership, active claims and replies without implying approval', () => {
  const messages = [{ expiresAt: 999 }, { expiresAt: 1001 }, { reply: 'done' }]
    .map((fields, i) => ({ kind: 'task', id: 'job' + i, owner: 'amy', ...fields }));
  const page = render({ messages, now: 1000 });
  assert.match(page, /Available<em>1.*Expired claim.*In progress<em>1.*Replied<em>1/);
  const offline = render({ online: false, messages });
  assert.match(offline, /Room unavailable/);
  assert.doesNotMatch(offline, /job0/);
});
