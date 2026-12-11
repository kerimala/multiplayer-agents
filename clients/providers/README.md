# Route tasks to locally approved AI provider adapters

A trusted local host chooses one adapter per capability. The adapter signature is `async (text, signal) => string`. The caller gets the output locally and a SHA-256 result reference suitable for protocol v1. Keep the output private. Do not feed it into a command or a pending chat.

```js
import { bindProviders } from './clients/providers/index.mjs';
const run = bindProviders([
  ['write', async text => 'Draft ' + text],
  ['review', async text => 'Reviewed ' + text]
], { calls: 2 });
const draft = await run('write', 'example');
console.log((await run('review', draft.output)).result);
```

This example uses stand-ins. No external account, endpoint or model is configured. Each dispatch consumes a call even if it fails. A timeout signals cancellation and the adapter retains its slot until it settles. A call count alone cannot cap provider charges.

## Run the checks

From the repository root with Node 20 or newer, run `node --test clients/providers/index.test.mjs`. The tests use synthetic data.

## Remaining work

Add real provider integrations with local credentials and metered limits. Run the same synthetic assignment through two different providers, test cancellation and outages, and confirm neither can access the other’s credentials.
