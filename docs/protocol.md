# Local protocol v1

A trusted local host controls one run per process. A plan describes developers, their agents and a directed acyclic graph of tasks. The host routes assignments to the right workers. There is no network listener, peer authentication or authorization in this interface. Never expose the input stream to a remote peer or to a model.

## Plans

The [example](../examples/site.json) is a complete plan. All agents and tasks belong to one run. The roster stays fixed for that run. Agents start online and have one execution slot each.

| Field | Constraints |
| --- | --- |
| `agents` | 1–256 entries, each with a unique `id`, a `developer` label and 1–32 distinct `capabilities` |
| `tasks` | 1–1,024 entries, each with a unique `id`, a required capability in `requires` and optionally up to 64 distinct task IDs in `needs` |
| `lease_ms` | Required integer from 10 to 86,400,000 milliseconds. The demo advances a virtual clock. The host interface uses elapsed monotonic time. |
| `max_attempts` | Optional integer from 1 to 10, including the first assignment. Defaults to 3. Exhausting any task's budget ends the whole run. |

Identifiers, developer labels, capabilities and result references use 1–64 ASCII characters. Start with a letter or digit and use only letters, digits, dot, underscore or hyphen. Plans may contain forward references. Reject cycles, missing prerequisites and tasks with no qualified agent before starting.

Each dispatch finds a maximum matching between currently idle agents and ready tasks. An assignment never displaces a live attempt. A failed worker remains eligible for a retry. An expired worker stays offline until the host marks it online.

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

## Stream lifecycle

- Start the binary with `multiplayer run PLAN`. Drain stdout continuously and reserve stdin for one trusted writer. Read each assignment before acting on it. [Example input](../examples/commands.jsonl) is a scripted, successful session for the example plan.
- Plan files are limited to 1 MiB. A command line is limited to 8 KiB including its newline. Invalid commands emit `rejected`. Oversized commands, read errors and end of input stop unfinished runs.
- A deadline wins a tie with a completion. Expiry events precede command handling. The scheduler may emit several assignments after one command. Read through `finished` and treat an unexpected stream end as incomplete.
- Only a successful run exits with status zero. Diagnostics go to stderr. Discard outstanding assignments when the process terminates. Never forward a command or result from a previous process.
