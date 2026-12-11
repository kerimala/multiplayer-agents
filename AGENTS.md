# Working on Multiplayer Agents

Start from the latest `main` and check open pull requests for overlapping work. Use a short-lived topic branch. Keep private connection data, keys and recordings out of commits, comments and artifacts. Use synthetic fixtures for regressions.

## Verify the change

Run the [contributor checks](CONTRIBUTING.md) and the affected tests. Run `cargo test --locked` before `node --test clients/room/handoff.test.mjs`, which reads the generated traces. For room changes, also [run both clients](ops/room/README.md#try-both-clients-locally) on Linux or macOS.

## Finish a pull request

When the maintainer has delegated integration, take the pull request through merge and cleanup without waiting for another prompt.

1. Inspect the diff against the intended base and resolve feedback. Check for dependent pull requests before deleting a branch. Integrate the base of a stack first and retarget its dependents.
2. Review the current head and the combined tree. For a ready, same-repository change targeting `main`, enable GitHub auto-merge with a merge commit, or merge the verified head directly if all required checks have passed. Keep drafts, untrusted contributions and changes outside the delegated scope for maintainer review.
3. Use check and review notifications to resume work. Fix failures, update stale branches and verify new commits. Never bypass branch protection. Linux, macOS and Windows must pass and review conversations must be resolved.
4. Verify the merged commit on `main`. GitHub removes merged head branches automatically. Prune stale tracking refs and delete a local branch only after confirming its tip is on `main` and no checkout needs it.

Publishing a release and changing deployment access require their own authorization.
