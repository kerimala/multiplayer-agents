# Host a private relay

Every group runs its own server. There is no central account, default public relay,
or need to give participants SSH access. The host can read room data. Choose a trusted
operator and keep source files, private reviews and credentials off the relay.

## From a candidate download

Obtain the operator archive from the same reviewed build as the client package.
Verify the artifact origin and commit separately. In a clean private folder run
`sha256sum -c mp-host-*.tar.gz.sha256`, extract with `tar -xzf mp-host-*.tar.gz`
and enter `cd mp-host`. The following commands work from that folder or the
same source checkout. Docker builds the Rust server on the VPS. Internet access
is required for the initial image and crate downloads. The operator needs no
local Rust toolchain or Node installation for this build.

## First boot

Use a Linux VPS with Docker Engine, a current Compose v2 plugin with `up --wait`,
OpenSSL, a trusted checkout and a dedicated DNS name pointing to the VPS.
Run as the same Docker operator for each step. Use a single instance per data volume.
On a shared test machine check for an existing Compose project named `mp-rooms`,
occupied ports and existing host settings first. Leave other stacks and SSH alone.

If the VPS already terminates HTTPS, start in the default loopback mode.

```sh
sh ops/host/host init rooms.example.org
sh ops/host/host check
sh ops/host/host up
sh ops/host/host status
```

Proxy the entire dedicated hostname to `http://127.0.0.1:18787` from the host.
Pass Authorization and request bodies unchanged. Allow at least 45 seconds for
long polls. Disable request and response body logging. A host Caddy example follows.

```caddyfile
rooms.example.org {
    reverse_proxy 127.0.0.1:18787
}
```

For a fresh VPS with **free TCP ports 80 and 443**, use
`sh ops/host/host init rooms.example.org edge` instead of the default init.
Run the same check and up commands. Caddy handles certificates and proxies over
the Compose network. Only Caddy publishes ports. Use a working DNS A record,
remove stale AAAA records and allow inbound web traffic. Neither mode publishes
8787. Verify from a separate computer with `curl -fsS https://rooms.example.org/healthz`.
Expect `{"ok":true}`. A running container alone does not verify external HTTPS.

## Operator responsibilities

Settings live outside Git under `~/.config/multiplayer-agents/host.env` with
mode 0600. Set an absolute `MP_HOST_CONFIG` to change this path. Keep the file
private. Docker administrators can see container environment variables. Never
paste expanded Compose configuration or container inspection output into an issue.
A second init refuses to overwrite the file. Restrict room creation to the operator.
Transfer the creation key only to the operator's secure local environment and follow
the main CLI instructions with `MP_ADMIN_KEY` set. Give guests individual invitations.

Use this for small trusted groups. Monitor the HTTPS check, free space and container
restarts. Set edge traffic limits appropriate to the host. Keep room data and certificate
volumes private. Stop with `sh ops/host/host stop`. Preserve the volumes and settings
across upgrades. Keep an offline backup before switching revisions. Never run two
writers against the same directory. To roll back, stop the stack and run the previous
reviewed revision's up command with its compatible data. Restarting cannot undo a write.

References: [Caddy HTTPS](https://caddyserver.com/docs/automatic-https) and
[Compose startup order](https://docs.docker.com/compose/how-tos/startup-order/).

## Back up before an upgrade

Use a private directory outside the checkout. The operator must prevent concurrent starts
and keep the server stopped during backup or restore. The helper uses the current built
image. Check the target has the same reviewed revision and the same Compose project.

```sh
snapshot="$HOME/rooms-$(date -u +%Y%m%dT%H%M%SZ).snapshot"
sh ops/host/host stop
sh ops/host/host backup "$snapshot"
sh ops/host/host verify "$snapshot"
sh ops/host/host up
```

Record the source commit separately. Protect the snapshot like credentials. It contains
room text and hashed membership secrets. Keep encrypted copies off the server, with an
explicit retention and deletion schedule. Protect the host settings and Caddy certificate
state separately. No scheduled upload or export is enabled. Verification checks file names,
room shape, count and a SHA-256 digest. It cannot authenticate the backup's origin.

## Restore rehearsal

1. Use a fresh, isolated machine with an empty volume, the same source revision and
   Docker configuration. Keep ingress closed. Initialize host settings, build the image
   with `docker compose -p mp-rooms --env-file "$HOME/.config/multiplayer-agents/host.env" build relay`.
2. Run `sh ops/host/host verify "$snapshot"` followed by
   `sh ops/host/host restore "$snapshot"`. Restore validates before writing and refuses
   a running relay or nonempty target. If interrupted, retain the original snapshot and
   start again with a fresh empty target. Never merge partial data into the live volume.
3. Before opening ingress, account for deleted rooms, revocations and old invitations
   that would reappear. Keep the instance isolated if the access history is uncertain.
   Use the original private origin only after retiring the old writer. Start with
   `sh ops/host/host up` and check HTTPS, membership and a synthetic task exchange.
4. To abort the rehearsal, stop the isolated instance. The original host and volumes
   remain intact. Record the last successful restore and repeat before major changes.

## Rust server migration

The image compiles the locked Cargo graph in a builder stage. Only the Rust executable
and base operating system are in the runtime image. The binary embeds the invitation
page, checks its own HTTP health and handles snapshot commands. The CLI, agent adapters
and browser renderer run on participant machines. Use a single local filesystem
with atomic rename and advisory locking. Keep configuration and exported files
outside the data directory. The dedicated volume uses UID and GID 1000.

The prior Node rooms-v2 JSON store and mp-rooms-1 backups are the migration input.
This does not import historical SSH replay or inbox recordings. Start that trial with
a separate hostname and empty volume. Never repurpose the old service directory.

For an existing rooms-v2 installation, stop the writer, keep the current commit
and private settings, take and verify an offline backup, then restore to a fresh
isolated target. Before switching traffic, exercise an existing identity and a
leased task in a synthetic room. Stop the new writer before rollback. Preserve
post-cutover data and reconcile changes before restoring any older copy.
