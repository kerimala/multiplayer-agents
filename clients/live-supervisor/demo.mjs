import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { accessSync, constants } from 'node:fs';
import { demoPlan, serveRun } from './server.mjs';

const exe = process.platform === 'win32' ? 'multiplayer.exe' : 'multiplayer';
const binary = fileURLToPath(new URL('../../target/debug/' + exe, import.meta.url));
try { accessSync(binary, constants.X_OK); }
catch { throw new Error('Build the CLI first with cargo build --locked --bin multiplayer'); }

const local = await serveRun({
  binary, plan: demoPlan,
  async worker({task}, signal) {
    await delay(8000, undefined, {signal});
    return task + '.v1';
  },
});
console.log('Open', local.origin, 'and paste one token. Keep these tokens private.');
console.log('Operator', local.operator);
console.log('Viewer  ', local.viewer);
console.log('Synthetic workers. Ctrl+C ends the server and stops active work.');
for (const event of ['SIGINT', 'SIGTERM']) process.once(event, local.close);
