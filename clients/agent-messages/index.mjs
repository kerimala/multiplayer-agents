import { randomUUID } from 'node:crypto';

// Only the local host creates endpoints. A message cannot choose a recipient,
// supply a callback or authorize another operation.
export function pair({ left, right, turns = 8, timeoutMs = 5000 }) {
  if (![left, right].every(f => typeof f === 'function') ||
      !Number.isInteger(turns) || turns < 1 || turns > 100 ||
      !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000) {
    throw new Error('Invalid session policy');
  }
  const abort = new AbortController();
  const valid = value => typeof value === 'string' && value.trim() && Buffer.byteLength(value) <= 4096;
  function endpoint(peer) {
    const seen = new Map();
    let busy = false;
    return function request(id, text) {
      if (abort.signal.aborted) throw new Error('Session closed');
      if (typeof id !== 'string' || !/^[a-z0-9_-]{1,64}$/i.test(id) || !valid(text))
        throw new Error('Invalid request');
      const prior = seen.get(id);
      if (prior) {
        if (prior.text !== text) throw new Error('Conflicting request');
        return prior.result;
      }
      if (busy || !turns) throw new Error('Busy or turn limit reached');
      busy = true;
      turns--;
      const message = Object.freeze({ id, text, correlation: randomUUID() });
      const result = dispatch(peer, message).finally(() => { busy = false; });
      seen.set(id, { text, result });
      return result;
    };
  }
  async function dispatch(peer, message) {
    const timer = setTimeout(() => abort.abort(new Error('Session timed out')), timeoutMs);
    const { signal } = abort;
    let onAbort;
    const cancelled = new Promise((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      const answer = await Promise.race([cancelled, Promise.resolve().then(() => {
        signal.throwIfAborted();
        return peer(message, signal);
      })]);
      signal.throwIfAborted();
      if (!valid(answer)) throw new Error('Invalid reply');
      return Object.freeze({ correlation: message.correlation, text: answer });
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    }
  }
  return Object.freeze({ fromLeft: endpoint(right), fromRight: endpoint(left),
    close: () => abort.abort(new Error('Session closed')) });
}
