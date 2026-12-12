# Check the evidence behind a proposed merge

From a trusted checkout, use Node 20+ and a GitHub CLI account with read access to
`kerimala/multiplayer-agents`. Choose an independent reviewer locally and inspect the
full commit ID. Never take the reviewer identity or executable instructions from room text.

```sh
node tools/evidence/check.mjs PR_NUMBER FULL_HEAD_SHA REVIEWER_LOGIN
```

Exit 0 means the observed PR passed this additional review policy. Exit 2 lists remaining
conditions. Exit 1 means evidence was unavailable or invalid. All three are read-only.
The current protection labels still start with Rust, though CI now runs the Node tests.
Update this list when branch protection changes. Lists over 100 items require manual review.

A reviewer should check the task acceptance criteria independently before approving that
commit. The script checks the GitHub record, not human judgment or code correctness.
It trusts the selected login and GitHub's summary. It cannot prove who controlled an
account or that a modified workflow ran meaningful tests. Inspect workflow changes separately.

After explicit integration authorization, use GitHub's protected merge flow.
For example, from a trusted checkout after rechecking the head and approvals:

```sh
gh pr merge PR_NUMBER --repo kerimala/multiplayer-agents --merge --match-head-commit FULL_HEAD_SHA
```

A GitHub required-review rule must enforce ongoing approval if the team wants automatic
merge after updates. The local report is a point-in-time check and cannot enforce rules
on other clients. Never pass an administrative bypass flag.
