import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('style.css', import.meta.url), 'utf8');
const esc = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
const line = (value, max = 145) => {
  const clean = String(value ?? '').replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, ' ');
  return esc(clean.slice(0, max)) + (clean.length > max ? '…' : '');
};
const dot = name => '<i></i>' + esc(name);
const empty = text => '<p class="empty">' + text + '</p>';

export function render({ messages = [], agents = [], online = true, now = Date.now(), refresh = false }) {
  const tasks = messages.filter(m => m.kind === 'task').reverse();
  const expired = m => m.expiresAt != null && m.expiresAt <= now;
  const lane = m => m.reply ? 2 : m.owner && !expired(m) ? 1 : 0;
  const lanes = ['Available', 'In progress', 'Replied'].map((name, i) => {
    const list = tasks.filter(m => lane(m) === i);
    const cards = list.map(m => {
      const who = i === 0 ? m.to || 'Open to all' : m.owner;
      const label = i === 0 && expired(m) ? 'Expired claim' : m.from;
      return '<article><div class="meta"><code>' + esc(m.id) + '</code><span>' + esc(label) +
        '</span></div><h3>' + line(m.text) + '</h3>' +
        (m.reply ? '<blockquote>' + line(m.reply) + '</blockquote>' : '') +
        '<footer><b>' + esc(who?.[0]?.toUpperCase() ?? '?') + '</b>' + esc(who) +
        '<small>#' + esc(m.seq) + '</small></footer></article>';
    });
    return '<section class="lane"><h2>' + dot(name) + '<em>' + list.length +
      '</em></h2>' + (cards.join('') || empty(['No waiting tasks', 'No active claims', 'No replies yet'][i])) + '</section>';
  });
  const people = agents.map(a => '<li><strong>' + esc(a.name) +
    '</strong><span>' + line(a.workingOn || 'No update', 90) + '</span></li>');
  const notes = messages.filter(m => m.kind === 'message').slice(-5).reverse().map(m =>
    '<li><strong>' + esc(m.from) + '</strong><span>' + line(m.text, 180) + '</span></li>');
  return '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    (refresh ? '<meta http-equiv="refresh" content="5">' : '') +
    '<title>Room activity · Multiplayer Agents</title><style>' + css + '</style></head><body>' +
    '<nav><div><span class="mark" aria-hidden="true">∥</span>Multiplayer Agents</div><small>Local view &nbsp; / &nbsp; Read only</small></nav>' +
    '<main><header><div><h1>Room activity</h1><p>' + (online ? 'Latest ' + tasks.length +
      ' tasks in room history' : 'Room unavailable. Updates paused.') + '</p></div>' +
    '<div class="stamp">' + (online ? 'Updated ' : 'Checked ') + new Date(now).toISOString().slice(11, 19) + ' UTC</div></header>' +
    (online ? '<div class="grid">' + lanes.join('') + '</div><div class="detail">' +
      '<section><h2>Recent status <em>' + people.length + '</em></h2><p>Reported in the last two minutes</p>' +
      (people.length ? '<ul>' + people.join('') + '</ul>' : empty('No recent updates')) +
      '</section><section><h2>Room messages</h2><p>Latest five messages</p>' +
      (notes.length ? '<ul>' + notes.join('') + '</ul>' : empty('No messages yet')) + '</section></div>' : '') +
    '<aside>Room text is unverified. A reply is not approval. Check the update time before acting.</aside></main></body></html>';
}
