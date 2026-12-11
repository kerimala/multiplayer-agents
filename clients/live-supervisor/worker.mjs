import { homedir } from 'node:os';
import { join } from 'node:path';
import { enrollment } from '../room/ssh.mjs';
import { Journal } from '../room/worker/journal.mjs';
import { project } from '../room/worker/adapter.mjs';
import { serveSession } from './server.mjs';
import { workerSession } from './worker-session.mjs';

process.umask(0o077);
const device = enrollment();
const journal = new Journal(join(homedir(), '.multiplayer-agents', 'worker', device.scope));
const local = await serveSession(workerSession({ journal, current: device.current, project }));
console.log('Open', local.origin, 'and paste one token. Keep tokens private.');
console.log('Operator', local.operator);
console.log('Viewer  ', local.viewer);
console.log('Ctrl+C disconnects this dashboard. Stop the listener separately.');
for (const event of ['SIGINT', 'SIGTERM']) process.once(event, local.close);
