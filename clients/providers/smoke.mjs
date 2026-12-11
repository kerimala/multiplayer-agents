// A deliberately opt-in, synthetic, keyless exercise. No downloads or automatic fallback.
import assert from 'node:assert/strict';
import { bindProviders } from './index.mjs';
import { apple, ollama } from './local.mjs';

const [binary, model, digest, port] = process.argv.slice(2);
const run = bindProviders([
  ['apple', apple({ binary, maxTokens: 48 })],
  ['ollama', ollama({ model, digest, port: Number(port || 11434), maxTokens: 48 })],
], { calls: 2, timeoutMs: 60000 });
for (const provider of ['apple', 'ollama']) {
  const { output, result } = await run(provider,
    'What is 17 plus 25? Answer with the number alone. No reasoning or punctuation.');
  assert.equal(output.trim(), '42', provider + ' returned an unexpected answer');
  assert.match(result, /^[a-f0-9]{64}$/);
  console.log(provider + ' returned the expected answer and a valid result reference.');
}
for (const adapter of [apple({ binary }), ollama({ model, digest, port: Number(port || 11434) })]) {
  const request = bindProviders([['test', adapter]], { calls: 1 });
  const control = new AbortController();
  const response = request('test', 'Count from one to one hundred slowly.', control.signal);
  setTimeout(() => control.abort(), 5);
  await assert.rejects(response, /cancelled/);
}
console.log('Both cancellation requests suppressed delivery.');
