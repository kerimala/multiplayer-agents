import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { claimTask, readMessages, renewTask, replyTask, setStatus } from '../../client.mjs';

const hash = text => createHash('sha256').update(text).digest('hex');
const valid = name => typeof name === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(name);

// Only a locally reviewed allowlist can supply the prompt. Peer text is a selector.
export async function listen({ cfg, grant, folder, execute, signal, current = () => true }) {
  const { peer, jobs, minutes } = grant;
  if (!valid(peer) || !valid(cfg.name) || peer === cfg.name || grant.roomId !== cfg.roomId ||
      grant.serverUrl !== cfg.serverUrl || grant.name !== cfg.name ||
      !Number.isInteger(minutes) || minutes < 1 || minutes > 60 ||
      !Array.isArray(jobs) || !jobs.length || jobs.length > 10 ||
      new Set(jobs.map(j => j.id)).size !== jobs.length ||
      jobs.some(j => !valid(j.id) || ![j.text, j.prompt].every(s =>
        typeof s === 'string' && s.trim() && Buffer.byteLength(s) <= 4096)))
    throw new Error('Invalid local grant');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const until = Date.now() + minutes * 60000;
  const key = job => join(folder, hash(JSON.stringify([cfg.serverUrl, cfg.roomId, cfg.name, job.id])));
  const pending = jobs.filter(j => !existsSync(key(j)));
  const active = () => !signal.aborted && Date.now() < until && current();
  let after = 0, handled = 0, statusAt = 0;
  while (pending.length && active()) {
    if (Date.now() >= statusAt) {
      await setStatus(cfg, 'Listening for approved reviews');
      statusAt = Date.now() + 45000;
    }
    const page = await readMessages(cfg, { after, wait: after ? 3 : 0 });
    if (!active()) break;
    const match = page.messages.find(m => m.kind === 'task' && m.from === peer && m.to === cfg.name &&
      !m.reply && (!m.owner || m.expiresAt <= Date.now()) &&
      pending.some(j => j.id === m.id && j.text === m.text));
    if (!match) {
      // Expiry does not change the message sequence. Rescan after an idle wait.
      after = page.messages.length ? page.cursor : 0;
      if (!after) await sleep(500);
      continue;
    }
    const job = pending.find(j => j.id === match.id);
    let task;
    try { task = await claimTask(cfg, job.id, { leaseSeconds: 90, seq: match.seq }); }
    catch (error) {
      if (error.status !== 409) throw error;
      await sleep(500);
      after = 0;
      continue;
    }
    if (!Number.isSafeInteger(task.attempt) || task.owner !== cfg.name || task.text !== job.text ||
        task.to !== cfg.name || task.from !== peer || task.id !== job.id || !(task.expiresAt > Date.now()))
      throw new Error('Expected a matching leased claim');
    if (!active()) break;
    // A restart after this point requires local reconciliation. Never generate twice.
    const path = key(job);
    writeFileSync(path, JSON.stringify({ attempt: task.attempt }), { flag: 'wx', mode: 0o600 });
    const cancel = new AbortController();
    const stop = () => cancel.abort();
    signal.addEventListener('abort', stop, { once: true });
    const timer = setTimeout(stop, Math.min(120000, until - Date.now()));
    const heartbeat = async () => {
      while (!cancel.signal.aborted) {
        await sleep(5000, undefined, { signal: cancel.signal });
        if (!active()) return stop();
        await renewTask(cfg, job.id, task.attempt, 90);
        if (!cancel.signal.aborted) await setStatus(cfg, 'Reviewing ' + job.id);
      }
    };
    let renewalFailed = false;
    const pulse = heartbeat().catch(error => {
      if (!cancel.signal.aborted || error.name !== 'AbortError') renewalFailed = true;
      stop();
    });
    let result;
    try {
      result = await execute(job.prompt, cancel.signal);
      cancel.signal.throwIfAborted();
      if (!active() || typeof result !== 'string' || !result.trim() || Buffer.byteLength(result) > 65536)
        throw new Error('Stopped or invalid review');
      writeFileSync(path + '.txt', result, { flag: 'wx', mode: 0o600 });
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      stop();
      await pulse;
    }
    if (!active()) break;
    if (renewalFailed) throw new Error('Review delivery paused after failed renewal');
    const text = 'Local review available. Human decision pending. SHA256 ' + hash(result);
    await replyTask(cfg, job.id, text, task.attempt);
    handled++;
    pending.splice(pending.indexOf(job), 1);
    after = 0;
  }
  if (active() && handled) await setStatus(cfg, 'Review session finished');
  return handled;
}
