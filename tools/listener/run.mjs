import { execFile } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { configPath, loadConfig } from '../../client.mjs';
import { listen } from './worker.mjs';

const stop = new AbortController();
for (const event of ['SIGINT', 'SIGTERM']) process.once(event, () => stop.abort());

try {
  const [mode, file] = process.argv.slice(2);
  if (!['--check', '--run'].includes(mode)) throw new Error();
  const raw = readFileSync(file, 'utf8');
  const grant = JSON.parse(raw);
  const cwd = realpathSync(grant.project);
  const cfg = loadConfig();
  const current = () => {
    try {
      const now = loadConfig(configPath());
      return now.serverUrl === cfg.serverUrl && now.roomId === cfg.roomId && now.token === cfg.token &&
        readFileSync(file, 'utf8') === raw && realpathSync(grant.project) === cwd;
    } catch { return false; }
  };
  if (mode === '--check') {
    stop.abort();
  }
  const folder = join(homedir(), '.multiplayer-agents', 'local-reviews');
  const count = await listen({ cfg, grant, folder, current, signal: stop.signal,
    execute: (prompt, signal) => new Promise((resolve, reject) => {
      const child = execFile('codex', ['exec', '--ignore-user-config', '--ephemeral', '--sandbox', 'read-only', '-'],
        { cwd, signal, killSignal: 'SIGKILL', timeout: 120000, maxBuffer: 1048576,
          env: { HOME: homedir(), PATH: process.env.PATH } },
        (err, output) => err ? reject(new Error('Review failed')) : resolve(output));
      child.stdin.on('error', () => child.kill());
      child.stdin.end(prompt);
    }),
  });
  console.log(mode === '--check' ? 'Local grant validated. No work requested.' : 'Reviews delivered: ' + count);
} catch {
  console.error('Listener stopped. Check local grant, identity, Codex setup and saved receipts before retrying.');
  process.exitCode = 1;
}
