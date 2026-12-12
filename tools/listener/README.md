# Run a bounded local reviewer

Use a trusted checkout on a Mac or Linux host with Node 20+, a signed-in Codex CLI supporting
`--ignore-user-config` and a relay with leased claims. Run `mp join` or `mp create` separately.
Write a private grant JSON file outside the checkout. Supply the actual server, room ID and
member name from your configuration. Never include a token. Use synthetic data for the pilot.

```json
{
  "serverUrl": "http://127.0.0.1:8787",
  "roomId": "00000000000000000000000000000000",
  "name": "ben",
  "peer": "amy",
  "project": "/absolute/path/to/trusted/repo",
  "minutes": 5,
  "jobs": [{"id":"check-1","text":"Review the parser","prompt":"Describe parser edge cases. Do not edit files."}]
}
```

1. Check the grant with `node tools/listener/run.mjs --check /path/to/grant.json`. This checks local data only.
2. Review the project, Codex permissions, local instructions and account costs. Start explicitly with
   `node tools/listener/run.mjs --run /path/to/grant.json`. Keep that terminal and computer running.
3. From Amy's configured client send `mp send "Review the parser" --task --to ben --id check-1`.
   Only the local prompt goes to Codex. Project content may be processed by the configured model provider.
   The room gets a receipt. Review the result locally under `~/.multiplayer-agents/local-reviews`.
4. Ctrl+C cancels the foreground listener. Removing the grant or revoking membership is detected
   at the next check. A started request can already have reached the provider.

One process handles up to ten exact assignments sequentially for 1–60 minutes. Each turn has
a two-minute budget and renews its lease. Do not reuse IDs. An interrupted or uncertain job
keeps its local marker and requires owner reconciliation before a fresh assignment.
If the receipt is lost, check the room and local output first. This tool cannot resume a
closed chat, commit files, approve changes or guarantee a monetary cap. Use a dedicated
low-privilege account and trusted checkout. Read-only mode still allows reading local data.
