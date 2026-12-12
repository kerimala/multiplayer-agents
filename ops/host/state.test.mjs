import { binary } from '../../rust-fixture.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('offline snapshots detect damage and refuse to overwrite live data', t => {
  const dir = mkdtempSync(join(tmpdir(), 'mp-store-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const target = join(dir, 'restored');
  const run = (action, input, folder = dir) => spawnSync(binary,
    [action], { input, encoding: 'utf8',
    env: { ...process.env, DATA_DIR: folder } });
  const file = 'a'.repeat(32) + '.json';
  const data = JSON.stringify({ seq: 2, owner: 'amy', members: [{ name: 'amy', key: 'synthetic' }],
    invites: [], messages: [{ seq: 2, id: 'm', from: 'amy', kind: 'message', text: 'synthetic room content', to: null, owner: null, reply: null }] });
  writeFileSync(join(dir, file), data);
  const { status, stdout } = run('backup');
  assert.equal(status, 0);
  assert.equal(run('verify', stdout).status, 0);
  for (const bad of [stdout.replace('content', 'changed'), stdout.slice(0, -20),
    stdout.replace(file, '../stray.json'), stdout + stdout]) {
    const result = run('verify', bad);
    assert.notEqual(result.status, 0);
    assert.doesNotMatch(result.stderr, /synthetic/);
  }
  assert.notEqual(run('restore', stdout).status, 0);
  mkdirSync(target);
  assert.equal(run('restore', stdout, target).status, 0);
  assert.deepEqual(JSON.parse(readFileSync(join(target, file), 'utf8')), JSON.parse(data));
  assert.notEqual(run('restore', stdout, target).status, 0);
});
