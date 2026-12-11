# Local protocol v1

A trusted local host controls one run per process. A plan describes developers, their agents and a directed acyclic graph of tasks. The host routes assignments to the right workers. There is no network listener, peer authentication or authorization in this interface. Never expose the input stream to a remote peer or to a model.

## Output

Read one JSON object per line. Each event has `v: 1` and a positive `seq` that increases by one within the run. Use the process boundary to separate runs. Store identifiers as strings. Unknown events must never trigger actions. [Replay fixture](fixtures/events.jsonl)

| Event | Additional fields | Meaning |
| --- | --- | --- |
| `started` | `agents`, `tasks`, `lease_ms` | Initial plan with agent ownership, required capabilities and dependencies |
| `assigned` | `task`, `agent`, `attempt`, `inputs` | One live attempt. Inputs map direct dependency IDs to accepted result references. |
| `completed` | `task`, `agent`, `attempt`, `result` | Accepted immutable result reference |
| `expired` | `task`, `agent`, `attempt` | Deadline passed. The previous owner goes offline. |
| `failed` | `task`, `agent`, `attempt` | Worker yielded the attempt after a failure |
| `rejected` | `reason` | Invalid command or stale attempt. No state transition. |
| `online` | `agent` | A disconnected worker is available again |
| `paused`, `resumed` | — | Pause or resume new assignments. Active leases still age. |
| `finished` | `outcome` | Terminal. One of `success`, `stopped` or `exhausted`. |

A consumer should ignore exact duplicates and flag gaps. Associate attempts with the pair of task ID and attempt number. Treat `result` as an opaque reference. Never use a reference directly as a path, command or URL.

## Host commands

Write one object per line to standard input. Commands apply to the current process only.

```json
{"op":"complete","task":"pages","agent":"atlas","attempt":1,"result":"pages.v1"}
{"op":"fail","task":"pages","agent":"atlas","attempt":1}
{"op":"online","agent":"atlas"}
{"op":"pause"}
{"op":"resume"}
{"op":"stop"}
```

The host chooses when to bring an offline worker back. If no eligible worker is online the room waits. Completion requires an exact match to the active assignment before its deadline. Stop ends scheduling and invalidates outstanding work. Terminating external processes and enforcing permissions remain the host's responsibility.
