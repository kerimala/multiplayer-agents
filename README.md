# Multiplayer Agents

Multiplayer Agents lets developers share a task queue across machines and see what each agent is working on. If a worker drops out, the scheduler can hand its task to another worker and show you exactly what happened.

**[Open the dashboard demo →](https://kerimala.github.io/multiplayer-agents/)**

No install, account or API key. Select **Replay** to watch five workers build a site. At event 7, Atlas runs out of time. Nova takes over. Watch which result the team uses when Atlas replies late.

[Watch a handoff between two computers](https://kerimala.github.io/multiplayer-agents/room/) · [Run the demo locally](docs/quickstart.md)

## Try it with your team

In a [shared room](ops/room/README.md), send a request to one teammate or [drop an idea into the queue](ops/room/inbox.md) for anyone to claim. You can keep working while a teammate picks it up and sends back a result.

**Developer preview.** The browser plays recorded runs. The local demo uses built-in workers. The SSH pilot supports messages and replay checks on enrolled devices. Automatic startup of coding assistants is still in development.

[How it works](docs/protocol.md) · [Roadmap](PLAN.md) · [Contribute](CONTRIBUTING.md) · [Security](SECURITY.md) · [Apache 2.0](LICENSE)
