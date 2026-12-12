import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { isEntry } from '../entry.mjs';
import assert from 'node:assert/strict';

const expected = ['LICENSE', 'README.md', 'cli.mjs', 'client.mjs', 'mcp.mjs', 'package.json',
  'protocol.md', 'tools/board/README.md', 'tools/board/watch.mjs', 'tools/board/render.mjs', 'tools/board/style.css'].sort();

const hostFiles = [
  '.dockerignore', 'Cargo.lock', 'Cargo.toml', 'Dockerfile', 'LICENSE', 'SECURITY.md',
  'compose.yaml', 'invitation.html', 'protocol.md', 'ops/host/Caddyfile', 'ops/host/README.md',
  'ops/host/edge.yaml', 'ops/host/host', 'ops/host/loopback.yaml', 'ops/host/trial.md',
  'src/main.rs', 'src/room.rs', 'src/server.rs', 'src/storage.rs',
].sort();

export function verify(files, metadata, revision) {
  assert.deepEqual([...files].sort(), expected, 'Unexpected archive contents');
  assert.match(revision, /^[a-f0-9]{40}$/);
  assert.equal(metadata.name, 'multiplayer-agents');
  assert.match(metadata.version, /^\d+\.\d+\.\d+(?:-rc\.[1-9]\d*)?$/);
  for (const key of ['dependencies', 'optionalDependencies', 'peerDependencies'])
    assert.equal(Object.keys(metadata[key] || {}).length, 0);
  assert.deepEqual(metadata.bin, { mp: './cli.mjs', 'multiplayer-agents': './cli.mjs' });
  return metadata.name + '-' + metadata.version + '.tgz';
}

function build() {
  const run = (bin, args, options = {}) => execFileSync(bin, args,
    { encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'], ...options }).trim();
  const sha = run('git', ['rev-parse', 'HEAD']);
  if (process.env.GITHUB_SHA) assert.equal(sha, process.env.GITHUB_SHA);
  assert.equal(run('git', ['status', '--porcelain', '--untracked-files=no']), '', 'Tracked changes present');
  const temp = mkdtempSync(join(tmpdir(), 'mp-candidate-'));
  try {
    const [result] = JSON.parse(run('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', temp]));
    const metadata = JSON.parse(readFileSync('package.json', 'utf8'));
    const name = verify(result.files.map(file => file.path), metadata, sha);
    assert.equal(name, result.filename);
    const archive = join(temp, name);
    const listing = run('tar', ['-tzf', archive]).split(/\r?\n/);
    assert.deepEqual(listing.sort(), expected.map(file => 'package/' + file));
    run('tar', ['-xzf', archive, '-C', temp]);
    const cwd = join(temp, 'package');
    for (const file of expected) {
      assert.deepEqual(readFileSync(join(cwd, file)), readFileSync(file), 'Pack changed ' + file);
    }
    const help = run(process.execPath, ['cli.mjs', '--help'], { cwd });
    for (const command of ['serve', 'connect', 'setup', 'doctor', 'board', 'claim', 'reply', 'mcp']) assert.ok(help.includes(command));
    assert.equal(run(process.execPath, ['cli.mjs', '--version'], { cwd }), metadata.version);
    const version = readFileSync('Cargo.toml', 'utf8').match(/^version = "([^"]+)"$/m)?.[1];
    assert.equal(version, metadata.version, 'Client and relay version mismatch');
    const host = 'mp-host-' + version + '.tar.gz';
    const hostArchive = join(temp, host);
    run('git', ['archive', '--format=tar.gz', '--prefix=mp-host/', '--output=' + hostArchive, sha, '--', ...hostFiles]);
    const entries = run('tar', ['-tzf', hostArchive]).split(/\r?\n/).filter(f => !f.endsWith('/'));
    assert.deepEqual(entries.sort(), hostFiles.map(f => 'mp-host/' + f));
    run('tar', ['-xzf', hostArchive, '-C', temp]);
    for (const file of hostFiles) {
      assert.deepEqual(readFileSync(join(temp, 'mp-host', file)), readFileSync(file), 'Host archive changed ' + file);
    }
    const hostData = readFileSync(hostArchive);
    const hostHash = createHash('sha256').update(hostData).digest('hex');
    const data = readFileSync(archive);
    const hash = createHash('sha256').update(data).digest('hex');
    const folder = resolve('dist', sha);
    mkdirSync('dist', { recursive: true });
    mkdirSync(folder);
    writeFileSync(join(folder, name), data);
    writeFileSync(join(folder, name + '.sha256'), hash + '  ' + name + '\n');
    writeFileSync(join(folder, host), hostData);
    writeFileSync(join(folder, host + '.sha256'), hostHash + '  ' + host + '\n');
    const source = { sha, version, name, sha256: hash, host: { name: host, sha256: hostHash } };
    writeFileSync(join(folder, 'source.json'), JSON.stringify(source, null, 2) + '\n');
    console.log('Verified candidate in dist/' + sha);
  } finally { rmSync(temp, { recursive: true, force: true }); }
}

if (isEntry(import.meta.url)) build();
