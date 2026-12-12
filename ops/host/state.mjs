// Runs offline as the image's unprivileged user. No network or archive extraction.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { once } from 'node:events';

const dir = process.env.DATA_DIR;
const action = process.argv[1]; // Called with node --input-type=module -e
const digest = createHash('sha256');
const names = new Set();
const check = ok => { if (!ok) throw new Error(); };

function record(line) {
  const { file, room } = JSON.parse(line);
  check(typeof file === 'string' && /^[a-f0-9]{32}\.json$/.test(file) && !names.has(file));
  check(Number.isSafeInteger(room.seq) && typeof room.owner === 'string' &&
    [room.messages, room.members, room.invites].every(Array.isArray) &&
    room.members.some(m => m.name === room.owner && m.key));
  names.add(file);
  digest.update(line + '\n');
  if (action === 'restore')
    writeFileSync(join(dir, file), JSON.stringify(room), { mode: 0o600, flag: 'wx' });
}

try {
  if (action === 'backup') {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      check(entry.isFile());
      const room = JSON.parse(readFileSync(join(dir, entry.name), 'utf8'));
      const line = JSON.stringify({ file: entry.name, room });
      record(line);
      if (!process.stdout.write(line + '\n')) await once(process.stdout, 'drain');
    }
    console.log(JSON.stringify({ format: 'mp-rooms-1', count: names.size, sha256: digest.digest('hex') }));
  } else {
    check(action === 'verify' || action === 'restore');
    if (action === 'restore') check(readdirSync(dir).length === 0);
    let footer;
    for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
      check(!footer);
      if (JSON.parse(line).format) footer = JSON.parse(line);
      else record(line);
    }
    check(footer?.format === 'mp-rooms-1' && footer.count === names.size && footer.sha256 === digest.digest('hex'));
    console.error('Checked ' + names.size + ' room files.');
  }
} catch {
  console.error('Snapshot operation refused. Inspect storage and use a verified copy with an empty restore target.');
  process.exitCode = 1;
}
