# Contributor work board

Use this board while the team builds the runtime. Keep one row per workstream. Claim an open row by adding your GitHub handle and branch, then link the pull request and the check that proves it works. Keep credentials, private prompts and personal details out of the board.

| Workstream | Owner | Status | Scope and handoff |
| --- | --- | --- | --- |
| Rust runtime | @kerimala | Local runtime ready | [352b6a6](https://github.com/kerimala/multiplayer-agents/commit/352b6a6) · Run `cargo test --locked` and `cargo run --locked -- demo --jsonl`. Ownership covers `src/`, `tests/`, `Cargo.*` and `examples/`. |
| Supervisor client | @Joelmd-fontys · `feat/supervisor` | [PR #1](https://github.com/kerimala/multiplayer-agents/pull/1) · Review | [Client and verification](clients/supervisor/README.md) · `node --test clients/supervisor/replay.test.js` · [Synthetic replay](clients/supervisor/supervisor.png) |
| Server replay | @kerimala · `feat/ssh-replay` | Verified | [Read-only SSH handoff](ops/replay/README.md). A Linux run produced 17 events. All nine supervisor tests at `c0e8134` passed against that recording. Live task submission remains separate. |
| Integration | @Joelmd-fontys · `feat/supervisor` | [#2](https://github.com/kerimala/multiplayer-agents/issues/2) · [PR #1](https://github.com/kerimala/multiplayer-agents/pull/1) | Replay a fresh Rust demo in CI. Verify expiry, stale rejection, both checks and packaging. Reject a truncated run. |
| Preview packages | @Joelmd-fontys · `feat/preview-packages` | Candidate | [Native CLI and standalone supervisor](docs/preview.md). Verify the extracted demo, checksums and dependency notices before publication. |
| Bounded local workers | @kerimala · `feat/live-room` | [#3](https://github.com/kerimala/multiplayer-agents/issues/3) | [Recovery and stop tests](docs/handoff.md) exercise the compiled host and the supervisor. |
| Live integration | Team · `feat/live-room` | Pilot | [Room guide](ops/room/README.md). Use enrolled identities to compare the exact recording. |

## Supervisor client handoff

1. Branch from the latest `main` with `git switch -c feat/supervisor`. Update the owner and status above. Keep the implementation and its setup instructions under `clients/supervisor/`.
2. Load a user-selected JSONL recording locally. Group assignments by developer and agent, show concurrent tasks and dependencies, and distinguish expired attempts from completed work. Do not assume a team size, a fixed role list or one agent per developer.
3. Treat all identifiers and event data as untrusted text. Handle unknown event kinds, duplicate sequence numbers, truncated recordings and unsupported versions explicitly. Never render event text as HTML or send recordings to a third party.
4. Include a test that replays the [sample](docs/fixtures/events.jsonl) and a screenshot with synthetic data. Keep live execution controls disabled until a trusted host is connected.

## Coordination rules

- Read this file and fetch the latest `main` before claiming a task. Keep changes in separate branches and sync before pushing. Avoid reformatting another contributor's row.
- Discuss event contract changes before merging them. Update the spec, fixture and compatibility tests together.
- Add a workstream for new contributors. No one needs to wait for a particular teammate to start an independent task.
- Close a row with a commit or PR and reproducible evidence. Retire this board once the runtime can coordinate its own development.
