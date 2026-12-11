# Security policy

Report suspected vulnerabilities through [GitHub private vulnerability reporting](https://github.com/kerimala/multiplayer-agents/security/advisories/new). Include a minimal reproduction, the affected commit and the impact. Remove credentials, project data and personal information. Please keep reports private while maintainers investigate.

See the [threat model](docs/threat-model.md) for the trust boundaries, mitigations and remaining risks.

## Scope

Development takes place on `main`. There are no supported stable releases. Use disposable, synthetic data during development.

The local process trusts its operator. Agent names, developer labels and attempt numbers are scheduling metadata, never credentials. The host must authenticate workers, isolate execution and validate artifacts before accepting results. A passed scheduling check is insufficient to grant file, shell, network or provider access.

Do not expose a process's standard input to peers, pipe model output into it or place tokens in a plan or recording. The optional [SSH room](ops/room/README.md) accepts restricted replay operations and an optional [team inbox](ops/room/inbox.md). The inbox stores participant messages on the host. Its operator is trusted and the contents are untrusted data. Trust its operator and client checkout. It processes synthetic data and has no model or code-editing permissions. General remote work requires additional controls described in the [roadmap](PLAN.md).
