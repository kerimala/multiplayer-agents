import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('style.css', import.meta.url), 'utf8');
const esc = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
function line(value, max = 180) {
  const clean = String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ');
  const chars = Array.from(clean);
  return esc(chars.slice(0, max).join('')) + (chars.length > max ? '…' : '');
}

const paths = {
  logo: '<rect x="2" y="6" width="13" height="16" rx="4"/><rect x="9" y="2" width="13" height="16" rx="4"/>',
  view: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  working: '<circle cx="12" cy="12" r="9"/><path fill="currentColor" stroke="none" d="M12 6a6 6 0 0 1 0 12Z"/>',
  available: '<circle cx="12" cy="12" r="9" stroke-dasharray="3 4"/>',
  replied: '<path d="m9 5-7 6 7 6m-7-6h11q8 0 8 8"/>',
  people: '<circle cx="9" cy="8" r="3.5"/><path d="M2 20v-1a7 5 0 0 1 14 0v1M16 5a3.5 3.5 0 0 1 0 7m2 3q4 1 4 5"/>',
  chat: '<path d="M4 17a9 8 0 1 1 5 3l-6 1Z"/>',
  offline: '<path d="m3 3 18 18M6 17l-3 3m14-14 3-3M7 10l-2 2 7 7 2-2m-4-7 3-3m1 6 2-2"/>',
};
const icon = key => '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + paths[key] + '</svg>';
function person(name) {
  if (!name) return '<span class="muted">Unassigned</span>';
  const id = String(name);
  const color = Array.from(id).reduce((n, c) => (n * 33 + c.codePointAt(0)) >>> 0, 0) % 4;
  return '<span class="person"><span aria-hidden="true" class="avatar a' + color + '">' +
    line(Array.from(id)[0]?.toUpperCase(), 1) + '</span><bdi>' + line(name) + '</bdi></span>';
}
const empty = text => '<p class="empty">' + text + '</p>';

function tasksView(tasks, now, view) {
  const expired = m => !m.reply && m.expiresAt != null && m.expiresAt <= now;
  const groups = [
    { key: 'working', name: 'In progress', items: [] },
    { key: 'available', name: 'Available', items: [] },
    { key: 'replied', name: 'Replied', items: [] },
  ];
  for (const m of tasks) groups[m.reply ? 2 : m.owner && !expired(m) ? 0 : 1].items.push(m);
  const sections = groups.map(({ key, name, items }) => {
    if (!items.length || (view === 'open' && key === 'replied') ||
        (view === 'replies' && key !== 'replied')) return '';
    const rows = items.map(m => {
      const who = key === 'available' ? m.to : m.owner;
      const note = m.reply ? '<blockquote>' + icon('replied') + '<bdi>' + line(m.reply, 280) + '</bdi></blockquote>' : '';
      const state = expired(m) ? '<strong>Expired claim</strong>' : '';
      return '<article><code title="' + line(m.id) + '">' + line(m.id) + '</code><div class="summary"><h3 dir="auto">' +
        line(m.text, 240) + '</h3>' + note + '<p>' + state + 'From ' + line(m.from) +
        ' <span>·</span> #' + line(m.seq) + '</p></div><div class="assignee">' +
        (key === 'available' && who ? '<span class="muted">To</span>' : '') + person(who) + '</div></article>';
    });
    return '<section class="group ' + key + '"><h2>' + icon(key) + name + '<em>' + items.length +
      '</em></h2>' + rows.join('') + '</section>';
  }).join('');
  const replies = groups[2].items.length;
  const tab = (key, label, count) => '<a href="' + key + '.html"' +
    (view === key ? ' aria-current="page"' : '') + '>' + label + ' <span>' + count + '</span></a>';
  const hint = !tasks.length ? 'No tasks yet. Send a task from your agent or the CLI.'
    : view === 'open' ? 'No open tasks.' : 'No replies yet.';
  return '<div class="task-head"><h1>Tasks</h1><nav aria-label="Filter tasks">' +
    tab('room', 'All', tasks.length) + tab('open', 'Open', tasks.length - replies) +
    tab('replies', 'Replied', replies) + '</nav></div>' + (sections || empty(hint));
}

function activity(agents, messages) {
  const people = agents.map(a => '<li>' + person(a.name) +
    '<p dir="auto">' + line(a.workingOn || 'No update') + '</p></li>');
  const notes = messages.filter(m => m.kind === 'message').slice(-5).reverse().map(m =>
    '<li><div>' + person(m.from) + '<small>#' + line(m.seq) +
    '</small></div><p dir="auto">' + line(m.text, 280) + '</p></li>');
  return '<aside><section><h2>' + icon('people') + 'Agents</h2><p>Updates in the last two minutes</p>' +
    (people.length ? '<ul>' + people.join('') + '</ul>' : empty('No recent status updates.')) +
    '</section><section><h2>' + icon('chat') + 'Messages</h2>' +
    (notes.length ? '<ul>' + notes.join('') + '</ul>' : empty('No messages yet.')) + '</section></aside>';
}

export function render({ messages = [], agents = [], online = true, now = Date.now(), refresh = false, view = 'room' }) {
  const tasks = messages.filter(m => m.kind === 'task').reverse();
  const iso = new Date(now).toISOString();
  return '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    (refresh ? '<meta http-equiv="refresh" content="5">' : '') +
    '<title>Room activity · Multiplayer Agents</title><style>' + css + '</style></head><body>' +
    '<header><div class="wrap bar"><div class="brand">' + icon('logo') +
    'Multiplayer Agents<span class="crumb">Room activity</span></div><div class="context"><span>' +
    icon('view') + 'Read only</span><time datetime="' + iso + '">' + (online ? 'Updated ' : 'Checked ') +
    iso.slice(11, 19) + ' UTC</time></div></div></header>' +
    (online ? '<main class="wrap"><div class="tasks">' + tasksView(tasks, now, view) + '</div>' +
      activity(agents, messages) + '</main><footer class="wrap">Replies are self-reported. Verify the work before approving it.</footer>'
      : '<main class="wrap offline">' + icon('offline') + '<h1>Room unavailable</h1>' +
        '<p>Check your connection and run <code>mp doctor</code>.' +
        (refresh ? ' The board will retry automatically.' : '') + '</p></main>') + '</body></html>';
}
