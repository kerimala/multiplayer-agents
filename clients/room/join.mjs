// Trusted local runner for the replay pilot. The only possible workload is
// the bundled supervisor test. All SSH destinations come from the operator.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import replay from '../supervisor/replay.js';
import { verifyHistory } from './proof.mjs';
const { parse, at } = replay;

const here = dirname(fileURLToPath(import.meta.url));
const sha = data => createHash('sha256').update(data).digest('hex');
const valid = (condition, reason) => { if (!condition) throw new Error(reason); };
const started = Date.now();
const tmp = mkdtempSync(join(tmpdir(), 'mp-room-'));
const invite = join(here, 'room.invite');

function fromInvite(file) {
  // Invitations are data. Ignore all local configuration paths and commands
  // from the invitation. Select a key by matching its PUBLIC companion only.
  const { host, server, device } = JSON.parse(readFileSync(file, 'utf8'));
  valid(typeof server === 'string' && /^AAAAC3NzaC1lZDI1NTE5AAAAI[A-Za-z0-9+/]{43}$/.test(server)
    && typeof device === 'string' && /^[a-f0-9]{64}$/.test(device), 'Invalid invitation.');
  const folder = join(homedir(), '.ssh');
  let key;
  for (const item of readdirSync(folder, { withFileTypes: true })) {
    if (!item.isFile() || !item.name.endsWith('.pub')) continue;
    const pub = join(folder, item.name);
    const [type, blob] = readFileSync(pub, 'utf8').trim().split(/\s+/);
    if (type === 'ssh-ed25519' && blob && sha(Buffer.from(blob, 'base64')) === device) {
      key = existsSync(pub.slice(0, -4)) ? pub.slice(0, -4) : pub;
      break;
    }
  }
  valid(key, 'Enrolled key unavailable. Run with your verified SSH alias and identity file.');
  const known = join(tmp, 'known_hosts');
  writeFileSync(known, 'mp-pilot ssh-ed25519 ' + server + '\n', { mode: 0o600 });
  const path = known.replaceAll('\\', '/').replaceAll('%', '%%');
  valid(!/["\r\n]/.test(path), 'Unsupported temporary path.');
  return { host, key, options: ['-F', 'none', '-o', 'HostKeyAlias=mp-pilot', '-o',
    'GlobalKnownHostsFile=none', '-o', 'UserKnownHostsFile="' + path + '"'] };
}

async function connect() {
  let [host, key] = process.argv.slice(2);
  let options = process.env.MP_SSH_CONFIG ? ['-F', process.env.MP_SSH_CONFIG] : [];
  if (!host && existsSync(invite)) ({ host, key, options } = fromInvite(invite));
  if (!host) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try { host = (await rl.question('Verified SSH host or alias: ')).trim(); }
    finally { rl.close(); }
  }
  valid(typeof host === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,252}$/.test(host), 'Invalid host or alias.');
  if (key) options.push('-o', 'IdentitiesOnly=yes', '-i', resolve(key));
  const ssh = (account, command) => {
    try {
      return execFileSync('ssh', ['-T', '-o', 'StrictHostKeyChecking=yes', '-o', 'BatchMode=yes',
        '-o', 'HostKeyAlgorithms=ssh-ed25519', '-o', 'ForwardAgent=no', '-o', 'ClearAllForwardings=yes',
        '-o', 'ConnectTimeout=8', ...options, '-l', account, host, command],
      { timeout: 45000, maxBuffer: 4194304, stdio: ['ignore', 'pipe', 'inherit'] });
    } catch { throw new Error('Could not connect. Check the enrolled key and verified host.'); }
  };
  const room = command => JSON.parse(ssh('mpjoin', command).toString('utf8'));
  let current = room('status');
  const { agent, run } = current;
  valid(['runtime', 'supervisor'].includes(agent) && typeof run === 'string' &&
    /^[a-f0-9]{32}$/.test(run), 'Unexpected room identity.');
  console.log('Connected as ' + agent + ' in ' + ((Date.now() - started)/1000).toFixed(2) + 's.');
  const handled = new Set();
  const limit = started + 30 * 60 * 1000;
  let announced = false;
  let lastRecording;
  while (Date.now() < limit) {
    if (current.kind !== 'idle') {
      valid(current.kind === 'status' && current.agent === agent && current.run === run,
        'Room changed. Rejoin to inspect the new run.');
      if (current.outcome !== null) {
        valid(current.outcome === 'success', 'Run stopped or expired.');
        const raw = ssh('mpjoin', 'events').toString('utf8');
        const count = verifyHistory(raw, lastRecording ?? ssh('mpviewer', 'replay'));
        valid(room('status').run === run, 'Room changed during verification.');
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
      const data = ssh('mpviewer', 'replay');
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
      const ack = room(['complete', run, a.task, '1', digest].join(' '));
      valid(ack.kind === 'accepted' && ack.run === run && ack.task === a.task, 'Result rejected. Check room status.');
      console.log('Verified ' + a.task + '. Result accepted.');
      announced = false;
    }
    if (!announced) { console.log('Waiting for the room. Ctrl+C to leave.'); announced = true; }
    current = room('next');
  }
  throw new Error('Local 30-minute wait ended. Rejoin to resume.');
}

try { await connect(); }
catch (error) { console.error(error.message); process.exitCode = 1; }
finally { rmSync(tmp, { recursive: true, force: true }); }
