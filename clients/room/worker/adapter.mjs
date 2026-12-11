import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyHistory } from '../proof.mjs';
import { codexSession } from './codex.mjs';

export const project = realpathSync(fileURLToPath(new URL('../../../', import.meta.url)));
export const digest = data => createHash('sha256').update(data).digest('hex');

function source(file) {
  const path = resolve(project, file);
  const local = relative(project, path);
  const stat = statSync(path);
  if (isAbsolute(file) || isAbsolute(local) || local.split(/[\\/]/).some(s => s.startsWith('.')) ||
      !/\.m?js$/.test(local) || path !== realpathSync(path) || !stat.isFile() || stat.size > 8192) {
    throw new Error('Choose a small regular JavaScript file within this project.');
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path));
}

// A grant names exactly one immutable input. No paths or tool options come
// from the request. Keep the venv interpreter path (it can be a symlink).
export function bindCode({ file, cases, python, model, codex }) {
  if (!file && !cases && !python && !model && codex === undefined) return null;
  if (!file || !cases || !python || !model || !statSync(python).isFile() || !statSync(model).isDirectory()) {
    throw new Error('Specify a source file, local cases, MLX interpreter and installed model together.');
  }
  if (codex !== undefined) {
    if (!isAbsolute(codex) || !statSync(codex).isFile()) throw new Error('Select an absolute Codex CLI path.');
    codex = realpathSync(codex);
    accessSync(codex, constants.X_OK);
  }
  // Fail before claiming work if the optional local verifier is missing.
  import.meta.resolve('quickjs-emscripten-core');
  import.meta.resolve('@jitl/quickjs-wasmfile-release-sync');
  const stat = statSync(cases);
  if (!stat.isFile() || stat.size > 8192) throw new Error('Invalid examples.');
  const examples = JSON.parse(readFileSync(cases, 'utf8'));
  const scalar = value => ['boolean', 'string'].includes(typeof value) || Number.isFinite(value);
  if (!Array.isArray(examples) || !examples.length || examples.length > 32 ||
      !examples.every(({ fn, args, expect }) => typeof fn === 'string' && /^[a-zA-Z_$][\w$]*$/.test(fn) &&
        Array.isArray(args) && args.length <= 8 && args.every(scalar) && scalar(expect))) {
    throw new Error('Invalid cases.');
  }
  return { file, base: digest(source(file)), python: resolve(python), model: realpathSync(model), cases: examples, codex };
}

function approvedCode(code) {
  const input = source(code.file);
  if (digest(input) !== code.base) throw new Error('Input changed.');
  return input;
}

function run(binary, args, input, cwd, signal, timeout = 90000, env = {}) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = execFile(binary, args, {
      cwd, signal, killSignal: 'SIGKILL', timeout, maxBuffer: 32768,
      env: { HOME: cwd, TMPDIR: cwd, HF_HUB_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1',
        TOKENIZERS_PARALLELISM: 'false', ...env },
    }, (error, output) => error ? reject(new Error('Local check failed.')) : resolve(output));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

export async function verify(proposal, cases, dir, signal) {
  await run(process.execPath, ['--check', '--input-type=module'], proposal, dir, signal, 5000);
  const harness = fileURLToPath(new URL('check.mjs', import.meta.url));
  const result = await run(process.execPath, [harness], JSON.stringify({ proposal, cases }), dir, signal, 5000);
  if (result !== 'checked') throw new Error('No check result.');
}

export async function perform(task, code, signal) {
  if (task === 'mp:check' || task.startsWith('mp:check ')) {
    const trace = readFileSync(join(project, 'docs/fixtures/room.jsonl'));
    const original = readFileSync(join(project, 'docs/fixtures/room-source.jsonl'));
    verifyHistory(trace.toString('utf8'), original);
    return { reply: 'Verified 8 room events. History SHA-256 ' + digest(trace) };
  }

  const input = approvedCode(code);
  const dir = mkdtempSync(join(tmpdir(), 'mp-proposal-'));
  try {
    const adapter = fileURLToPath(new URL('propose.py', import.meta.url));
    const job = {
      instructions: 'Edit a small JavaScript module. Return only the full updated module, ' +
        'without Markdown or explanations. Preserve unrelated code.',
      source: input, edit: task.slice('mp:propose '.length),
    };
    async function generate(request, budget) {
      const output = await run(code.python, ['-I', '-B', adapter, code.model],
        JSON.stringify(request), dir, budget);
      return JSON.parse(output);
    }
    const proposal = code.codex
      ? await codexSession(dir, job, signal, generate, (args, prompt, env, budget) =>
        run(code.codex, args, prompt, dir, budget, 90000, env))
      : await generate(job, signal);
    if (typeof proposal !== 'string' || !proposal.trim() || proposal.trim() === input.trim() ||
        Buffer.byteLength(proposal) > 16384) throw new Error('No usable edit.');
    await verify(proposal, code.cases, dir, signal);
    approvedCode(code);
    return { proposal, reply: 'Local proposal passed syntax and ' + code.cases.length +
      ' local cases. Review required. SHA-256 ' + digest(proposal) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
