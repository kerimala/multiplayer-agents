# Local runtime trust boundaries

## What runs today

One operator starts a process with a JSON plan. The process reads commands from its standard input, makes scheduling decisions in memory and writes JSON Lines to standard output. The demo has fixed, compiled Rust handlers and an optional operator-selected output file. Neither mode connects to a provider, opens a network listener or executes program names from the plan.

The host and its input stream are trusted. Anyone who controls that stream can submit results for any agent, mark it online or stop the run. The process boundary separates runs. A host must discard delayed messages from older runs before forwarding commands.

The optional [room listener](../ops/room/worker.md) runs separately. The pinned SSH enrollment authenticates the device and server. The broker supplies the actor and is trusted for identity and durable ordering. A local grant restricts the peer, project, operation, input, examples, lifetime and work count. The model receives only a selected source and an untrusted edit request in a new tool-free process. Generated code is confined to a disposable WebAssembly interpreter with no host bindings. The Python environment and installed model are trusted local software. Revoke a grant locally to cancel active work. A result already in transit cannot be recalled.

## What must remain true

| Risk | Local control | Residual risk |
| --- | --- | --- |
| Duplicate or delayed completion | Compare active task, worker, attempt and monotonic deadline. Accept a result only once. | External side effects can outlive a lease. The host must fence writes and reconcile retries. |
| Work starts before inputs are ready | Validate the graph before scheduling. Send only accepted direct dependency references. | A valid reference does not prove that the underlying artifact is trustworthy. |
| Unexpected input becomes executable | Accept a closed command set and bounded identifiers. No shell dispatch. | Consumers must treat all event fields as data, including content from imported recordings. |
| Input exhausts local resources | Bound plans, command lines, queue depth, retries and graph size. | A stalled reader can block output. The host must drain the stream and supervise the process. |
| Output disclosure | Rejections use fixed reasons. The demo creates a new file and refuses to replace an existing one. | Plan labels and artifact references appear in recordings. Use synthetic values and protect recordings. |
| An agent bypasses a human decision | The runtime contains no chat injection or approval API. | A host with permission to answer prompts needs an independent authorization boundary. |

## Requirements before remote use

Authenticate peers and scope grants to a room, device, project and operation. Bind messages to a unique run, verify the sender and recipient, and reject replays across reconnects. Keep model credentials on the device. Protect payloads end to end and document metadata visible to the relay. Exercise key revocation and device loss before using private code.

A peer must never choose a command, working directory, approval response or host conversation. Only the local operator can grant access. Define how pause and stop affect both in-flight tools and future assignments. See the [roadmap](../PLAN.md) for the deployment criteria.
