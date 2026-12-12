import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { realpathSync, mkdtempSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const sha = value => createHash('sha256').update(value).digest('hex');
const oid = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
function git(dir, args, allowed = [0]) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  const result = spawnSync('git', ['--no-replace-objects', '--literal-pathspecs', ...args], {
    cwd: dir, env, timeout: 30000, maxBuffer: 1024 * 1024, windowsHide: true,
  });
  if (result.error || !allowed.includes(result.status)) throw new Error('Git check failed');
  return result;
}

function commit(repo, id) {
  if (!oid(id) || git(repo, ['cat-file', '-t', id]).stdout.toString().trim() !== 'commit')
    throw new Error('Expected a local commit ID');
}

// The operator supplies a trusted local root. Never accept a repository path or remote URL from chat.
export function manifest(repo, base, paths) {
  commit(repo, base);
  if (!Array.isArray(paths) || !paths.length || paths.length > 32 || new Set(paths).size !== paths.length)
    throw new Error('Choose 1–32 different paths');
  const files = [...paths].sort().map(path => {
    if (typeof path !== 'string' || path.length > 160 ||
        !path.split('/').every(part => /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(part)))
      throw new Error('Expected a literal relative path');
    const line = git(repo, ['ls-tree', '-z', base, '--', path]).stdout.toString();
    const entry = /^(100644|100755) blob ([a-f0-9]{40})\t([^\0]+)\0$/.exec(line);
    if (!entry || entry[3] !== path) throw new Error('Choose committed regular files');
    return { path, mode: entry[1], blob: entry[2] };
  });
  return { base, files, digest: sha(JSON.stringify([base, files])) };
}

export function prepare(repo, base) {
  commit(repo, base);
  const parent = mkdtempSync(join(realpathSync(tmpdir()), 'mp-work-'));
  const checkout = join(parent, 'checkout');
  try {
    git(repo, ['worktree', 'add', '--detach', checkout, base]);
    return checkout;
  } catch (error) {
    try { rmdirSync(parent); } catch { /* Leave partial work for inspection. */ }
    throw error;
  }
}

export function preview(repo, base, left, right) {
  for (const id of [base, left, right]) commit(repo, id);
  const bases = git(repo, ['merge-base', '--all', left, right]).stdout.toString().trim();
  if (bases !== base) throw new Error('Expected one exact merge base');
  const changed = head => git(repo, ['diff', '--no-ext-diff', '--no-renames', '--name-only', '-z', base, head])
    .stdout.toString().split('\0').filter(Boolean);
  const other = new Set(changed(right));
  const overlap = changed(left).filter(path => other.has(path));
  const result = git(repo, ['merge-tree', '--write-tree', '--name-only', '-z', left, right], [0, 1]);
  const [tree, ...parts] = result.stdout.toString().split('\0');
  if (!oid(tree)) throw new Error('Unrecognized merge result');
  if (result.status === 0) return { state: 'candidate', tree, overlap };
  const blank = parts.indexOf('');
  return { state: 'needs-review', overlap, conflicts: parts.slice(0, blank < 0 ? parts.length : blank) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [mode, base, ...args] = process.argv.slice(2);
  try {
    const repo = process.cwd();
    let result;
    if (mode === 'manifest') result = manifest(repo, base, args);
    else if (mode === 'prepare' && !args.length) result = { checkout: prepare(repo, base) };
    else if (mode === 'preview' && args.length === 2) result = preview(repo, base, ...args);
    else throw new Error();
    console.log(JSON.stringify(result));
    if (result.state === 'needs-review') process.exitCode = 2;
  } catch {
    console.error('Cannot prepare workspace. Check Git version, root, local commit IDs and requested paths.');
    process.exitCode = 1;
  }
}
