# Send a worker request and check its receipt

The sender works with the [local room worker](../../ops/room/worker.md). Both devices need Node 24+, OpenSSH, a trusted checkout and their own verified invitation. No model or npm install is needed for a history check. The receiving worker must already be running. This tool cannot wake a closed chat, resume Astra sessions or grant approvals.

## Check the same recording on both devices

On the receiving device (`supervisor`), accept a check from `runtime`.

```sh
node clients/room/worker.mjs start runtime --jobs 1
```

On the sending device (`runtime`), use your own fresh ID for this request.

```sh
node clients/agent-messages/send.mjs runtime supervisor check-01 check
```

The arguments are the sender's actor ID, the recipient, the request ID and the operation. Only the pinned invitation is used. To reverse direction, swap device roles and start a listener on the new receiving device. Use a new ID for new work.

| State | Meaning |
| --- | --- |
| `pending` | Stored. The worker has not claimed it yet. |
| `claimed` | The named recipient owns it. A result is still outstanding. |
| `matched` | The peer reported the same event count and SHA-256 as the locally verified fixture. This does not prove which process ran remotely. |
| `review-required` | The peer reported a proposal digest and number of passing cases. Inspect the exported proposal and rerun checks before applying it. |
| `unverified` | The reported result differs, failed or has an unknown format. Check with the recipient. |

Only `matched` exits with 0. Other receipts exit with 2. Invalid input, enrollment changes and transport failures without a confirmed receipt exit with 1. The sender prints only a structured receipt. Message text and arbitrary replies never become commands or approvals.

## Request a proposal

First [configure a local code proposal grant](../../ops/room/worker.md#allow-a-local-code-proposal) on the receiving device. Choose public-safe input. The broker stores plaintext. Pipe one line to the sender so the tool does not need the message in its arguments.

```sh
printf '%s\n' 'Add an exported isDigest helper for lowercase hexadecimal SHA-256 strings.' | node clients/agent-messages/send.mjs runtime supervisor change-01 propose
```

The sender supplies the `mp:propose` prefix. The receiver chooses the file, model and tests locally. No proposal is applied or published automatically.

## Check an existing receipt without sending

```sh
node clients/agent-messages/send.mjs runtime supervisor check-01 status
```

This action reads one snapshot. It never submits, claims or replies, even if the ID is missing or the connection drops. It checks the original sender, peer and request ID, then uses the stored operation to interpret the reply. It accepts both bare and labeled `mp:check` messages and `mp:propose` requests. Use this when the original text is unavailable.

## Interrupted requests

Submit the same ID, peer, operation and text to check status. The sender first reads the existing item. A conflicting request with that ID fails. After a lost acknowledgement it rechecks the inbox and retries the original send only when the item is absent. The worker owns execution recovery and its local journal.

The sender polls at two-second intervals for up to ten follow-up reads. It shares a budget of two connection retries and a two-minute total deadline. It leaves the broker's single long wait free for a local listener. Ctrl+C or removing the invitation stops further checks. A sent message can still arrive. [Stop or revoke the receiver's worker](../../ops/room/worker.md#supervise-a-listener) to cancel its work.

## Verify locally

```sh
cargo build --locked --bin multiplayer-room
node --test "clients/agent-messages/*.test.mjs"
```

The Linux and macOS integration test uses a real Rust inbox and a local listener with a temporary SQLite journal. Synthetic identities replace the SSH bridge. It drops a send receipt and confirms a single execution while a human approval request stays untouched. No enrollment or model is required.

## Pair callbacks in one process

The independent in-memory helper accepts trusted local callbacks. Retries reuse their response. Each direction has one active request. Both share a turn budget and close on timeout. Give each callback only its own sending function. Cancellation requires cooperative handlers.

```js
import { pair } from './clients/agent-messages/index.mjs';
const room = pair({ left: () => 'Ready', right: m => 'Received ' + m.id });
console.log(await room.fromLeft('review-1', 'Review the proposed change'));
room.close();
```
