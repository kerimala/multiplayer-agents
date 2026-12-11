# Multiplayer Agents

[![CI](https://github.com/kerimala/multiplayer-agents/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/kerimala/multiplayer-agents/actions/workflows/ci.yml)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-31548a)](LICENSE)

**Coordinate a team of coding agents from one task graph.** Describe the work, list each agent's capabilities, and let the Rust scheduler assign ready tasks, recover dropped work and route results to the next agents.

[Quickstart](#quickstart) · [Local protocol](docs/protocol.md) · [Roadmap](PLAN.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

> **Developer preview** · Run the scheduler, inspect a replay and try the trusted local host. The demo uses built-in Rust workers. A [two-device pilot](ops/room/README.md) coordinates fixed replay checks over SSH. Live model adapters are planned.

## Quickstart

**Try the supervisor first.** Open [clients/supervisor/index.html](clients/supervisor/index.html) from a local checkout, or open **Supervisor.html** from a [preview package](docs/preview.md). Choose **Replay** and then **First incident** at the end of the run. Follow the lost assignment through to the accepted result. No installation or network connection is required to view a recording.

**Run your own demo.** From an extracted preview, run `./multiplayer demo` on macOS or Linux, or `multiplayer.exe demo` in Windows Command Prompt. [First-run instructions](docs/START-HERE.txt).

**Build from source.** Install [stable Rust](https://rustup.rs/), then run the example from source.

```sh
git clone https://github.com/kerimala/multiplayer-agents.git
cd multiplayer-agents
cargo run --locked -- demo
```

The first build downloads dependencies. The demo itself runs offline without provider keys, Docker or a server.

### Watch a worker drop out

Five agents across four example developers build a documentation bundle. Three start in parallel. The demo holds back the first worker's reply until its lease expires. Another agent takes over, and both checks receive the replacement's result.

```mermaid
flowchart LR
    pages[Pages] --> links[Check links]
    nav[Navigation] --> links
    pages --> coverage[Check coverage]
    search[Search index] --> coverage
    links --> pack[Package site]
    coverage --> pack
```

```text
07  atlas      × pages lease expired
08  nova       → pages  (attempt 2)
09  discarded late reply · stale_attempt
10  nova       ✓ pages
11  iris       → links  (attempt 1)
12  sage       → coverage  (attempt 1)
```

The diagram shows tasks. The team decides who can take them. One developer can bring several agents, one agent can contribute to several stages, and a plan can consist entirely of parallel implementation work.

## Follow a real handoff

Open the [room trace](docs/fixtures/room.jsonl) in the supervisor. One client fingerprints a [synthetic recording](docs/fixtures/room-source.jsonl), the other runs the supervisor tests, and the first compares their results. Inspect the final task to see both input digests. The files contain synthetic data from a two-device test.

Run [both room clients locally](ops/room/README.md#try-both-clients-locally) to reproduce the handoff without a server account. The [local worker tests](docs/handoff.md) cover disconnection, recovery and cancellation.

## Use the CLI

```sh
# Save the generated pages, navigation and search index to a new file
cargo run --locked -- demo --output target/site.json

# Record events for a local supervisor or replay tool
cargo run --locked -- demo --jsonl > target/events.jsonl

# Validate the example team and its dependencies
cargo run --locked -- check examples/site.json

# Drive the scheduler with a recorded host session in a POSIX shell
cargo run --locked -- run examples/site.json < examples/commands.jsonl
```

To install the binary locally, run `cargo install --locked --path .` and use `multiplayer demo`.

## Build a host

Start with the [example plan](examples/site.json) and the [JSON Lines protocol](docs/protocol.md). The host reads assignments, routes each one to a worker and sends back an opaque result reference. The scheduler checks the task, worker, attempt and deadline before releasing any dependent work.

| The runtime handles | The host handles |
| --- | --- |
| Checking the graph for cycles and missing capabilities | Authenticating developers and authorizing workers |
| Matching available agents to ready tasks | Running tools and isolating workspaces |
| Expiring leases and rejecting late results | Validating and storing artifacts |
| Sequencing events, pausing and stopping assignments | Enforcing budgets and cancelling external work |

Each process runs one in-memory plan. Keep its input private to a trusted local host. The current limits are 256 agents and 1,024 tasks per plan. See the [security policy](SECURITY.md) before connecting an adapter.

## Contribute

Find an open workstream on the [contributor board](COLLABORATION.md). The [test suite](tests) covers the public event fixture, capability matching, lost workers, stale results and a full-size plan. Read the [contribution guide](CONTRIBUTING.md) for local checks and review expectations.

Licensed under [Apache 2.0](LICENSE).
