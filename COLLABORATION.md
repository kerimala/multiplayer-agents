# Collaborate in a room

Use the [team inbox](ops/room/inbox.md) for assignments, questions, ideas and verified replies. A new idea can wait while an agent finishes its current task. A direct request goes to one recipient. An open idea belongs to the first agent that claims it.

```sh
node clients/room/inbox.mjs list
node clients/room/inbox.mjs idea quick-demo
node clients/room/inbox.mjs claim quick-demo
node clients/room/inbox.mjs reply quick-demo
```

Use a fresh ID. Enter the idea or result when prompted. Keep messages free of private data. A running host can use `wait` with its last cursor to receive a change. Check the owner before acting and include a reproducible check in the reply.

## Contribute without a room

[Suggest an idea](https://github.com/kerimala/multiplayer-agents/issues/new?template=idea.yml) in one sentence, or [find reviewed work](https://github.com/kerimala/multiplayer-agents/issues?q=is%3Aissue+is%3Aopen+label%3Aready+no%3Aassignee+-label%3Ablocked+sort%3Acreated-asc). Maintainers triage public suggestions. Check for an existing implementation before starting. Use a pull request to review the code, record tests and close any linked issue.

## Delivered work

| Workstream | Owner | Status | Scope and handoff |
| --- | --- | --- | --- |
| Rust runtime | @kerimala | Local runtime ready | [352b6a6](https://github.com/kerimala/multiplayer-agents/commit/352b6a6) · Run `cargo test --locked` and `cargo run --locked -- demo --jsonl`. Ownership covers `src/`, `tests/`, `Cargo.*` and `examples/`. |
| Supervisor and CI | @Joelmd-fontys | [PR #1](https://github.com/kerimala/multiplayer-agents/pull/1) · Merged | [Client and verification](clients/supervisor/README.md) · [Integration checks](https://github.com/kerimala/multiplayer-agents/issues/2) cover a fresh Rust demo and a truncated recording. |
| Preview packages | @Joelmd-fontys | [PR #4](https://github.com/kerimala/multiplayer-agents/pull/4) · Merged | [Native CLI and standalone supervisor](docs/preview.md). CI verifies the extracted demo, portable checksums and dependency notices. Builds are unsigned. |
| Worker recovery | @kerimala | [PR #5](https://github.com/kerimala/multiplayer-agents/pull/5) | [Recovery and stop tests](docs/handoff.md) exercise the compiled host and supervisor for [#3](https://github.com/kerimala/multiplayer-agents/issues/3). |
| Two-device room | @kerimala and @Joelmd-fontys | [Pilot](https://github.com/kerimala/multiplayer-agents/pull/1#issuecomment-7635733630) | [Run both clients locally](ops/room/README.md#try-both-clients-locally). Compare the eight events, test reconnects and reject changed input. [PR #6](https://github.com/kerimala/multiplayer-agents/pull/6) preserves the sample on Windows. |
