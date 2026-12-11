// Verify the local invitation without querying a broker or opening a grant.
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { enrollment } from './ssh.mjs';

function check(expected) {
  if (Number(process.versions.node.split('.')[0]) < 24)
    throw new Error('Use Node 24 or newer.');
  if (!/^SHA256:[a-zA-Z0-9+/]{43}$/.test(expected || ''))
    throw new Error('Supply the Ed25519 fingerprint confirmed independently with your operator.');
  const device = enrollment();
  const { server } = JSON.parse(readFileSync(new URL('room.invite', import.meta.url), 'utf8'));
  const actual = createHash('sha256').update(Buffer.from(server, 'base64')).digest('base64').slice(0, -1);
  if ('SHA256:' + actual !== expected) throw new Error('Host fingerprint mismatch. Stop and ask your operator.');
  const tmp = mkdtempSync(join(tmpdir(), 'mp-preflight-'));
  try {
    // Constructing the transport checks host and public key selection. Only
    // invoking the returned function would start an SSH request.
    device.connect(tmp);
    if (!device.current()) throw new Error('Invitation changed. Verify again.');
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

try {
  check(process.argv[2]);
  console.log('Host fingerprint and local public identity match. SSH access is still untested.');
  console.log('To allow one history check for five minutes, replace PEER with the approved sender:');
  console.log('node clients/room/worker.mjs start PEER --jobs 1 --minutes 5');
  console.log('No model, ideas or approvals enabled. To cancel: node clients/room/worker.mjs revoke');
} catch (error) {
  const advice = ['Use Node ', 'Supply the Ed25519 ', 'Host fingerprint mismatch.', 'Invitation changed.'];
  console.error(advice.some(prefix => error.message.startsWith(prefix)) ? error.message :
    'Check clients/room/room.invite and the enrolled public key under ~/.ssh. See ops/room/worker.md.');
  process.exitCode = 1;
}
