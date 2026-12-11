import { execFile } from 'node:child_process';
import { isAbsolute } from 'node:path';

function budget(tokens) {
  if (!Number.isInteger(tokens) || tokens < 1 || tokens > 2048) throw new Error('Invalid generation limit');
  return tokens;
}

// Only the operator can construct an adapter. No shell, API key, shared chat,
// or process environment is passed to the on-device model.
export function apple({ binary, maxTokens = 256 }) {
  if (typeof binary !== 'string' || !isAbsolute(binary)) throw new Error('Expected absolute bridge path');
  const limit = String(budget(maxTokens));
  return (text, signal) => new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const child = execFile(binary, [limit], {
      env: { PATH: '/usr/bin:/bin' }, signal, timeout: 60000,
      killSignal: 'SIGKILL', maxBuffer: 65536, encoding: 'utf8',
    }, (error, output) => error ? reject(new Error('Local model unavailable')) : resolve(output));
    child.stdin.on('error', () => child.kill('SIGKILL'));
    child.stdin.end(text);
  });
}

async function json(url, signal, data) {
  const response = await fetch(url, {
    signal, redirect: 'error', credentials: 'omit',
    ...(data && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) }),
  });
  const reader = response.body?.getReader();
  if (!reader) throw new Error('No response');
  const parts = [];
  let size = 0;
  try {
    if (!response.ok) throw new Error('Local model unavailable');
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 1024 * 1024) throw new Error('Response too large');
      parts.push(value);
    }
    return JSON.parse(Buffer.concat(parts).toString('utf8'));
  } finally {
    await reader.cancel().catch(() => {});
  }
}

// Use a locally managed daemon with cloud features disabled. Refuse remote
// entries and require the exact tag and manifest approved by the operator.
export function ollama({ port = 11434, model, digest, maxTokens = 256 }) {
  budget(maxTokens);
  if (!Number.isInteger(port) || port < 1 || port > 65535 ||
      typeof model !== 'string' || !/^[a-zA-Z0-9_.-]+:[a-zA-Z0-9_.-]+$/.test(model) ||
      /cloud/i.test(model) || typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest))
    throw new Error('Invalid local model selection');
  const base = 'http://127.0.0.1:' + port + '/api/';
  return async (text, signal) => {
    const { models } = await json(base + 'tags', signal);
    const entry = models.find(m => m.name === model);
    if (!entry || entry.digest !== digest || entry.remote_host || entry.remote_model ||
        entry.details?.format !== 'gguf' || !(entry.size > 0)) throw new Error('Local model changed');
    const result = await json(base + 'generate', signal, {
      model, prompt: text, stream: false, keep_alive: '1m',
      options: { temperature: 0, num_predict: maxTokens },
    });
    if (result.model !== model || result.done !== true || result.done_reason !== 'stop' ||
        !Number.isSafeInteger(result.eval_count) || result.eval_count < 1 || result.eval_count > maxTokens)
      throw new Error('Incomplete generation');
    return result.response;
  };
}
