# Verify one recording across devices

This pilot connects two enrolled devices over SSH. One fingerprints a synthetic recording. The other fetches its own copy, checks the digest and runs the supervisor tests locally. The first client wakes up to compare the results. Both verify the same v1 event history. Only digest references cross the reporting interface. The server sees all room metadata and results.

For ongoing work, [open the team inbox](inbox.md) to exchange requests, claim ideas and reply. Its queue stays available after the replay ends. An enrolled device can also [run a local worker](worker.md) to handle approved assignments automatically.

## Try both clients locally

On macOS or Linux, install stable Rust, Python 3 and Node 20+. Run these commands from the repository root.

```sh
cargo build --locked --bin multiplayer-room
python3 scripts/check_room.py
```

The check starts a temporary broker and two instances of the regular client. A local transport substitutes for SSH and serves the [recorded input](../../docs/fixtures/room-source.jsonl). No enrollment or VPS is required. The clients must finish, reconnect, detect changed input and reproduce the [eight original events](../../docs/fixtures/room.jsonl) byte for byte. A second run drops two acknowledgements and one outgoing report. The test checks that each assignment runs once and only the undelivered report is sent again. Test SSH authentication separately on enrolled devices.

## Join

Use a trusted checkout of this branch, Node 20+ and OpenSSH. For an enrolled machine with a private `clients/room/room.invite` file, open **Join.command** on macOS or **Join.cmd** on Windows. The launcher can also prompt for a previously configured SSH alias. On Linux or in an agent terminal, run

```sh
node clients/room/join.mjs REPLAY_HOST
```

Use a bare host or SSH alias. If needed, append the local identity file path as the second argument. Set `MP_SSH_CONFIG` for a custom OpenSSH config. The public preview ZIP contains the standalone offline software only.

Verify the Ed25519 host fingerprint with the operator over a trusted channel before first use. Use the same previously verified host as the [viewer](../replay/README.md). Never disable host checking. A local invitation pins the host public key and selects the enrolled device by its public key digest. Accept invitations only from a trusted operator. Keep addresses, key information and invitations outside public discussions and version control.

## If the connection drops

After the initial connection, the client can reconnect up to three times within the original 30-minute session. It checks the same agent and run before continuing. If the broker still has the exact assignment, the client resends the saved digest without repeating the work. If the broker has moved on, the client checks the accepted result in the recording. A different run, changed identity, explicit rejection or unverifiable result stops the client.

This recovery covers transport interruptions while the client is running. Closing the process discards its local state. Reopening the launcher can repeat work on a still-pending ticket. The broker accepts a single result per ticket.

## Inspect without submitting

```sh
ssh -T -o StrictHostKeyChecking=yes -o ClearAllForwardings=yes -l mpjoin REPLAY_HOST status
ssh -T -o StrictHostKeyChecking=yes -o ClearAllForwardings=yes -l mpjoin REPLAY_HOST events > room.jsonl
```

Add the same `-i` and `-F` options used for replay if needed. Open the saved file in the supervisor. The last event of a successful run is `finished` with outcome `success`. An incomplete recording is normal while the room is active.

| Request | Server behavior |
| --- | --- |
| `status` | Returns the authenticated agent, run identifier, its pending ticket and the outcome. |
| `next` | Waits for that agent's current ticket or a terminal state. Returns idle after 30 seconds. |
| `events` | Returns the shared v1 trace. Every member can see all assignments and reported digests. |
| `complete RUN TASK ATTEMPT SHA256` | Accepts a matching ticket once, with a lowercase hexadecimal SHA-256 equal to every input reference. |

The local client handles submissions. It accepts a fixed list of task names, runs only the bundled supervisor test for the supervisor role and stops after 30 minutes or on error. Ctrl+C leaves the local run. A second connection can retrieve an unfinished ticket again. Only one result is accepted. A changed recording or a restarted room needs a new check.

## Host one pilot

Start from the [read-only replay setup](../replay/README.md). Enroll the two public keys for replay separately. Keep the recording stable for the run. Build `cargo build --release --locked --bin multiplayer-room` for the target Linux architecture. Verify the build and staging digests, then install the binary at `/usr/local/bin/multiplayer-room`, [room.json](../../examples/room.json) at `/etc/multiplayer/room.json` and [the unit](multiplayer-room.service) under `/etc/systemd/system`. All three are root-owned. Only the binary is executable.

1. Create a system group `mp-room` and two locked, unprivileged users in that group. Use `mpbroker` with a nologin shell for the service and `mpjoin` with the binary itself as its login shell. Only `mpjoin` belongs on the SSH allowlist. Do not grant sudo or group membership to other users.
2. Keep the home, `.ssh` and `authorized_keys` of `mpjoin` root-owned and non-writable by the account. Copy only the verified key type and public key data. Each actor has its own key with a forced command. Use the following format.

```text
restrict,command="runtime" ssh-ed25519 RUNTIME_PUBLIC_KEY
restrict,command="supervisor" ssh-ed25519 SUPERVISOR_PUBLIC_KEY
```

3. Disable user environment overrides, user RC scripts and forwarding. Validate sshd configuration and the service unit. Run `systemctl daemon-reload` and `systemctl start multiplayer-room`. Check each key with `status`. The broker binds only a local Unix socket. It trusts the bridge and members of `mp-room`. Remote clients cannot choose the actor. A compromised bridge or operator could impersonate a participant.
4. Keep service restart manual. Stop with `systemctl stop multiplayer-room`. Revoke a device by removing its line from both accounts and terminating its existing sessions. Restart only for an intentional fresh run with a new run identifier. State is in memory. Export the trace before stopping.

The broker allows one plan with at most 32 agents and 64 tasks. The bundled client recognizes only the example roles. Each ticket has one attempt and expires after 24 hours in the example. There is no model launch, chat injection, repository push, remote shell or approval delegation. A digest proves byte equality. It cannot prove that a peer acted honestly or ran its tests. The operational boundaries are different from a general-purpose remote worker.
