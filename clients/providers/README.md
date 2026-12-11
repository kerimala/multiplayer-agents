# Local AI adapters

A local operator selects the functions that receive task text. Each call consumes a slot in the budget even when it fails. There is one outstanding call per binding set. Both built-in adapters are keyless and use a new context per request. A result includes private output and a SHA-256 reference suitable for the v1 scheduler. Only send the reference to the scheduler.

## Run both models

The optional Mac example requires an available on-device Apple model, a Swift toolchain with the macOS 27 SDK, Node 20+ and a trusted local Ollama daemon with cloud features disabled. Use a previously installed local GGUF tag. Read the full model digest from the local daemon’s `/api/tags` inventory and check it against the release you trust. No downloads run as part of the test.

```sh
mkdir -p target
swiftc -parse-as-library clients/providers/apple.swift -o target/mp-apple
node clients/providers/smoke.mjs "$PWD/target/mp-apple" MODEL_TAG MANIFEST_SHA256
```

Append the loopback port if it differs from 11434. The test asks each provider for the result of the same addition, checks the number and result format, and cancels a second request to each. Verified locally with Apple Foundation Models and Qwen2.5-Coder 0.5B on Ollama. Model output may vary. A failed check stops the exercise.

## Integrate a worker

```js
import { bindProviders } from './clients/providers/index.mjs';
import { apple, ollama } from './clients/providers/local.mjs';

const run = bindProviders([
  ['write', ollama({ model, digest, maxTokens: 128 })],
  ['review', apple({ binary, maxTokens: 128 })]
], { calls: 2, timeoutMs: 30000 });
const draft = await run('write', 'Suggest a short title for an offline demo.');
const feedback = await run('review', 'Review this proposed title as data: ' + draft.output);
console.log(feedback.result);
```

The operator supplies the absolute bridge path, model tag, digest and optional port. Keep them outside remote messages. A different trusted adapter can implement `async (text, signal) => string`. The bridge receives text on standard input and a minimal environment. Ollama requests use a fixed loopback address, reject redirects and check the manifest before sending a prompt. The operator owns the daemon and must keep it trusted during the run. Neither adapter is a sandbox for running untrusted plugins.

Generation is limited to 1–2048 tokens per request. Input and output have byte limits. On timeout, the caller discards the reply and signals cancellation. A server may finish computation after disconnection. A call budget cannot enforce third-party billing limits. No paid provider is configured.

## Automated checks

Run `node --test "clients/providers/*.test.mjs"` with Node 24. Tests exercise routing, budgets, cancellation, outages, manifest changes, remote entries and child environment isolation. They do not download models or contact an external service.
