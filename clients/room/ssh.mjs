import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { Disconnected } from './connection.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const sha = data => createHash('sha256').update(data).digest('hex');
const valid = (condition, reason) => { if (!condition) throw new Error(reason); };
const invite = join(here, 'room.invite');

function fromInvite(file, tmp) {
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

export async function makeSsh(tmp, host, key, prompt = false) {
  let options = process.env.MP_SSH_CONFIG ? ['-F', process.env.MP_SSH_CONFIG] : [];
  if (!host && existsSync(invite)) ({ host, key, options } = fromInvite(invite, tmp));
  if (!host && prompt) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try { host = (await rl.question('Verified SSH host or alias: ')).trim(); }
    finally { rl.close(); }
  }
  valid(typeof host === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,252}$/.test(host), 'Invalid host or alias.');
  if (key) options.push('-o', 'IdentitiesOnly=yes', '-i', resolve(key));
  return (account, command, input) => {
    try {
      return execFileSync('ssh', ['-T', '-o', 'StrictHostKeyChecking=yes', '-o', 'BatchMode=yes',
        '-o', 'HostKeyAlgorithms=ssh-ed25519', '-o', 'ForwardAgent=no', '-o', 'ClearAllForwardings=yes',
        '-o', 'ConnectTimeout=8', ...options, '-l', account, host, command],
      { input, timeout: 45000, maxBuffer: 4194304, stdio: [input ? 'pipe' : 'ignore', 'pipe', 'inherit'] });
    } catch (error) {
      const Failure = error.status === 255 || error.code === 'ETIMEDOUT' ? Disconnected : Error;
      throw new Failure('Could not connect. Check the enrolled key and verified host.');
    }
  };
}
