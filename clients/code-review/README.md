# Hand a proposed code change to a separate reviewer

The host selects one original text file and two different identities. Give only `propose` to the author and only `review` to the reviewer. Keep `accept` with the owner. Each edit invalidates the previous review. Acceptance returns a record in memory for inspection. Nothing writes files, runs proposed code or creates commits.

```js
import { reviewSession } from './clients/code-review/index.mjs';
const s = reviewSession({ author: 'a', reviewer: 'b', file: 'add.js', original: 'return a-b' });
const change = s.propose('return a+b');
s.review(change.id, 'recommend', 'Adds both inputs');
// After an explicit owner decision, supply the current file contents.
const receipt = s.accept(change.id, 'return a-b');
```

Treat proposal IDs as opaque and valid only in the session that issued them. Starting a new session requires a fresh review even if the file, replacement, participants and revision number are identical. A delayed response from a previous session is rejected.

The example simulates three roles. Local identity labels do not authenticate a remote participant. A recommendation carries no write permission.

## Run the checks

From the repository root with Node 20 or newer, run `node --test clients/code-review/index.test.mjs`. The tests use synthetic data.

## Remaining work

Connect the author and reviewer to actual model sessions. Test an agreed change in a disposable checkout, repeat review after edits, and require a separate human decision before applying changes or pushing.
