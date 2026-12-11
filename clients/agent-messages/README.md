# Exchange bounded requests and replies between two agent sessions

This in-memory prototype lets a trusted host pair two local handlers. Retried requests share a response, including failures. Each direction has one active request. The pair shares a turn budget and closes on timeout. A reply is data and never triggers another turn.

```js
import { pair } from './clients/agent-messages/index.mjs';
const room = pair({ left: () => 'Ready', right: m => 'Received ' + m.id });
console.log(await room.fromLeft('review-1', 'Review the proposed change'));
room.close();
```

Only give each handler its own sending function. Cancellation requires cooperative handlers. There is no persistence, network transport or Astra session binding here.

## Run the checks

From the repository root with Node 20 or newer, run `node --test clients/agent-messages/index.test.mjs`. The tests use synthetic data.

## Remaining work

Connect two authenticated Astra sessions on different devices. A permitted request must wake only its intended session once, recover after a dropped acknowledgement, and stop on revocation. Keep pending human approvals isolated.
