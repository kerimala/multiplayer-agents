import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { enrollment } from '../room/ssh.mjs';
import { readReceipt, sendRequest } from './room.mjs';

async function readProposal() {
  if (process.stdin.isTTY) throw new Error('Pipe one proposal line on stdin.');
  let text = '';
  process.stdin.setEncoding('utf8');
  for await (const part of process.stdin) {
    text += part;
    if (Buffer.byteLength(text) > 2048) throw new Error('Proposal too long.');
  }
  return text.replace(/\r?\n$/, '');
}

const [actor, peer, id, operation, ...extra] = process.argv.slice(2);
if (!['check','propose','status'].includes(operation) || extra.length) {
  console.error('Usage: node clients/agent-messages/send.mjs ACTOR PEER ID check|propose|status');
  process.exitCode = 1;
} else {
  const tmp = mkdtempSync(join(tmpdir(), 'mp-request-'));
  const stop = new AbortController();
  const cancel = () => stop.abort();
  try {
    const proposal = operation === 'propose' ? await readProposal() : undefined;
    process.once('SIGINT', cancel);
    process.once('SIGTERM', cancel);
    const device = enrollment();
    const request = operation === 'status' ? readReceipt : sendRequest;
    const result = await request({actor, peer, id, proposal, query:device.connect(tmp),
      current:device.current, signal:stop.signal});
    console.log(JSON.stringify(result));
    if (result.state !== 'matched') process.exitCode = 2;
  } catch {
    console.error('No confirmed receipt. Check enrollment, the request and inbox before retrying with the same ID.');
    process.exitCode = 1;
  } finally {
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
    rmSync(tmp, {recursive:true, force:true});
  }
}
