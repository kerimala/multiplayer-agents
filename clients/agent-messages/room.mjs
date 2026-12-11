// The room worker owns claim, execution, reply and the actor's single long wait.
// The sender only lists its own inbox and submits one addressed request.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Disconnected } from '../room/connection.mjs';
import { verifyHistory } from '../room/proof.mjs';
import { digest, project } from '../room/worker/adapter.mjs';
import { snapshot } from '../room/worker/listen.mjs';
import { isId, isMessage } from '../room/worker/validate.mjs';

function receipt(item, request, actor) {
  const {id, to, text} = request;
  if (item?.id !== id || item.from !== actor || item.to !== to || item.text !== text ||
      (item.owner !== null && item.owner !== to) || (item.reply !== null && item.owner !== to) ||
      !Number.isSafeInteger(item.revision) || item.revision < 1)
    throw new Error('Request identity changed.');
  if (item.reply === null) return {id, state:item.owner ? 'claimed' : 'pending'};
  if (!isMessage(item.reply)) throw new Error('Invalid reply.');
  if (text === 'mp:check' || text.startsWith('mp:check ')) {
    const trace = readFileSync(join(project, 'docs/fixtures/room.jsonl'));
    const source = readFileSync(join(project, 'docs/fixtures/room-source.jsonl'));
    const events = verifyHistory(trace.toString('utf8'), source);
    const sha256 = digest(trace);
    if (item.reply === 'Verified ' + events + ' room events. History SHA-256 ' + sha256)
      return {id, state:'matched', events, sha256};
  } else {
    const match = /^Local proposal passed syntax and ([1-9]|[12]\d|3[0-2]) local cases\. Review required\. SHA-256 ([0-9a-f]{64})$/.exec(item.reply);
    if (match) return {id, state:'review-required', reportedCases:Number(match[1]), sha256:match[2]};
  }
  // Never echo arbitrary replies, convert them to approvals, or start a new turn.
  return {id, state:'unverified'};
}

// A read-only lookup cannot fall back to send, even after a disconnect.
export async function readReceipt({actor, peer, id, query, current, signal}) {
  if (![actor, peer, id].every(isId) || actor === peer) throw new Error('Invalid request.');
  signal.throwIfAborted();
  if (!current()) throw new Error('Enrollment changed.');
  const {items} = snapshot(await query({op:'list'}, signal), actor);
  signal.throwIfAborted();
  if (!current()) throw new Error('Enrollment changed.');
  const item = items.find(row => row.id === id);
  const text = item?.text;
  if (!item || !(text === 'mp:check' || text.startsWith('mp:check ') ||
      (text.startsWith('mp:propose ') && text.slice('mp:propose '.length).trim()))) throw new Error('Unknown worker request.');
  return receipt(item, {id, to:peer, text}, actor);
}

export async function sendRequest({actor, peer, id, proposal, query, current, signal, polls = 10}) {
  if (![actor, peer, id].every(isId) || actor === peer ||
      !Number.isInteger(polls) || polls < 0 || polls > 30 ||
      (proposal !== undefined && !isMessage(proposal))) throw new Error('Invalid request.');
  const text = proposal === undefined ? 'mp:check' : 'mp:propose ' + proposal;
  if (!isMessage(text)) throw new Error('Request too long.');
  const request = Object.freeze({op:'send', id, to:peer, text});
  const stop = new AbortController();
  const budget = AbortSignal.any([signal, stop.signal, AbortSignal.timeout(120000)]);
  function check() {
    try { if (!current()) stop.abort(); }
    catch { stop.abort(); }
    budget.throwIfAborted();
  }
  const monitor = setInterval(() => { try { check(); } catch { stop.abort(); } }, 200);
  let retries = 2;
  async function exchange(op) {
    check();
    const response = await query(op, budget);
    check();
    if (response?.kind === 'error' || response?.actor !== actor) throw new Error('Inbox rejected request or actor changed.');
    return response;
  }
  try {
    let previous;
    for (;;) {
      try {
        const {items} = snapshot(await exchange({op:'list'}), actor);
        let item = items.find(row => row.id === id);
        if (!item) {
          if (previous) throw new Error('Request disappeared.');
          const ack = await exchange(request);
          if (ack.kind !== 'stored') throw new Error('Missing receipt.');
          item = ack.item;
        }
        const result = receipt(item, request, actor);
        if (previous && (item.revision < previous.revision ||
            (previous.owner && !item.owner) || (item.revision === previous.revision &&
            (item.owner !== previous.owner || item.reply !== previous.reply))))
          throw new Error('Request history changed.');
        if (item.reply !== null || polls === 0) return result;
        polls--;
        previous = {revision:item.revision, owner:item.owner, reply:item.reply};
        await delay(2000, undefined, {signal:budget});
      } catch (error) {
        check();
        if (!(error instanceof Disconnected) || retries === 0) throw error;
        retries--;
        // An acknowledgement may have been lost. Re-list before resubmitting
        // the exact ID and bytes. Never issue a replacement request ID.
        await delay(250, undefined, {signal:budget});
      }
    }
  } finally { clearInterval(monitor); }
}
