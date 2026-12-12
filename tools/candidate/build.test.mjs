import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { verify } from './build.mjs';

test('rejects unreviewed archive additions, missing files, bad provenance and new dependencies', () => {
  const meta = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  const sha = 'a'.repeat(40);
  const files = [...meta.files, 'package.json'];
  assert.equal(verify(files, meta, sha), 'multiplayer-agents-' + meta.version + '.tgz');
  for (const version of ['1.0.0-rc.0', '1.0.0-beta', '1.0.0-rc.1/tmp'])
    assert.throws(() => verify(files, { ...meta, version }, sha));
  for (const extra of ['room.invite', 'room.json', 'cli.mjs', 'node_modules/other'])
    assert.throws(() => verify([...files, extra], meta, sha));
  assert.throws(() => verify(files.slice(1), meta, sha));
  assert.throws(() => verify(files, meta, 'main'));
  assert.throws(() => verify(files, { ...meta, dependencies: { other: '1' } }, sha));
});
