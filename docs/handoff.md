# Test the local worker boundary

Run the following command at the repository root with stable Rust. It starts the compiled CLI as a child process with a cleared environment. The test host is its only command writer. The synthetic workers run in memory with no provider, network or shell access.

```sh
cargo test --locked --test handoff
```

Open the generated files under `target/handoff/` with the supervisor. For a second check, run `node --test clients/room/handoff.test.mjs` with Node 20 or newer. This compares the fresh output against the two public v1 recordings and verifies how the supervisor interprets them.

| Recording | What to inspect |
| --- | --- |
| [Recovery](fixtures/recovery.jsonl) | Atlas misses the 1.5-second lease. Nova finishes attempt 2. Iris receives only `pages.v2` at event 6. The delayed reply from Atlas is rejected at event 7. |
| [Stop](fixtures/stop.jsonl) | Stop arrives while Atlas is working. Its task is cancelled, the writer closes and no dependent work starts. |

The [test host](../tests/handoff.rs) permits only the named workers, tasks, accepted inputs and attempt numbers in its local policy. Two worker threads can be active, including late work. The scheduler allows three attempts but the host never routes an unapproved third attempt. Each scenario has a 12-second deadline. If both builders expire, the host waits 100 milliseconds for unexpected work and then stops the run. Cancellation closes the work channels and joins the workers. This proves cancellation for cooperative synthetic jobs only.

The [separate SSH pilot](../ops/room/README.md) runs the supervisor checks against one shared demo recording. It is independent of these offline tests.
