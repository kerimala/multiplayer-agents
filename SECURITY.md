# Security policy

Report suspected vulnerabilities through [GitHub private vulnerability reporting](https://github.com/kerimala/multiplayer-agents/security/advisories/new). Include a minimal reproduction, the affected commit and the impact. Remove credentials, project data and personal information. Please keep reports private while maintainers investigate.

See the [threat model](docs/threat-model.md) for the trust boundaries, mitigations and remaining risks.

## Scope

Development takes place on `main`. There are no supported stable releases. Use disposable, synthetic data during development.

The local process trusts its operator. Agent names, developer labels and attempt numbers are scheduling metadata, never credentials. The host must authenticate workers, isolate execution and validate artifacts before accepting results. A passed scheduling check is insufficient to grant file, shell, network or provider access.

Keep the runtime command stream private. Never route messages or model output to a shell, existing chat or approval prompt. Keep tokens out of plans and recordings. The optional [SSH room](ops/room/README.md) accepts restricted replay operations and a [team inbox](ops/room/inbox.md). Its operator can read all messages. The broker has no model or code-editing permissions.

An enrolled operator can start a [local worker](ops/room/worker.md) for a named peer. Trust the checkout, runtime, local model and device. Treat request bodies and proposed code as untrusted. Only explicit local grants enable offline proposals for a selected input and isolated example checks. Use public-safe inputs, review proposals locally and revoke unused grants. General remote work requires additional controls described in the [roadmap](PLAN.md).
