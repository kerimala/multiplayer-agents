import { mkdtempSync, renameSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { loadConfig, getStatus, readMessages } from '../../client.mjs';
import { render } from './render.mjs';

const cfg = loadConfig();
const folder = mkdtempSync(join(tmpdir(), 'mp-board-'));
const path = join(folder, 'room.html');
let announced = false;
const stop = new AbortController();
const clean = () => rmSync(folder, { recursive: true, force: true });
function write(snapshot) {
  // Separate local pages keep filters stable through script-free timed reloads.
  const now = Date.now();
  for (const view of ['open', 'replies', 'room']) {
    const file = join(folder, view + '.html');
    writeFileSync(file + '.tmp', render({ ...snapshot, now, view }), { mode: 0o600 });
    renameSync(file + '.tmp', file);
  }
}
function sameRoom() {
  const current = loadConfig();
  return current.roomId === cfg.roomId && current.serverUrl === cfg.serverUrl && current.token === cfg.token;
}
for (const event of ['SIGINT', 'SIGTERM']) process.once(event, () => {
  stop.abort();
  clean();
});
try {
  while (!stop.signal.aborted) {
    let view;
    try {
      if (!sameRoom()) break;
      const [{ messages }, { agents }] = await Promise.all([readMessages(cfg), getStatus(cfg)]);
      if (!sameRoom()) break;
      view = { messages, agents, refresh: true };
    } catch (error) {
      if (error.status === 401 || error.status === 403) break;
      view = { online: false, refresh: true };
    }
    if (stop.signal.aborted) break;
    write(view);
    if (!announced) console.log('Open the temporary local file:', path);
    announced = true;
    await sleep(5000, undefined, { signal: stop.signal }).catch(() => {});
  }
} finally { clean(); }
