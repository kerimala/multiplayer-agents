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

## Run two local model sessions

With the [local provider adapters](../providers/README.md) installed from PR #13 and the same prerequisites as their smoke test, run the following. The optional fourth argument selects a different loopback port.

```sh
node clients/code-review/smoke.mjs "$PWD/target/mp-apple" MODEL_TAG MANIFEST_SHA256
```

Ollama proposes an addition fix, then proposes a renamed function. Apple Foundation Models reviews each revision in a new session. The exercise creates a temporary Git repository, tests each candidate against four input pairs and checks that the original file stays unchanged. The only code run in the test is one of two fixed host templates. Any answer outside the expected format stops the exercise. A successful run leaves the owner decision open and removes the temporary checkout.

Use `workflow` in [pipeline.mjs](pipeline.mjs) to connect a trusted supervisor and two local model adapters. Give the scheduler only `worker`. The two assignments must name the correct agents and the review input must match the current draft ID. The host can inspect the frozen proposal and decision with `inspect()`. Requesting edits completes the review task and leaves the proposal ineligible for approval.

After explicit human approval of that exact revision, only the host calls `approve(id, currentText)`. The host must read the latest text itself. This returns a receipt. Any separate file write or push requires its own permission and base check. Never treat model text or a supervisor success event as permission.
