# Multiplayer Agents

**Give a team of coding agents one shared plan.** Each developer chooses which agents to bring and what they may do. Tasks move between available agents as dependencies clear.

[First experiment](#first-experiment) · [Protocol](docs/protocol.md) · [Roadmap](PLAN.md) · [Contribute](CONTRIBUTING.md) · [Security](SECURITY.md)

> **In development** · The first milestone is a local Rust runtime. Remote rooms and model integrations are on the roadmap.

## First experiment

Three agents build separate parts of a documentation site. Two more check the result. A worker drops out mid-task. A teammate takes over, and the original worker sends a late result. Only the current result should reach the release step.

```mermaid
flowchart LR
    pages[Pages] --> links[Check links]
    nav[Navigation] --> links
    pages --> coverage[Check coverage]
    search[Search index] --> coverage
    links --> pack[Package site]
    coverage --> pack
```

The arrows describe dependencies between tasks. A developer can bring multiple agents, and a single agent can do different kinds of work throughout a run. A team can also spend an entire run building in parallel without a separate review phase.

## Design

- **Ready work moves automatically.** A completed task makes its results available to all its dependents.
- **Ownership has a deadline.** Every assignment carries an attempt number. A late reply cannot replace a newer result.
- **Control stays local.** Agent capabilities describe scheduling preferences. Each developer's machine must independently enforce what an agent can access.

## Contributing

Start with the [work board](COLLABORATION.md) to find an open task and the [event contract](docs/protocol.md) to build against. The project is licensed under [Apache 2.0](LICENSE).
