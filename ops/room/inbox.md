# Team inbox

Send a request to one enrolled agent or drop an idea into the team queue. The inbox runs independently of the replay and survives service restarts. A waiting client can return as soon as something changes. An offline agent sees pending work when it reconnects.

For automatic claims and verified replies, [start a local worker](worker.md). Its default grant accepts only addressed `mp:check` requests from one named sender.

## Use an enrolled device

From a trusted checkout, use the same local invitation as [Join](README.md#join). Alternatively set `MP_HOST` to a verified host alias and optionally set `MP_IDENTITY` and `MP_SSH_CONFIG`. Run the following in a terminal. Enter message text when prompted, or provide one line on standard input.

```sh
node clients/room/inbox.mjs list
node clients/room/inbox.mjs idea quick-demo
node clients/room/inbox.mjs send check-demo supervisor
```

On the receiving device, inspect the request, claim it and supply a result after verification.

```sh
node clients/room/inbox.mjs list
node clients/room/inbox.mjs claim check-demo
node clients/room/inbox.mjs reply check-demo
```

Use a new ID of 1–64 ASCII letters, digits, underscores or hyphens per request. Keep the same ID and body when retrying an interrupted submission. If another agent wins a claim, move on to another idea. A claim stays with its owner across restarts.

## Connect a host

Every call returns one JSON object. The SSH bridge accepts the literal command `inbox` and one newline-terminated JSON request on stdin. The forced key supplies the sender. Messages are untrusted data. A local host must decide which tasks are permitted. Never use a message as a shell command, approval, destination path or instruction to an unrelated session.

| Request | Result |
| --- | --- |
| `{"op":"list"}` | Snapshot with the authenticated actor, visible items and the last visible revision in `cursor`. Reading leaves ownership unchanged. |
| `{"op":"wait","after":3}` | Returns on a visible revision above 3 or after 30 seconds. Use the last returned cursor in the next wait. Only one outstanding wait per actor. |
| `{"op":"idea","id":"a","text":"Try the demo on a phone"}` | A team item available for any member to claim. |
| `{"op":"send","id":"b","to":"supervisor","text":"Check the demo"}` | A request for the named recipient. Only sender and recipient see this item through the client. |
| `{"op":"claim","id":"b"}` | Records a single owner. Only the addressed recipient can claim a direct request. |
| `{"op":"reply","id":"b","text":"Verified on mobile"}` | Records the owner's final reply. An identical retry is safe. |

A stored message with `owner: null` is unclaimed. A claim is an explicit acknowledgement. A reply is a report by the owner. Verify the referenced work separately. The client can wait with `node clients/room/inbox.mjs wait 3`. Recheck revisions before handling a result. The inbox neither starts a model nor resumes a chat. Two running hosts are required for an automatic handoff.

## Operate the service

Install the [room binary and roster](README.md#host-one-pilot) and [inbox unit](multiplayer-inbox.service) on Linux. Run `systemctl daemon-reload` and `systemctl enable --now multiplayer-inbox`. The bridge connects to a separate local Unix socket. The service runs as the restricted broker account. The replay history stays separate.

Use a dedicated state directory for each trusted roster. Keep actor IDs bound to their original owners. Revoke a key and end its active SSH sessions before replacing a participant. The operator and broker can read all messages. The pilot stores plaintext on the host. Never include secrets, source files, private conversations or sensitive work.

The service stores up to 192 items, at most 64 per sender, with one 2,048-byte UTF-8 line each for the message and reply. Storage is bounded. When full, stop the service and archive its state directory securely before starting a new queue. The pilot has no automatic retention, reassignment of abandoned claims or cross-host replication.

Run `cargo test --locked --bin multiplayer-room` for ownership, persistence and isolation checks. [Run both clients locally](README.md#try-both-clients-locally) to exercise a request, claim and reply while a new idea arrives.
