# Share a verified selection of project files and context

Select up to 16 committed text files, at most 64 KiB total. The local host reads the Git objects at one commit. A task and recipient are part of the approval digest. A new commit needs a new review. Uncommitted edits, symlinks, directory selections and wildcard patterns stay out.

```js
import { snapshot, receive } from './clients/project-context/index.mjs';
const request = { task: 'docs', recipient: 'reviewer', files: ['README.md'] };
const preview = snapshot(process.cwd(), request);
// Inspect the full preview before approving its digest locally.
const approved = { ...request, digest: preview.digest };
const packet = receive(preview.body, approved);
```

Only the local operator may choose the repository and selection. Never take the approval digest from a received packet. A digest identifies bytes and does not authenticate a sender. Ordinary source files can contain secrets. Use synthetic data and inspect the contents. The preview stays local until a separate delivery is approved.

## Approve read-only delivery

Use Node 24 and Git. The sender and receiver need different local TLS identities. Exchange and verify the peer certificates and the exact task, project label, recipient and digest through a trusted channel. Distribute only the public certificates. Keep private keys in the local host. The example uses two local endpoints to show both approvals.

```js
import { sender, receiver } from './clients/project-context/delivery.mjs';
const repo = process.cwd();
const selection = { ...request, project: 'demo', redact: { 'README.md': [2] } };
const reviewed = snapshot(repo, selection);
// Inspect the final bytes locally. Each new digest needs explicit approval.
const approval = { ...selection, digest: reviewed.digest, operation: 'read' };
// Each host supplies its own verified approval and credentials { cert, key, peer }.
const inbox = await receiver(recipientCredentials, approval);
const outbox = sender(senderCredentials, { repo, selection, approval, port: inbox.port });
try {
  await outbox.send();
  const packet = inbox.read(); // data only, no implicit writes or execution
} finally {
  outbox.revoke();
  inbox.revoke();
}
```

Redaction replaces whole lines by one-based line number before hashing and transfer. Inspect every remaining line, including file names. Git metadata includes a commit ID. A changed commit, selection, project or recipient requires a fresh approval. Read access is the only supported operation.

TLS 1.3 authenticates both peers with pinned certificates. The listener binds to loopback only. A deployment across machines would need a separately approved tunnel. No enrollment, tunnel, certificate issuance, remote deployment or filesystem synchronization is performed here. Retry the same send after an uncertain receipt. The live receiver keeps one copy and returns the original digest. Revocation cancels the sender or drops the receiver’s in-memory copy and closes its socket. It cannot recall data already read, and a restart requires fresh authorization.

## Run the checks

Run `node --test clients/project-context/index.test.mjs` with OpenSSL on PATH. The test creates temporary identities and a synthetic repository, rejects both wrong peers, tests redaction and altered selections, repeats a successful transfer and revokes both endpoints.
