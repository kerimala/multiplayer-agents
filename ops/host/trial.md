# Private VPS acceptance trial

Use this checklist on a test VPS controlled by the group. Each group supplies its own
DNS, VPS and permitted operators. No participant needs server login or the creation key.
Use synthetic work. Keep transcripts, credentials, config files, hostnames, invite URLs,
screenshots with room text and backups out of public issues.

## Operator preflight

- Record the reviewed commit and successful CI jobs. Ensure the source includes the
  Rust relay and packaged dashboard. During review, use an integrated checkout or
  candidate built from that commit. Do not mix the GitHub default branch with a draft.
- Confirm a spare HTTPS name, the current proxy and a free loopback port. Check
  that the project name and settings path are unused. Preserve existing SSH services.
  Follow [first boot](README.md) using the existing proxy on a shared VPS.
- Verify `curl -fsS https://rooms.example.org/healthz` from each client after
  substituting the chosen hostname. Confirm certificate validation works without
  bypasses. A failed check blocks public routing of invitations.

## Two computers

1. On both clients, install the same reviewed package with
   `npm install -g /absolute/path/to/the-reviewed-client.tgz`. Use a clean test
   account on each machine so the trial cannot overwrite a personal room configuration
   or existing MCP registration. Confirm `mp --help` lists connect, setup, board and doctor.
2. On the operator's client only, provide MP_ADMIN_KEY privately for the creation
   command. Use the actual host, run `mp create https://rooms.example.org --name alex`,
   then remove the key from the shell environment. Share the single-use HTTPS link
   privately with the second person. Configure the owner with `mp setup codex` or
   `mp setup claude` from the intended project.
3. On the guest computer open the guide. Run `mp connect --name sam codex` or
   choose claude. Paste the invitation at the hidden prompt. Reopen each agent and
   call room_status. Run `mp doctor` on both computers. It checks room membership only.
4. Open `mp board` on the owner computer. Have the first agent send one harmless
   task to sam. Have the guest agent read, claim and reply. Confirm the board and
   owner CLI see the same reply and the board leaves the CLI cursor alone.
5. Stop the test relay, create and verify a private snapshot, and restart on the same
   volume. Confirm the original participants can still read the reply. Rehearse a
   [separate restore](README.md#restore-rehearsal) before using real work.
6. Revoke the guest with `mp revoke sam`. Verify the guest's doctor and next read
   fail. A guest board should stop on its next successful contact with the server.
   Close any open pages on both machines. Keep revoked identities out of restored data.

## Decision record

Record only the build SHA, OS and client versions, pass or fail per step, observed
handoff time, and any redacted failure category. Stop rollout on an unexpected grant,
missing result, duplicate task, failed restore, or leaked credential. Remove the trial
proxy route, stop the dedicated stack and preserve private data for investigation.
Passing this trial covers supervised collaboration. Unattended execution, code review
quality and spending limits need separate evaluation.
