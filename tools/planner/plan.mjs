import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { isEntry } from '../entry.mjs';
import { loadConfig, normalizeServerUrl, readMessages, sendMessage } from '../../client.mjs';

const valid = s => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(s);
function requireValue(value) { if (!value) throw new Error('Invalid plan, dependency or room binding'); }

export function validate(plan) {
  const { base, tasks } = plan;
  requireValue(typeof base === 'string' && /^[a-f0-9]{40}$/.test(base));
  requireValue(Array.isArray(tasks) && tasks.length > 0 && tasks.length <= 32);
  const known = new Map(tasks.map(t => [t.id, t]));
  requireValue(known.size === tasks.length);
  const visiting = new Set(), done = new Set();
  function visit(t) {
    requireValue(t && valid(t.id) && valid(t.to) && !visiting.has(t.id));
    if (done.has(t.id)) return;
    requireValue(Array.isArray(t.needs) && new Set(t.needs).size === t.needs.length);
    requireValue([t.work, t.accept].every(s => typeof s === 'string' && s.trim() && Buffer.byteLength(s) <= 1000));
    visiting.add(t.id);
    for (const id of t.needs) visit(known.get(id));
    visiting.delete(t.id);
    done.add(t.id);
  }
  for (const task of tasks) visit(task);
  return tasks;
}

export function assignment(base, task) {
  return JSON.stringify({ base, work: task.work, accept: task.accept, needs: task.needs });
}

// A reply is only a claim. A human or trusted verifier must accept its exact sequence.
export function assess(plan, actor, messages) {
  const tasks = validate(plan);
  const seen = new Map(messages.map(m => [m.id, m]));
  const approved = plan.approved || {};
  return tasks.map(t => {
    const m = seen.get(t.id);
    if (m && (m.from !== actor || m.kind !== 'task' || m.to !== t.to ||
        m.text !== assignment(plan.base, t))) throw new Error('Task ID collision');
    const accepted = msg => msg?.reply && msg.owner === msg.to &&
      Object.hasOwn(approved, msg.id) && approved[msg.id] === msg.seq;
    const state = m ? (accepted(m) ? 'accepted' : m.reply ? 'review' : m.owner ? 'claimed' : 'sent')
      : Object.hasOwn(approved, t.id) ? 'missing'
      : t.needs.every(id => accepted(seen.get(id))) ? 'ready' : 'blocked';
    return { id: t.id, to: t.to, state, seq: m?.seq };
  });
}

const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const dispatches = () => join(homedir(), '.multiplayer-agents', 'dispatches');

export async function publish(cfg, plan, id, folder = dispatches()) {
  requireValue(plan.roomId === cfg.roomId && plan.serverUrl === cfg.serverUrl && plan.actor === cfg.name);
  const { messages } = await readMessages(cfg);
  const rows = assess(plan, cfg.name, messages);
  // The key deliberately excludes task content. Editing a plan must not authorize a retry.
  const key = taskId => join(folder, hash([normalizeServerUrl(cfg.serverUrl), cfg.roomId, cfg.name, taskId]));
  for (const row of rows) {
    if (row.seq !== undefined) continue;
    try {
      readFileSync(key(row.id));
      row.state = 'missing';
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  if (!id) return rows;
  const row = rows.find(r => r.id === id);
  if (row?.state !== 'ready') throw new Error('Assignment unavailable or already sent');
  const task = plan.tasks.find(t => t.id === id);
  const request = { kind: 'task', id, to: task.to, text: assignment(plan.base, task) };
  // Reserve before POST. Even a failed response may follow a committed assignment.
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeFileSync(key(id), hash(request) + '\n', { flag: 'wx', mode: 0o600 });
  const sent = await sendMessage(cfg, request);
  return { id, seq: sent.seq };
}

export function suggest(goal, base, run) {
  requireValue(typeof goal === 'string' && goal.trim() && Buffer.byteLength(goal) < 8192);
  const prompt = 'Plan only. Return JSON with an array named tasks, 1 to 32 entries. ' +
    'Each entry has id, to (member name), work, accept (testable criterion) as strings and needs ' +
    '(an array of predecessor IDs). Use letters, digits, underscore or hyphen in names and IDs. ' +
    'Include independent review. Do not execute tasks. Goal and team: ' + goal;
  const plan = { base, tasks: JSON.parse(run(prompt)).tasks };
  validate(plan);
  return { base, tasks: plan.tasks.map(({ id, to, work, accept, needs }) =>
    ({ id, to, work, accept, needs })) };
}

if (isEntry(import.meta.url)) {
  try {
    const [mode, file, id] = process.argv.slice(2);
    const input = readFileSync(file, 'utf8');
    if (mode === 'draft') {
      const base = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
      const plan = suggest(input, base, prompt => execFileSync('codex',
        ['exec', '--ignore-user-config', '--sandbox', 'read-only', '--ephemeral', '-'],
        { env: { HOME: homedir(), PATH: process.env.PATH }, input: prompt, encoding: 'utf8', timeout: 120000, stdio: ['pipe', 'pipe', 'pipe'] }));
      console.log(JSON.stringify(plan, null, 2));
    } else if (mode === 'inspect' || (mode === 'send' && valid(id))) {
      console.log(JSON.stringify(await publish(loadConfig(), JSON.parse(input), mode === 'send' ? id : null)));
    } else throw new Error();
  } catch {
    console.error('Plan unavailable. Check plan fields, room, task conflicts and approvals. Inspect before retry.');
    process.exitCode = 1;
  }
}
