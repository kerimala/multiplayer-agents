// Trusted local runner for the replay pilot. The only possible workload is
// the bundled supervisor test. All SSH destinations come from the operator.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeSsh } from './ssh.mjs';
import replay from '../supervisor/replay.js';
import { roomConnection } from './connection.mjs';
import { verifyHistory } from './proof.mjs';
const { parse, at } = replay;

const here = dirname(fileURLToPath(import.meta.url));
const sha = data => createHash('sha256').update(data).digest('hex');
const valid = (condition, reason) => { if (!condition) throw new Error(reason); };
const started = Date.now();
const tmp = mkdtempSync(join(tmpdir(), 'mp-room-'));

async function connect() {
  const ssh = await makeSsh(tmp, process.argv[2], process.argv[3], true);
  let current = JSON.parse(ssh('mpjoin', 'status').toString('utf8'));
  const { agent, run } = current;
  valid(current.kind === 'status' && ['runtime', 'supervisor'].includes(agent) && typeof run === 'string' &&
    /^[a-f0-9]{32}$/.test(run), 'Unexpected room identity.');
  console.log('Connected as ' + agent + ' in ' + ((Date.now() - started)/1000).toFixed(2) + 's.');
  const handled = new Set();
  const limit = started + 30 * 60 * 1000;
  const room = roomConnection(ssh, current, limit);
  let announced = false;
  let lastRecording;
  while (Date.now() < limit) {
    if (current.kind !== 'idle') {
      if (current.outcome !== null) {
        valid(current.outcome === 'success', 'Run stopped or expired.');
        const raw = await room.read('events');
        const count = verifyHistory(raw, lastRecording ?? await room.read('replay'));
        await room.read('status');
        console.log((handled.size ? 'Room completed. ' : 'Existing run verified. ') +
          'Both checks agreed. ' + count + ' events verified.');
        return;
      }
    }
    const a = current.assignment;
    if (a) {
      valid(a.v === 1 && a.event === 'assigned' && a.agent === agent && a.attempt === 1 &&
        (agent === 'runtime' ? ['fingerprint', 'compare'].includes(a.task) : a.task === 'check-replay'),
      'Unexpected assignment. No local work started.');
      valid(!handled.has(a.task), 'Duplicate assignment. Reconnect to check status.');
      handled.add(a.task);
      const data = await room.read('replay');
      const digest = sha(data);
      lastRecording = data;
      const expected = a.task === 'compare' ? ['check-replay', 'fingerprint'] :
        a.task === 'check-replay' ? ['fingerprint'] : [];
      valid(JSON.stringify(Object.keys(a.inputs).sort()) === JSON.stringify(expected)
        && expected.every(id => a.inputs[id] === digest), 'Recording changed. No result submitted.');
      const { events, warnings } = parse(data.toString('utf8'));
      const replay = at(events, events.length);
      valid(!warnings.length && replay.outcome === 'success' && replay.tasks.size === 6 &&
        replay.tasks.get('pages')?.winner?.result === 'pages.v2' &&
        replay.tasks.get('package')?.winner?.result === 'package.v1', 'Unexpected recording.');
      if (a.task === 'check-replay') {
        const fixture = join(tmp, 'recording.jsonl');
        writeFileSync(fixture, data, { mode: 0o600 });
        execFileSync(process.execPath, ['--test', join(here, '../supervisor/replay.test.js')],
          { env: { ...process.env, DEMO_JSONL: fixture }, stdio: 'inherit', timeout: 30000 });
      }
      await room.complete(a, digest);
      console.log('Verified ' + a.task + '. Result accepted.');
      announced = false;
    }
    if (!announced) { console.log('Waiting for the room. Ctrl+C to leave.'); announced = true; }
    current = await room.read('next');
  }
  throw new Error('Local 30-minute wait ended. Rejoin to resume.');
}

try { await connect(); }
catch (error) { console.error(error.message); process.exitCode = 1; }
finally { rmSync(tmp, { recursive: true, force: true }); }
