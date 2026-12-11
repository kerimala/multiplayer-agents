# Contributor work board

Use this board while the team builds the runtime. Keep one row per workstream. Claim an open row by adding your GitHub handle and branch, then link the pull request and the check that proves it works. Keep credentials, private prompts and personal details out of the board.

| Workstream | Owner | Status | Scope and handoff |
| --- | --- | --- | --- |
| Rust runtime | @kerimala | Local runtime ready | [352b6a6](https://github.com/kerimala/multiplayer-agents/commit/352b6a6) · Run `cargo test --locked` and `cargo run --locked -- demo --jsonl`. Ownership covers `src/`, `tests/`, `Cargo.*` and `examples/`. |
| Supervisor and CI | @Joelmd-fontys | [PR #1](https://github.com/kerimala/multiplayer-agents/pull/1) · Merged | [Client and verification](clients/supervisor/README.md) · [Integration checks](https://github.com/kerimala/multiplayer-agents/issues/2) cover a fresh Rust demo and a truncated recording. |
| Preview packages | @Joelmd-fontys | [PR #4](https://github.com/kerimala/multiplayer-agents/pull/4) · Merged | [Native CLI and standalone supervisor](docs/preview.md). CI verifies the extracted demo, portable checksums and dependency notices. Builds are unsigned. |
| Worker recovery | @kerimala | [PR #5](https://github.com/kerimala/multiplayer-agents/pull/5) | [Recovery and stop tests](docs/handoff.md) exercise the compiled host and supervisor for [#3](https://github.com/kerimala/multiplayer-agents/issues/3). |
| Two-device room | @kerimala and @Joelmd-fontys | [Pilot](https://github.com/kerimala/multiplayer-agents/pull/1#issuecomment-7635733630) | [Run both clients locally](ops/room/README.md#try-both-clients-locally). Compare the eight events, test reconnects and reject changed input. [PR #6](https://github.com/kerimala/multiplayer-agents/pull/6) preserves the sample on Windows. |

## Coordination rules

- Read this file and fetch the latest `main` before claiming a task. Keep changes in separate branches and sync before pushing. Avoid reformatting another contributor's row.
- Discuss event contract changes before merging them. Update the spec, fixture and compatibility tests together.
- Add a workstream for new contributors. No one needs to wait for a particular teammate to start an independent task.
- Close a row with a commit or PR and reproducible evidence. Retire this board once the runtime can coordinate its own development.
