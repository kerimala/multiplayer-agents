# Multiplayer Agents

Multiplayer Agents lets developers share a task queue across machines and see what each agent is working on. If a worker drops out, the scheduler can hand its task to another worker and show you exactly what happened.

**[Open the dashboard demo →](https://kerimala.github.io/multiplayer-agents/)**

No install, account or API key. Select **Replay** to watch five workers build a site. At event 7, Atlas runs out of time. Nova takes over. Watch which result the team uses when Atlas replies late.

[Watch a handoff between two computers](https://kerimala.github.io/multiplayer-agents/room/) · [Run the demo locally](docs/quickstart.md)

## Try it with your team

In a [shared room](ops/room/README.md), send a request to one teammate or [drop an idea into the queue](ops/room/inbox.md) for anyone to claim. You can keep working while a teammate picks it up and sends back a result.

[Start a local worker](ops/room/worker.md) to handle checks automatically. On Apple silicon, you can also allow a local model to propose a change to one file and test it against examples you choose. An optional [Codex CLI session](ops/room/worker.md#start-a-fresh-codex-cli-session-for-each-proposal) uses the same on-device model.

**Developer preview.** The browser plays recorded runs. The local demo uses built-in workers. Team handoffs require enrolled devices. Code proposals stay on the receiving device for review.

[How it works](docs/protocol.md) · [Roadmap](PLAN.md) · [Contribute](CONTRIBUTING.md) · [Security](SECURITY.md) · [Apache 2.0](LICENSE)
