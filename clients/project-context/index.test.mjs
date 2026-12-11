import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { snapshot, receive } from './index.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'mp-fixture-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  git('init', '-q');
  writeFileSync(join(dir, 'a.md'), 'approved ü');
  writeFileSync(join(dir, 'other.md'), 'unselected');
  git('add', 'a.md', 'other.md');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgSign=false', 'commit', '-qm', 'sample');
  writeFileSync(join(dir, 'a.md'), 'uncommitted');
  return dir;
}
const selection = { task: 'review', recipient: 'b', files: ['a.md'] };

test('only approved committed text is included', t => {
  const repo = fixture(t);
  const { body, digest } = snapshot(repo, selection);
  assert.doesNotMatch(body, /unselected|uncommitted/);
  const packet = receive(body, { ...selection, digest });
  assert.equal(packet.entries[0].text, 'approved ü');
  assert.equal(snapshot(repo, selection).digest, digest);
  assert.throws(() => receive(body + ' ', { ...selection, digest }), /Unapproved/);
  assert.throws(() => receive(body, { ...selection, digest, recipient: 'c' }), /Wrong/);
});
test('reject broad selections, dotfiles and missing entries', t => {
  const repo = fixture(t);
  for (const files of [['../a.md'], ['*.md'], ['.env'], ['a.md', 'a.md'], ['absent.md'], []])
    assert.throws(() => snapshot(repo, { ...selection, files }));
});
