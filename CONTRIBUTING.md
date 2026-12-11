# Contributing

[Suggest an idea](https://github.com/kerimala/multiplayer-agents/issues/new?template=idea.yml) in one sentence, or pick a task from the [team queue](COLLABORATION.md). See the [protocol](docs/protocol.md) for runtime changes. For a new feature, describe a real workflow and how to reproduce the expected outcome. For a bug, include the smallest synthetic plan that exhibits it. Report vulnerabilities [privately](SECURITY.md).

## Pull requests

1. Fork the repository or create a topic branch if you have write access. Keep the change focused.
2. Write a regression test for behavior changes. For protocol changes, update the example data and check older clients.
3. Use stable Rust with rustfmt and Clippy. Run `cargo fmt --check`, `cargo clippy --locked --all-targets -- -D warnings` and `cargo test --locked` for Rust changes.
4. For room changes, [run both clients](ops/room/README.md#try-both-clients-locally). For the local worker, also run the [failure tests](ops/room/worker.md#reproduce-the-failure-tests) with Node 24 or newer.
5. Explain the outcome, how you verified it and any remaining limitations. Include screenshots for visual changes. Use synthetic data.

You are responsible for changes you submit, including work produced with an agent. Review the diff and verify the behavior. Contributions are licensed under the project's [Apache 2.0 license](LICENSE).

Respect the [code of conduct](CODE_OF_CONDUCT.md) in all project spaces.
