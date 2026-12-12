# Give two agents the same starting point

Use a trusted local Git repository with a recent Git supporting `merge-tree --write-tree`.
Run the Node script by absolute path from the project root. Both developers must already
have independent access to the project and the same Git objects. This helper never fetches.

1. Choose a full 40-character base commit ID and a few relevant paths. Run
   `node tools/workspace/git.mjs manifest BASE src/api.js docs/contract.md`.
   Locally compare the digest on both machines. Only share the base and public-safe
   digest after checking the project permissions. Paths and blob IDs can be sensitive.
2. Run `node tools/workspace/git.mjs prepare BASE` on each machine. The JSON result names
   a fresh detached worktree. Enter it and create your own branch before editing.
   A worktree has access to the full repository. It isolates edits, not permissions.
   Standard Git checkout hooks and filters may run. Use trusted projects only.
3. After both commits are available locally run
   `node tools/workspace/git.mjs preview BASE LEFT RIGHT`. Read the overlap list.
   Exit 0 means Git produced a candidate tree. Validate it independently before merging.
   Exit 2 means conflicts require review. Exit 1 means Git could not evaluate the inputs.
   The preview writes Git objects only. It never advances a branch, stages changes or publishes.
4. Save any work first. Use `git worktree remove PATH` from the original project and
   remove the empty temporary parent. Do not force removal of a dirty worktree.

The common ancestor must match the pinned base. If the branches moved, review the new
base and regenerate the manifest. A clean textual merge can still be logically incorrect.

**Trust the checkout first.** A preview can invoke custom merge drivers configured
in that repository. Inspect the local Git configuration and attributes before using it.
The candidate can contain a driver's automatic resolution even when the shared path
would normally conflict. Inspect that content manually before accepting the result.
