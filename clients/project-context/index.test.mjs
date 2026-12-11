import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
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
  const nested = join(repo, 'nested');
  mkdirSync(nested);
  assert.throws(() => snapshot(nested, selection), /project root/);
  for (const files of [['../a.md'], ['*.md'], ['.env'], ['a.md', 'a.md'], ['absent.md'], []])
    assert.throws(() => snapshot(repo, { ...selection, files }));
});

import { readFileSync } from 'node:fs';
import { sender, receiver } from './delivery.mjs';

function device(dir, label) {
  const key = join(dir, label + '.key');
  const cert = join(dir, label + '.pem');
  const config = join(dir, 'test.cnf');
  writeFileSync(config, '[req]\ndistinguished_name=dn\nprompt=no\n[dn]\nCN=' + label + '\n');
  execFileSync('openssl', ['req', '-new', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-days', '1', '-config', config, '-keyout', key, '-out', cert], { stdio: 'pipe' });
  return { key: readFileSync(key), cert: readFileSync(cert) };
}

test('mTLS binds both devices, masks content, retries once and closes on revocation', async t => {
  const repo = fixture(t);
  writeFileSync(join(repo, 'a.md'), 'public example\nprivate line');
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgSign=false', 'commit', '-qam', 'two lines'], { cwd: repo });
  const scope = { ...selection, project: 'demo', redact: { 'a.md': [2] } };
  const reviewed = snapshot(repo, scope);
  assert.doesNotMatch(reviewed.body, /private line|approved ü|unselected|uncommitted/);
  assert.throws(() => snapshot(repo, { ...scope, redact: { 'a.md': [3] } }), /redaction/);
  const approval = { ...scope, operation: 'read', digest: reviewed.digest };
  const a = device(repo, 'sender'), b = device(repo, 'recipient'), c = device(repo, 'other');
  const inbox = await receiver({ ...b, peer: a.cert }, approval);
  t.after(() => inbox.revoke());
  const config = { repo, selection: scope, approval, port: inbox.port };
  const outbound = { ...a, peer: b.cert };
  await assert.rejects(sender({ ...c, peer: b.cert }, config).send());
  await assert.rejects(sender({ ...a, peer: c.cert }, config).send());
  await assert.rejects(sender(outbound, { ...config, selection: { ...scope, project: 'other' } }).send());
  await assert.rejects(sender(outbound, { ...config, selection: { ...scope, redact: {} } }).send());
  assert.equal(inbox.read(), undefined);
  assert.throws(() => sender(outbound, { ...config, approval: { ...approval, operation: 'write' } }));
  const delivery = sender(outbound, config);
  assert.equal(await delivery.send(), 'accepted');
  assert.equal(await delivery.send(), 'already accepted');
  const packet = inbox.read();
  assert.deepEqual(packet.entries.map(e => e.text), ['public example\n[redacted]']);
  delivery.revoke();
  await assert.rejects(delivery.send(), /abort/i);
  inbox.revoke();
  assert.equal(inbox.read(), undefined);
  await assert.rejects(sender(outbound, config).send());
});
