import { setTimeout as delay } from 'node:timers/promises';
import { Disconnected } from '../connection.mjs';
import { isId, isMessage } from './validate.mjs';
import { digest, perform } from './adapter.mjs';

const fingerprint = item => digest(JSON.stringify([item.id, item.from, item.to, item.text]));

export function snapshot(data, actor) {
  if (data.kind !== 'inbox' || !isId(data.actor) || data.actor !== actor ||
      !Array.isArray(data.items) || data.items.length > 192) throw new Error('Inbox identity changed.');
  const ids = new Set();
  let cursor = 0;
  for (const item of data.items) {
    if (!isId(item.id) || ids.has(item.id) || !isId(item.from) || !isMessage(item.text) ||
        (item.to !== null && (!isId(item.to) || (item.to !== actor && item.from !== actor))) ||
        (item.owner !== null && (!isId(item.owner) || (item.to && item.owner !== item.to))) ||
        (item.reply !== null && (!item.owner || !isMessage(item.reply))) ||
        !Number.isSafeInteger(item.revision) || item.revision < 1) throw new Error('Invalid item.');
    ids.add(item.id);
    cursor = Math.max(cursor, item.revision);
  }
  if (cursor !== data.cursor) throw new Error('Invalid cursor.');
  return data;
}

function allowed(item, grant) {
  return item.from === grant.peer && (item.to === grant.actor || (grant.ideas && item.to === null)) &&
    (item.text === 'mp:check' || item.text.startsWith('mp:check ') ||
     (grant.code && item.text.startsWith('mp:propose ') && item.text.slice('mp:propose '.length).trim()));
}

// Reconcile earlier reservations first. Never adopt another client's claims,
// including manual claims made with the same device identity.
function next(items, journal, grant) {
  const expected = journal.pending(grant.id);
  if (expected && !items.some(i => i.id === expected)) throw new Error('Pending job disappeared.');
  const available = [];
  let pending;
  for (const item of items) {
    const job = journal.find(item.id);
    if (!job) {
      if (!item.owner && allowed(item, grant)) available.push(item);
      continue;
    }
    if (job.fingerprint !== fingerprint(item)) throw new Error('Task changed.');
    if (job.session !== grant.id || job.phase === 'done') continue;
    if (!allowed(item, grant)) throw new Error('Grant changed.');
    if (job.phase === 'claiming' && item.owner && item.owner !== grant.actor) {
      journal.finish(item.id); // Another worker won the idea.
      continue;
    }
    if (job.phase !== 'claiming' && item.owner !== grant.actor) throw new Error('Lost ownership.');
    if (item.reply !== null) {
      if (job.phase !== 'ready' || item.reply !== job.reply) throw new Error('Conflicting reply.');
      journal.finish(item.id);
      continue;
    }
    pending = { item, job };
  }
  if (pending) return pending;
  // The broker retains insertion order even when ownership revisions change.
  const item = available.find(i => i.to === grant.actor) ?? available[0];
  return item && { item };
}

const interrupted = { reply: 'Execution interrupted. Review locally before requesting another attempt.' };
const failed = { reply: 'Local work failed or timed out. No verified proposal. Operator review required.' };

export async function listen({ journal, grant, query, current, signal, execute = perform, report = () => {} }) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const remaining = grant.expires - Date.now();
  if (remaining <= 0 || signal.aborted) return;
  const timer = setTimeout(cancel, remaining);
  signal.addEventListener('abort', cancel);
  function check() {
    const state = journal.session();
    if (state.grant?.id !== grant.id || state.mode === 'stopped' || !current() ||
        Date.now() >= grant.expires) cancel();
    controller.signal.throwIfAborted();
    return state;
  }
  // Also cancel a blocked SSH wait or an in-flight model on revocation.
  const poll = setInterval(() => {
    try { check(); } catch { cancel(); }
  }, 200);
  let after;
  let retries = 0;
  async function send(request) {
    check();
    const response = await query(request, controller.signal);
    check();
    if (response.kind === 'error') {
      if (request.op === 'claim' && response.reason === 'already_claimed') {
        journal.finish(request.id);
        return;
      }
      if (response.reason === 'already_waiting') throw new Disconnected();
      throw new Error('Inbox rejected the operation.');
    }
    if (response.actor !== grant.actor) throw new Error('Wrong actor.');
    if (request.op === 'claim' || request.op === 'reply') {
      const item = response.item;
      if (response.kind !== 'stored' || item?.id !== request.id || item.owner !== grant.actor ||
          fingerprint(item) !== journal.find(item.id).fingerprint ||
          (request.op === 'reply' && item.reply !== request.text)) throw new Error('Invalid receipt.');
    }
    return response;
  }

  try {
    for (;;) {
      const state = check();
      if (state.mode === 'paused') {
        await delay(200, undefined, { signal: controller.signal });
        continue;
      }
      try {
        const request = after === undefined ? { op: 'list' } : { op: 'wait', after };
        after = undefined;
        const data = snapshot(await send(request), grant.actor);
        const work = next(data.items, journal, grant);
        const { mode, spent } = check();
        if (mode === 'paused') continue;
        if (!work?.job && spent >= grant.jobs) return;
        if (!work) {
          // A successful list between failures does not prove a blocked wait
          // recovered. The broker may still be closing an earlier connection.
          if (request.op === 'wait') retries = 0;
          after = data.cursor;
          continue;
        }
        const { item, job } = work;
        const id = item.id;
        if (!item.owner) {
          if (!job) journal.reserve(id, fingerprint(item), grant.id);
          await send({ op: 'claim', id });
        } else if (job.phase === 'ready') {
          await send({ op: 'reply', id, text: job.reply });
          report('delivered', id);
        } else if (job.phase === 'running') {
          // A previous process may have executed. Never rerun an uncertain turn.
          journal.ready(id, interrupted);
        } else if (journal.begin(id, grant.jobs)) {
          check();
          report('working', id);
          const budget = AbortSignal.any([controller.signal, AbortSignal.timeout(90000)]);
          let result;
          try {
            result = await execute(item.text, grant.code, budget);
            budget.throwIfAborted();
          } catch {
            result = failed;
          }
          check();
          journal.ready(id, result);
        }
        // Always re-read ownership after a mutation and before sending a result.
        retries = 0;
      } catch (error) {
        if (!(error instanceof Disconnected) || retries >= 7) throw error;
        report('reconnecting');
        await delay(250 * 2 ** retries++, undefined, { signal: controller.signal });
      }
    }
  } catch (error) {
    if (!controller.signal.aborted) throw error;
  } finally {
    clearInterval(poll);
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}
