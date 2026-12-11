# Share a demo recording over SSH

The operator runs the Rust demo on a Linux server. Each enrolled device can retrieve the latest successful recording. Workers run inside a one-shot service with a private network namespace and a writable state directory. No web service, repository credentials or AI provider credentials are needed on the server.

This is a read-only integration for **synthetic recordings**. It does not provide live rooms, submit jobs, grant terminal access or connect to a model. Keep the trusted [host protocol](../../docs/protocol.md) private.

## Retrieve a recording

Obtain the server address and Ed25519 host fingerprint directly from the operator. Send the operator only a dedicated public key. Keep your private key on your device. Verify the server fingerprint before accepting a new host key. Stop on any unexpected change.

```sh
# Replace HOST with the server name supplied by the operator.
ssh -T -o IdentitiesOnly=yes -o ForwardAgent=no -o ClearAllForwardings=yes \
  -o HostKeyAlgorithms=ssh-ed25519 -i ~/.ssh/multiplayer_view_ed25519 \
  mpviewer@HOST replay > demo.jsonl
```

Check the SSH exit status before opening the file. On a checkout containing the supervisor client, select **Open recording** or run the integration test.

```sh
DEMO_JSONL="$PWD/demo.jsonl" node --test clients/supervisor/replay.test.js
```

A successful run finishes six tasks. Both checks use `pages.v2` after the first attempt expires. The order of independent completions can vary. A recording alone does not establish who generated it.

## Provision a fresh host

These commands target Ubuntu with systemd and OpenSSH. Start from a patched server with an independently tested administrator account, key-only SSH and an inbound firewall. Keep the existing admin session open while verifying new access. Account and directory names below must be unused. If SSH uses an allowlist, include the viewer account in the approved login group. Never add the worker to it.

Build with `cargo build --locked --release` on a trusted Linux build machine. Transfer the binary, the service unit and both multiplayer-* scripts into an operator-owned staging directory. Compare SHA-256 digests on both machines. From that directory, run the following as administrator.

```sh
set -eu
test ! -e /var/lib/mpviewer
test ! -e /var/lib/multiplayer-demo
test ! -e /usr/local/bin/multiplayer
test ! -e /usr/local/libexec/multiplayer-replay-only
test ! -e /usr/local/libexec/multiplayer-run-demo
test ! -e /etc/systemd/system/multiplayer-demo.service
groupadd --system mpread
useradd --system --no-create-home --home-dir /nonexistent \
  --shell /usr/sbin/nologin --gid mpread mpdemo
install -d -o root -g root -m 0755 /usr/local/libexec
install -o root -g root -m 0755 multiplayer /usr/local/bin/multiplayer
install -o root -g root -m 0755 multiplayer-run-demo multiplayer-replay-only /usr/local/libexec/
install -o root -g root -m 0644 multiplayer-demo.service /etc/systemd/system/
systemd-analyze verify /etc/systemd/system/multiplayer-demo.service
systemctl daemon-reload
systemctl start multiplayer-demo.service
systemctl show multiplayer-demo.service -p Result -p ExecMainStatus
tail -1 /var/lib/multiplayer-demo/latest.jsonl

useradd --system --no-create-home --home-dir /var/lib/mpviewer \
  --shell /usr/local/libexec/multiplayer-replay-only --gid mpread mpviewer
install -d -o root -g root -m 0755 /var/lib/mpviewer /var/lib/mpviewer/.ssh
install -o root -g root -m 0644 /dev/null /var/lib/mpviewer/.ssh/authorized_keys
```

## Authorize one device

Verify the key fingerprint with its owner on a separate channel. Add one entry to the root-owned `/var/lib/mpviewer/.ssh/authorized_keys` file per approved device. Copy only the Ed25519 key type and base64 field into this template, then add an operator-chosen label.

```text
restrict,command="replay" ssh-ed25519 BASE64_PUBLIC_KEY device-label
```

Never paste key options supplied by another party. The SSH restriction disables forwarding and PTY allocation. The login shell independently checks the forced command and the original request, then reads a single fixed file. The viewer must have no sudo rights, write access to its home or membership in a privileged group. Each device has its own key even though all viewers share one read permission.

## Verify and operate

1. Check that `ssh -T mpviewer@HOST replay` returns JSON Lines and compare its SHA-256 with the server file. Use the same identity options as above.
2. Check that `ssh -T mpviewer@HOST id` and a request without a command both fail. The login shell returns 64 on a rejected request. Confirm the viewer key cannot log in as an administrator.
3. Refresh with `systemctl start multiplayer-demo.service`. The previous recording remains available until a successful run replaces it atomically. Use `journalctl -u multiplayer-demo.service` for failed runs.
4. To revoke access, remove that device's line, verify the key no longer connects and terminate any already active viewer sessions if necessary. Revocation cannot recall copies already downloaded.
5. To retire the service, revoke all keys, stop the unit, remove its unit file and reload systemd. Remove the login account before removing the restricted shell. Never replace that shell with an interactive shell.

See [OpenSSH key restrictions](https://man.openbsd.org/sshd.8#AUTHORIZED_KEYS_FILE_FORMAT) and [systemd execution settings](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html).
