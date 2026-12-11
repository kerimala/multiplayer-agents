import { createHash } from 'node:crypto';

// Build this map locally. No remote field is used as a URL, provider key,
// module name or credential. Adapters are trusted code in the host process.
export function bindProviders(bindings, { calls, timeoutMs = 10000 }) {
  const routes = new Map(bindings);
  if (!Number.isSafeInteger(calls) || calls < 1 || calls > 100 ||
      !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000 ||
      [...routes.values()].some(fn => typeof fn !== 'function')) {
    throw new Error('Invalid local policy');
  }
  let pending = false;
  return async function run(capability, text, signal) {
    const adapter = routes.get(capability);
    if (!adapter) throw new Error('No approved adapter');
    if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text) > 16384)
      throw new Error('Invalid input');
    signal?.throwIfAborted();
    if (pending || !calls) throw new Error('Busy or call budget exhausted');
    pending = true;
    calls--;
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(cancel, timeoutMs);
    const aborted = new Promise((_, reject) => {
      controller.signal.addEventListener('abort', () => reject(new Error('Call cancelled')), { once: true });
    });
    const operation = Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return adapter(text, controller.signal);
    }).catch(() => { throw new Error('Provider failed'); })
      .finally(() => { pending = false; });
    try {
      const output = await Promise.race([operation, aborted]);
      if (typeof output !== 'string' || !output.trim() || Buffer.byteLength(output) > 65536)
        throw new Error('Invalid provider output');
      // Keep the text local. A v1 result reference has room for a SHA-256 digest.
      return Object.freeze({ output, result: createHash('sha256').update(output).digest('hex') });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
    }
  };
}
