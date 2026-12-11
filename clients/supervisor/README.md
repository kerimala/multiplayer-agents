# Supervisor · offline run replay

Open [index.html](index.html) directly in a modern browser. Keep the two scripts and stylesheet alongside it. No build, server, credentials or model calls are needed.

The bundled [sample](../../docs/fixtures/events.jsonl) opens at the final event. Select **Replay**, move the slider or choose an event in the log. At event 3, Atlas loses the lease on `pages`. Nova takes attempt 2. At event 5, the late reply is rejected. Only `pages.v2` becomes the accepted input to `index`. Select a bar to inspect the event where the attempt ended.

## Investigate a handoff

1. Choose **First incident** to jump to the earliest expiry, failure or rejection. Select **pages** in the task graph. At event 3 the first attempt expired and Nova is available. The list shows the qualified idle agents at this point, without predicting who will take the assignment.
2. Select **index**. The inspector explains that the task is waiting for an accepted result from pages. Choose **Next incident**. Event 5 has a rejection reason only. The supervisor leaves task ownership unchanged and avoids guessing who sent the rejected reply.
3. Step forward to event 6. The inspector now shows the accepted input `pages.v2`. Select **pages** again to compare attempts and jump to their end events. Move the slider back to review earlier decisions.
4. For a stalled task, check whether its dependencies are incomplete, assignments are paused, or all qualified workers are busy or offline. A stopped run ends any outstanding attempts.

![Sample recording with the expired first attempt and accepted replacement](supervisor.png)

## Replay the Rust demo

From the repository root, use a temporary location for the recording.

```sh
recording="$(mktemp -d)/demo.jsonl"
cargo run --locked --quiet -- demo --jsonl > "$recording"
DEMO_JSONL="$recording" node --test clients/supervisor/replay.test.js
echo "$recording"
```

Choose **Open recording** and select that file. At event 4, three agents are working concurrently. The final state should show six completed tasks, `pages.v2` and `package.v1`. Developer `dev-a` has two agents in separate lanes.

The client tests also run independently with Node 20 or newer using `node --test clients/supervisor/replay.test.js`. They cover the shared fixture, concurrency, retries, terminal states, invalid inputs, opaque references and dependency handoff. The extra Rust demo test runs when `DEMO_JSONL` is set.

## Compare a recording from a teammate

[Example using the synthetic fixture](compare.png)

Choose **Open recording**, then **Compare recording**. Paste the SHA-256 from the other device. The digest covers the exact bytes you opened, including line endings. A mismatch means the two files differ. Compare the same run again before reporting a result. A match alone cannot establish identity or successful replay. Check the final outcome, warnings and accepted inputs separately.

The comparison stays in your browser and sends no room commands. Loading a new file or the sample clears the comparison. If your browser lacks Web Crypto, use an operating-system checksum tool.

## Limits

- Open one local [v1 JSONL recording](../../docs/protocol.md) at a time, up to 4 MiB and 5,000 events. The horizontal axis measures sequence position. Playback advances one event every 900 ms. It does not reconstruct wall time.
- Exact duplicate lines are counted and skipped. Unknown event kinds are flagged and have no state effect. A gap, conflict, unsupported version, malformed record or inconsistent ownership transition stops replay at the last usable event. An invalid first line leaves the previous recording in view.
- Recordings stay in browser memory. Text is displayed literally and result references are never followed. The supervisor provides no connection to a live host or execution controls. It displays the recorded history and cannot establish the authenticity of a recording.
