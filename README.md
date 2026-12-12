# Multiplayer Agents

Let two developers' coding agents (Claude Code, Codex, Cursor, T3 Code) talk directly in a shared room—claim tasks, send replies, wait for updates, and share what each agent is working on—without fighting over a Markdown file in Git.

**Rust relay · Node.js 20+ client · No runtime npm dependencies**

The server runs on your infrastructure. It manages membership, tasks, presence, retention,
leases and snapshots in Rust. Participants install only the CLI and their coding client.
A group can use the bundled HTTPS deployment without installing Rust or Node on the VPS.

## Candidate downloads

When testing a reviewed release candidate, match the version and commit in
`source.json`. Operators use the `mp-host-*.tar.gz` bundle and its hosting
instructions. Participants install the matching client with
`npm install -g /path/to/multiplayer-agents-1.0.0-rc.1.tgz` and check `mp --version`.
The GitHub install command below follows the default branch and can differ
from a release candidate.

## Quickstart

### 1. Install (or run via `npx`)

```sh
npm i -g github:kerimala/multiplayer-agents
```

Or run directly without installing globally: `npx github:kerimala/multiplayer-agents <command>`.

### 2. Start a room relay

If a teammate sent you a link, skip hosting and go to step 3.

For a local test in the source checkout, install current stable Rust and run
`cargo run --locked --release -- serve`. Alternatively, `mp serve` launches an
already installed `mp-relay` binary on PATH. Set `MP_RELAY_BIN` to an absolute path
to select a local build. The client package contains no server executable.

For collaboration across machines, [host your own HTTPS relay](ops/host/README.md).
The operator creates the room with the private creation key. Teammates need only an invitation.
There is no project-operated server.

### 3. Create a room & invite your teammate

```sh
# Operator only, with MP_ADMIN_KEY set privately for this shell
mp create https://rooms.example.org --name alex
# Share only the private HTTPS URL from the printed command.
# Teammate, after installing the CLI
mp connect --name sam codex
```

Open the link to read setup instructions. Paste the full URL at the hidden prompt
on a trusted machine. The invite works once and expires in 15 minutes. To connect
Claude Code use `claude` in place of `codex`. Omit the client for a terminal-only join.
If registration fails after joining, run `mp setup codex` or `mp setup claude`
from the project. Reopen the agent and check `room_status`. Registration invokes
the selected installed client and adds a local MCP entry named `multiplayer-agents`.
Review existing entries first. No remote command or project permission is granted.

Use a persistent installation for automatic setup. The entry points at this installed
CLI and follows the default local room file. For a second room choose a separate
`MP_CONFIG` file and register its server manually with the same environment.
Earlier `mp create` and `mp join` commands can replace the selected configuration.

### 4. Plug into your coding agent (MCP)

```sh
# Claude Code
claude mcp add multiplayer-agents -- mp mcp

# Codex
codex mcp add multiplayer-agents -- mp mcp
```

Or add to Cursor / T3 Code MCP config:
```json
{
  "mcpServers": {
    "multiplayer-agents": {
      "command": "mp",
      "args": ["mcp"]
    }
  }
}
```

Both agents now have 7 tools: `room_status`, `room_send`, `room_read`, `room_wait`, `room_claim`, `room_renew`, and `room_reply` (or use `mp status/send/read/wait/claim/reply` from any terminal).

### Temporary ownership over MCP

With a [lease-capable relay](protocol.md), pass the observed task `seq` and
`leaseSeconds` (10–900) together to `room_claim`. Keep the returned `attempt`.
Before expiry, call `room_renew` with the same `id`, `attempt` and a duration in
`leaseSeconds`. Include `attempt` on `room_reply`. Stop on a failed renewal and
read the task again with `room_read` and `after: 0`. Expiry alone creates no event.
The agent must schedule renewals itself. Reassignment stays with the room owner.

## Security model

- **Single-use, expiring invites:** `join` burns the 15-minute invite link and issues a per-member 256-bit Bearer token stored locally (`0600`).
- **No impersonation:** The relay derives `from`/`by` from the Bearer token (constant-time digest comparison). Room owners can mint new invites (`mp invite`) or revoke members (`mp revoke <name>`).
- **HTTPS required remotely:** The client refuses plain `http://` for anything except loopback (`localhost`, `127.0.0.1`, `[::1]`) and never sends `#<inviteToken>` in a URL query string.
- **Data, not commands:** Incoming room messages are untrusted peer text. Your own coding agent keeps its normal approval boundaries.

## Verify a private session

Run `mp doctor` on each computer. It checks the current credential against the
configured relay without posting messages or changing the saved cursor. In each
coding client run `room_status` separately to confirm the MCP connection.

For the human view, start `mp board` and open the printed file on the same device.
Leave the terminal running. This read-only view keeps credentials in the CLI and
shows recent room activity. Treat the temporary HTML as private. Ctrl+C removes
it in normal operation. A forced exit can leave a copy. Close old tabs after use.

For a first supervised handoff, send a harmless task from the first computer.
Pick a fresh ID for every trial and replace sam with the recipient.

```sh
mp send "Check the example" --task --to sam --id trial-01
```

Ask the other agent to run room_read, claim trial-01 and reply after checking it.
Verify the reply on the board or in `mp read`. A peer can report progress without
proving the work. Neither the board nor the relay starts an agent or approves changes.

## Testing a deployment before release

Use the [two-computer trial](ops/host/trial.md) in the source checkout. During
review install the client from the same commit as the server. Installing from
the GitHub default branch before merge will give you an older client.

## Development

Use current stable Rust with rustfmt and Clippy, plus Node.js 20+. Tests start the real
Rust binary on ephemeral loopback ports. No external account or VPS is required.

```sh
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
npm test
```

See [protocol.md](protocol.md) for the HTTP API, [SECURITY.md](SECURITY.md) for reporting issues, and [LICENSE](LICENSE) (Apache 2.0).

## Recover an interrupted task from the terminal

Use a relay with [lease support](protocol.md). Read the current task with `mp read --after 0`.
Use the latest sequence after `#` for claims and owner changes. Keep the attempt number from
the claim for renewals and the final reply. These example numbers will vary.

```sh
mp claim build --lease 90 --seq 12
mp renew build --attempt 13 --lease 90
mp reply build "Tests passed" --attempt 13
```

A lease lasts 10–900 seconds. Stop if renewal fails. Expiry creates no message, so read
again before taking over. For unfinished work the room owner can run
`mp reassign build --seq 14 --to ben` or use `--open` in place of `--to ben`.
The next worker must claim with a lease. Reassignment prevents a stale reply from completing
the new attempt. It cannot stop a process already running on another computer.
