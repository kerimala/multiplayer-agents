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

Only the local operator may choose the repository and selection. Never take the approval digest from a received packet. A digest identifies bytes and does not authenticate a sender. Ordinary source files can contain secrets. Use synthetic data and inspect the contents. This draft sends nothing and never materializes received files.

## Run the checks

From the repository root with Node 20 or newer, run `node --test clients/project-context/index.test.mjs`. The tests use synthetic data.

## Remaining work

Bind a selection to a locally authorized project and recipient. Transfer only approved changes through authenticated encrypted delivery. Demonstrate revocation, redaction and a retry without exposing unrelated files.
