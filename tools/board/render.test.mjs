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
  assert.match(page, /In progress<em>1.*Available<em>1.*Expired claim.*Replied<em>1/);
  const offline = render({ online: false, messages });
  assert.match(offline, /Room unavailable/);
  assert.doesNotMatch(offline, /job0/);
});

test('show owners, reply authors and requesters distinctly without losing filter empty states', () => {
  const page = render({ view: 'replies', messages: [{ kind: 'task', id: 'ops', text: 'Review', from: 'amy',
    to: 'lee', owner: 'lee', reply: 'ready', seq: 4 }] });
  assert.match(page, /From amy/);
  assert.match(page, /<bdi>lee<\/bdi>/);
  assert.match(page, /href="open.html"/);
  assert.match(page, /href="replies.html" aria-current="page"/);
  assert.match(render({}), /No tasks yet/);
  assert.doesNotMatch(render({ online: false }), /Filter tasks/);
});

test('each filtered view keeps the room totals and only includes matching rows', () => {
  const task = { kind: 'task', text: 'Review', id: 'first' };
  const answered = { ...task, id: 'second', reply: 'ready' };
  const messages = [task, answered];
  const open = render({ view: 'open', messages });
  assert.match(open, /All <span>2.*Open <span>1.*Replied <span>1.*first/);
  assert.doesNotMatch(open, /second/);
  assert.doesNotMatch(render({ view: 'replies', messages }), /first<\/code>/);
  assert.match(render({ view: 'open', messages: [answered] }), /No open tasks/);
  assert.match(render({ view: 'replies', messages: [task] }), /No replies yet/);
});
