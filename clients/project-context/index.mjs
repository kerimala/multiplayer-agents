import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const valid = id => typeof id === 'string' && /^[a-zA-Z0-9._-]{1,64}$/.test(id);

// Local operator inputs only. Read one immutable commit, never the worktree.
export function snapshot(repo, { task, recipient, files, project, redact = {} }) {
  if (project !== undefined && !valid(project)) throw new Error('Invalid project');
  if (!valid(task) || !valid(recipient) || !Array.isArray(files) || !files.length ||
      files.length > 16 || new Set(files).size !== files.length) throw new Error('Invalid selection');
  if (!redact || typeof redact !== 'object' || Array.isArray(redact) ||
      Object.keys(redact).some(key => !files.includes(key))) throw new Error('Invalid redaction');
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  const git = (...args) => execFileSync('git', ['--no-replace-objects', '--literal-pathspecs', ...args],
    { cwd: repo, env, maxBuffer: 131072, stdio: ['ignore', 'pipe', 'ignore'] });
  if (git('rev-parse', '--is-inside-work-tree').toString().trim() !== 'true' ||
      git('rev-parse', '--show-prefix').toString().trimEnd() !== '')
    throw new Error('Choose a project root');
  const commit = git('rev-parse', '--verify', 'HEAD^{commit}').toString().trim();
  let total = 0;
  const entries = [...files].sort().map(name => {
    if (typeof name !== 'string' || name.length > 240 ||
        !name.split('/').every(part => /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(part)) ||
        !/\.(md|txt|rs|js|mjs|ts|py)$/.test(name)) throw new Error('Unsupported file label');
    const line = git('ls-tree', '-z', commit, '--', name).toString();
    const match = /^100(?:644|755) blob ([a-f0-9]+)\t([^\0]+)\0$/.exec(line);
    if (!match || match[2] !== name) throw new Error('Expected one committed regular file');
    const bytes = git('cat-file', 'blob', match[1]);
    total += bytes.length;
    if (total > 65536 || bytes.includes(0)) throw new Error('Expected at most 64 KiB of text');
    let text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    if (Object.hasOwn(redact, name)) {
      const lines = text.split('\n');
      const numbers = redact[name];
      if (!Array.isArray(numbers) || !numbers.length || numbers.some(n =>
          !Number.isSafeInteger(n) || n < 1 || n > lines.length)) throw new Error('Invalid redaction');
      for (const n of numbers) lines[n - 1] = '[redacted]';
      text = lines.join('\n');
    }
    return { name, text, sha256: hash(text) };
  });
  const body = JSON.stringify({ v: 1, task, recipient, project, commit, entries });
  return { body, digest: hash(body) };
}

// The local host supplies the exact digest it previously approved.
// This function returns data only. It never writes a peer-supplied name.
export function receive(body, { task, recipient, digest, project }) {
  if (typeof body !== 'string' || body.length > 524288 || hash(body) !== digest)
    throw new Error('Unapproved snapshot');
  const packet = JSON.parse(body);
  if (packet.v !== 1 || packet.project !== project || packet.task !== task || packet.recipient !== recipient ||
      !Array.isArray(packet.entries) || packet.entries.some(e => hash(e.text) !== e.sha256))
    throw new Error('Wrong recipient, task or contents');
  return packet;
}
