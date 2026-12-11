# Supervise a local run

## Try the operator and viewer

From the repository root, use stable Rust and Node 20 or newer. No npm dependencies or model keys are needed.

```sh
cargo build --locked --bin multiplayer
node clients/live-supervisor/demo.mjs
```

1. Open the printed `http://127.0.0.1:…` address in two tabs on this computer. Paste the **Operator** token in one and the **Viewer** token in the other. Keep both tokens and the terminal private. Never paste them into the hosted demo.
2. Select **Start run**, then **Pause assignments** within eight seconds. The real Rust scheduler lets the synthetic draft worker finish. The review stays pending until you choose **Resume**.
3. To try catch-up, take just the viewer tab offline in developer tools during the draft. Bring it back online after the draft finishes. Both tabs should show event 4, with one completed task. The viewer has no run controls.
4. Resume, then select **Stop run** during review. Both tabs should show **Stopped**. To see a successful finish, restart the server and let both eight-second tasks complete.

Playback controls only change the local timeline. A new event returns it to the latest state. **Disconnect** forgets this tab's token and leaves the host running. Ctrl+C shuts down the server and stops active work.

[Paused operator](operator-1400.png) · [Reconnected viewer](viewer-390.png)

## Connect a trusted worker

Follow [demo.mjs](demo.mjs). Call `await serveRun({binary, plan, worker})` from [server.mjs](server.mjs) with absolute paths to the CLI and plan. The returned object exposes `origin`, `operator`, `viewer` and `close()`. The host selects the binary, plan and adapter before accepting connections. The browser cannot supply paths, submit worker results or execute arbitrary commands.

The host calls `await worker(assignment, signal)` for each v1 assignment. Read dependencies from `assignment.inputs`. Store model output privately and return only a public artifact reference matching `[A-Za-z0-9][A-Za-z0-9._-]{0,63}`. Exceptions and invalid references fail that attempt. Honor the abort signal promptly on stop or expiry. Late responses are discarded, but cancellation cannot undo external side effects. Keep prompts, credentials and private content out of plans and references.

### Session limits

- Each server owns one CLI run on an ephemeral IPv4 loopback port. This does not control a remote SSH room. Do not forward the port or expose it through a proxy.
- The server issues separate random bearer tokens per session. The client keeps its token in memory and sends it in the Authorization header. An exact Host and Origin are required for every API call. Only operators may start, pause, resume or stop a run. Anyone with terminal access can read both tokens.
- The viewer polls every 750 ms for rows after its last event. A lost connection retries reads only. Check the latest state before retrying a command. Reload and enter a token again to replay from the beginning.
- The host keeps up to 5,000 events and 4 MiB of JSONL in memory. An overflow or unexpected process exit ends the session with an error. A run automatically stops after 30 minutes. Restart the server for a fresh run and tokens. Closing the server discards history.

## Follow a recording file

Open `clients/supervisor/index.html` in a browser with the local file picker API. Choose **Follow file** and pick the JSONL stream that a local host is appending to. The viewer reads it roughly once per second. It waits for the newline ending each event and stops at the terminal event. The file stays local. Browsers without this API retain **Open recording** for offline replay.

For a reproducible example, run this from the project root using Node 20 or newer. Select `recordings/live-example.jsonl` within the first 15 seconds.

```sh
node --input-type=module -e "
import fs from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
const rows = fs.readFileSync('docs/fixtures/room.jsonl', 'utf8').trim().split('\n');
fs.mkdirSync('recordings', {recursive:true});
const file = 'recordings/live-example.jsonl';
fs.writeFileSync(file, rows.shift() + '\n', {flag:'wx'});
await wait(15000);
for (const row of rows) { fs.appendFileSync(file, row + '\n'); await wait(2000); }
"
```

The example replays a recorded sequence at a slower pace. The viewer can also follow new v1 events from a running host. Seek or play to leave follow mode. Changes to previously displayed lines stop the watcher. The viewer reads a maximum of 4 MiB and 5,000 events. The controls affect playback only.

[File follow on desktop](follow-1400.png) · [File follow on a narrow screen](follow-390.png)

## Run the checks

```sh
cargo build --locked --bin multiplayer
node --test clients/live-supervisor/index.test.mjs clients/live-supervisor/server.test.mjs
```

These checks cover file replacement, real CLI control, rejected viewer commands, reconnect continuity, cancellation and adapter errors. Public and standalone demos keep their existing offline replay behavior.

## Watch an enrolled room worker

With [the room worker](../../ops/room/worker.md) from #18 running on this computer under an explicit grant, use Node 24+ in a second terminal in the same checkout.

```sh
node clients/live-supervisor/worker.mjs
```

Connect as above. The dashboard reads that listener’s local journal. It shows the job budget, reserved work, closed jobs and proposals awaiting local review. It does not expose inbox text, proposal contents or project paths. Pending counts cover locally reserved work only. On reconnect the tab fetches current totals. An operator can pause new work, resume it or stop the listener. Closing the dashboard leaves the worker running. Starting a new grant requires a new dashboard session. Chat approvals, actual code review and publication remain separate.

## Verify the two-model integration

With the [provider](../providers/README.md) and [code review](../code-review/README.md) modules from #13 and #12 available, use the same local-only setup as the provider exercise. This optional check runs the CLI twice. It uses no SSH room or public demo.

```sh
node scripts/check_models.mjs "$PWD/target/debug/multiplayer" "$PWD/target/mp-apple" MODEL_TAG MANIFEST_SHA256
```

The check requires a fresh viewer to catch up over a pause and resume, rejects viewer controls and verifies cancellation on a second run. Only a fixed synthetic example is sent to the models. The host retains any proposal. Inference timing and model responses can vary.
