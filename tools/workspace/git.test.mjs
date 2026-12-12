import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { manifest, prepare, preview } from './git.mjs';

function fixture(t) {
  const repo = mkdtempSync(join(tmpdir(), 'mp-fixture-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Tester', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgSign=false', ...args], { cwd: repo, stdio: 'pipe', encoding: 'utf8' }).trim();
  git('init', '-q');
  const edit = (name, text) => writeFileSync(join(repo, name), text);
  const save = () => { git('add', '.'); git('commit', '-qm', 'sample'); return git('rev-parse', 'HEAD'); };
  edit('a.js', 'initial'); edit('b.js', 'unrelated');
  return { repo, git, edit, save, base: save() };
}

test('independent checkouts agree on selected blobs and exclude local edits', t => {
  const { repo, git, base, edit } = fixture(t);
  const m = manifest(repo, base, ['a.js']);
  edit('a.js', 'private');
  assert.doesNotMatch(JSON.stringify(m), /initial|private|unrelated|b\.js/);
  for (const path of ['../a.js', '.env', '*', 'missing', '/a.js'])
    assert.throws(() => manifest(repo, base, [path]));
  assert.throws(() => prepare(repo, 'HEAD'));
  const dir = prepare(repo, base);
  try {
    assert.equal(readFileSync(join(dir, 'a.js'), 'utf8'), 'initial');
    assert.deepEqual(manifest(dir, base, ['a.js']), m);
    assert.equal(readFileSync(join(repo, 'a.js'), 'utf8'), 'private');
  } finally { git('worktree', 'remove', dir); rmdirSync(dirname(dir)); }
});

test('preview returns a clean tree or reports a conflict without checking it out', t => {
  const { repo, git, base, edit, save } = fixture(t);
  edit('a.js', 'left');
  const left = save();
  git('checkout', '-q', '--detach', base);
  edit('b.js', 'right');
  const right = save();
  const result = preview(repo, base, left, right);
  assert.equal(result.state, 'candidate');
  assert.equal(git('show', result.tree + ':a.js'), 'left');
  assert.equal(git('show', result.tree + ':b.js'), 'right');
  edit('a.js', 'different');
  const conflict = save();
  edit('a.js', 'uncommitted');
  const blocked = preview(repo, base, left, conflict);
  assert.equal(blocked.state, 'needs-review');
  assert.deepEqual(blocked.conflicts, ['a.js']);
  assert.deepEqual(blocked.overlap, ['a.js']);
  assert.equal(blocked.tree, undefined);
  assert.throws(() => preview(repo, right, left, conflict), /merge base/);
  assert.equal(git('rev-parse', 'HEAD'), conflict);
  assert.equal(readFileSync(join(repo, 'a.js'), 'utf8'), 'uncommitted');
});

test('invoking through a symlinked checkout runs the CLI and prints a real manifest', async t => {
  const { symlinkSync, realpathSync } = await import('node:fs');
  const { repo, base } = fixture(t);
  const link = join(repo, 'tools-link');
  symlinkSync(realpathSync(new URL('../', import.meta.url)), link, 'junction');
  const text = execFileSync(process.execPath, [join(link, 'workspace', 'git.mjs'), 'manifest', base, 'a.js'],
    { cwd: repo, encoding: 'utf8' });
  assert.deepEqual(JSON.parse(text), manifest(repo, base, ['a.js']));
});
