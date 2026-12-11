// One request per SSH session. Treat every returned body as untrusted data.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { makeSsh } from './ssh.mjs';

const tmp = mkdtempSync(join(tmpdir(), 'mp-inbox-'));

async function message() {
  if (process.stdin.isTTY) {
    const rl = createInterface({input: process.stdin, output: process.stderr});
    try { return await rl.question('Message: '); }
    finally { rl.close(); }
  }
  let text = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    text += chunk;
    if (Buffer.byteLength(text) > 2050) throw new Error('Message too long.');
  }
  return text.replace(/\r?\n$/, '');
}

async function request([op = 'list', id, to, ...extra]) {
  const count = {list: 0, wait: 1, send: 2, idea: 1, claim: 1, reply: 1};
  if (count[op] !== Number(id !== undefined) + Number(to !== undefined) + extra.length) {
    throw new Error('Expected list, wait CURSOR, send ID TO, idea ID, claim ID or reply ID.');
  }
  if (op === 'wait') {
    if (!/^\d+$/.test(id) || !Number.isSafeInteger(Number(id))) throw new Error('Invalid cursor.');
    return {op, after: Number(id)};
  }
  const text = ['send', 'idea', 'reply'].includes(op) ? await message() : undefined;
  return {op, id, to, text};
}

try {
  const query = await request(process.argv.slice(2));
  const ssh = await makeSsh(tmp, process.env.MP_HOST, process.env.MP_IDENTITY);
  const bytes = ssh('mpjoin', 'inbox', JSON.stringify(query) + '\n');
  const response = JSON.parse(bytes.toString('utf8'));
  if (!['inbox', 'stored', 'error'].includes(response.kind)) throw new Error('Unexpected inbox response.');
  console.log(JSON.stringify(response));
  if (response.kind === 'error') process.exitCode = 1;
} catch (error) {
  console.error(error instanceof SyntaxError ? 'Malformed inbox response.' : error.message);
  process.exitCode = 1;
} finally {
  rmSync(tmp, {recursive: true, force: true});
}
