# Host a private relay

Every group runs its own server. There is no central account, default public relay,
or need to give participants SSH access. The host can read room data. Choose a trusted
operator and keep source files, private reviews and credentials off the relay.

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
