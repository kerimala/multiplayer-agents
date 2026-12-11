"use strict";
// Only the loopback host serves this script. Keep the offline viewer network-free.
(() => {
  let token, generation = 0, timeout, rows = [];
  const buttons = [...document.querySelectorAll('[data-op]')];
  const allowed = {
    ready: ['start'], running: ['pause', 'stop'], paused: ['resume', 'stop'],
    starting: ['stop'], pausing: ['stop'], resuming: ['stop'], stopping: [],
  };
  const disconnect = (message = '') => {
    generation++;
    token = '';
    rows = [];
    clearTimeout(timeout);
    stop();
    el('run').hidden = el('session-bar').hidden = el('operator').hidden = true;
    el('connect').hidden = el('join').disabled = false;
    el('connection').textContent = message;
  };

  function send(path) {
    return fetch('/' + path, {
      method: 'POST', credentials: 'omit', redirect: 'error',
      headers: {Authorization: 'Bearer ' + token, 'X-After-Event': String(rows.length)},
      signal: AbortSignal.timeout(5000),
    });
  }

  async function refresh(command) {
    const current = ++generation;
    clearTimeout(timeout);
    for (const button of buttons) button.disabled = true;
    let message = '';
    try {
      if (command) {
        const response = await send(command);
        if (current !== generation) return;
        if (!response.ok) message = 'Command rejected. Check the latest state.';
      }
      const response = await send('snapshot');
      if (current !== generation) return;
      if (response.status === 503) throw new Error('Temporary interruption');
      if (!response.ok) return disconnect('Connection refused. Check the token and local server.');
      const snapshot = await response.json();
      if (current !== generation) return;
      const {role, state, count} = snapshot;
      if (count !== rows.length + snapshot.rows.length)
        return disconnect('Unexpected event gap. Reconnect for the full run.');
      el('connect').hidden = true;
      el('session-bar').hidden = false;
      el('operator').hidden = role !== 'operator';
      el('phase').textContent = state;
      el('role').textContent = role === 'operator' ? 'Operator' : 'Viewer · read only';
      if (state === 'error') message = 'The host stopped unexpectedly. Check the local setup.';
      el('connection').textContent = message;
      el('worker-info').hidden = !snapshot.worker;
      if (snapshot.worker) {
        const {spent, limit, pending, done, review, listening} = snapshot.worker;
        el('worker-info').hidden = false;
        el('worker-info').textContent = [
          'Room worker', listening ? 'Listening' : 'Listener offline',
          spent + ' of ' + limit + ' jobs used', pending + ' pending',
          done + ' closed', review + ' for local review',
        ].join(' · ');
      }
      if (snapshot.rows.length) {
        const next = rows.concat(snapshot.rows);
        const selection = rows.length ? expanded : null;
        const raw = next.join('\n') + '\n';
        const {warnings} = Replay.parse(raw);
        if (warnings.some(text => text !== 'Incomplete recording. No terminal event.'))
          return disconnect('The host returned an invalid history.');
        rows = next;
        el('run').hidden = false;
        load(raw, 'Live run');
        if (selection) { expanded = selection; render(cursor); }
        if (allowed[state]) el('warnings').textContent = '';
      }
      for (const button of buttons) {
        button.hidden = !allowed[state]?.includes(button.dataset.op);
        button.disabled = button.hidden;
      }
      if (!allowed[state] && state !== 'offline') return;
    } catch {
      if (current !== generation) return;
      if (!rows.length && el('session-bar').hidden) return disconnect('Local server unavailable.');
      el('phase').textContent = 'Disconnected';
      el('connection').textContent = 'Reconnecting from event ' + rows.length + '. Check the result before retrying any command.';
    }
    timeout = setTimeout(() => refresh(), 750);
  }

  el('join').onclick = () => {
    token = el('token').value.trim();
    el('token').value = '';
    if (!token) return;
    el('join').disabled = true;
    refresh();
  };
  el('token').onkeydown = event => {
    if (event.key === 'Enter') el('join').click();
  };
  for (const button of buttons) button.onclick = () => refresh(button.dataset.op);
  el('disconnect').onclick = () => location.reload();
})();
