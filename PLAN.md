# Roadmap

A room has a changing set of developers, each with a set of independently authorized agents. A task declares the capability it needs and the results it depends on. Teams can split work across disciplines, run parallel experiments, or combine several outputs into one deliverable. A review is an ordinary task. There is no global builder or reviewer role.

## Delivery sequence

| Stage | What to demonstrate | Evidence |
| --- | --- | --- |
| Local Rust runtime | Three parallel builders, two concurrent checks and a packaging step. Lose a builder mid-run, reassign its task and reject its late result. | Reproducible CLI run, validated task graph, concurrency and failure tests. |
| Supervisor | Load a recording locally, follow ownership changes and inspect accepted results by developer, agent and attempt. | Replay the reference trace and a real run without executing any recorded input. |
| Local workers | The [room worker](ops/room/worker.md) accepts bounded fixture checks and optional offline code proposals. Extend the same safeguards to additional coding hosts. | Automatic handoff, human approval isolation, cancellation, local checks and recovery after a lost reply. |
| Team rooms | Build a durable relay with authenticated membership, encrypted delivery, reconnects and revocation. Keep provider credentials on each developer's device. | Multiple accounts across separate networks. Exercise offline catch-up, replay rejection, membership changes and recovery after process failure. |
| Distribution | Ship signed builds, a local onboarding flow and a versioned Compose package for a single relay with automatic TLS. | An independent contributor can reproduce the demo and restore a deployment from backup. |

## Setup targets

A local demo should run from a single binary without credentials. A team shares one self-hosted relay. The owner provisions a hostname and starts one package on a VPS or private server. Claim ownership from the server console. Never grant ownership to the first public visitor.

A guest opens the app, pastes a single-use invitation, verifies the host over a separate channel and selects a local project and permissions. Keep invitation secrets out of shell history. Aim for two minutes to join an installed client and ten minutes to deploy a relay after DNS is ready.

## Architecture beyond the local runtime

Keep the protocol provider-independent. The proposed relay uses SQLite for durable state and accepts outbound secure WebSockets from local workers. Each worker owns the provider adapter, project binding, permission checks, budget and stop switch. A loopback supervisor needs authenticated requests and origin checks. Test upgrades, certificate renewal and restore before inviting external users.

## Security decisions to make before remote use

- **Authority.** Treat all remote messages, repository text and model output as untrusted. A remote peer can request a review or report a result. It cannot supply shell commands, select a local path, approve an action, choose a local session or expand its permissions. Enforce this outside the model. Start with read-only review and a fixed test command in a disposable sandbox with no secrets and restricted network access.
- **Identity.** Each installation creates a device identity. Keep private keys in the operating system credential store. Use an expiring single-use invitation and a separate peer confirmation step. Bind grants to one device, room, local project and set of actions. Revoke active sessions when membership changes.
- **Relay trust.** Document which metadata the server sees, including room identifiers, timing, sizes and task ownership. Before carrying private content, choose a maintained, independently reviewed end-to-end encryption implementation. Verify identity, recipient, expiry and replay protection on the receiving device. Keep message bodies and credentials out of logs. A compromised relay can still delay or drop work.
- **Execution.** A wake event contains a reference only. Fetch the request after validation. Work runs in dedicated sessions. Never route messages to an arbitrary existing chat. The [T3 host documentation](https://github.com/pingdotgg/t3code/blob/main/docs/user/outside-agents.md#host-scripts-t3-thread) says sending to a thread awaiting input can answer its question. A status check alone leaves a race. Prefer a new constrained review run with selected context until the host can enforce safe resume. If a safe operation cannot be enforced, wait for the owner.
- **Limits.** Set per-room turn, time, concurrency and message-size limits. Require explicit permission before writes, pushes, spending or external communication. Support local pause, revoke and stop. Acknowledgements never trigger another model turn.
- **Recovery.** Persist unique event IDs, acknowledgements and job state. Retry delivery with backoff. Deduplicate before execution and reconcile uncertain outcomes before replaying work. A task lease expires if its owner disconnects. Reject stale completion attempts.

The design follows [OWASP WebSocket security](https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html) and [OWASP prompt injection prevention](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html).
