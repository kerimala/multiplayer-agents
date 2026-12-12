#!/bin/sh
# Only run in the disposable GitHub runner. Never reuse live project volumes.
set -eu
test "${GITHUB_ACTIONS:-}" = true
test "${RUNNER_ENVIRONMENT:-}" = github-hosted
export MP_HOST_CONFIG="$RUNNER_TEMP/rooms.env" MP_BIND=127.0.0.1
node tools/candidate/build.mjs
dir="$PWD/dist/$GITHUB_SHA"
(cd "$dir" && sha256sum -c ./*.sha256)
tar -xzf "$dir"/mp-host-*.tar.gz -C "$RUNNER_TEMP"
source_root=$PWD
cd "$RUNNER_TEMP/mp-host"
sh ops/host/host init localhost edge
test "$(stat -c %a "$MP_HOST_CONFIG")" = 600
if sh ops/host/host init localhost edge; then exit 1; fi
sh ops/host/host check
sh ops/host/host up
dc() { docker compose -p mp-rooms --env-file "$MP_HOST_CONFIG" -f compose.yaml -f ops/host/edge.yaml "$@"; }
test "$(dc exec -T relay mp-relay --version)" = "$(node -p "require('$source_root/package.json').version")"
for i in $(seq 1 30); do
  if dc cp edge:/data/caddy/pki/authorities/local/root.crt "$RUNNER_TEMP/ca.pem" >/dev/null 2>&1; then break; fi
  sleep 1
done
export NODE_EXTRA_CA_CERTS="$RUNNER_TEMP/ca.pem"
curl --fail --retry 5 --retry-connrefused --cacert "$NODE_EXTRA_CA_CERTS" https://localhost/healthz
test "$(docker inspect --format '{{len .HostConfig.PortBindings}}' "$(dc ps -q relay)")" = 0
node "$source_root/ops/host/probe.mjs" create
snapshot=$RUNNER_TEMP/rooms.snapshot
if sh ops/host/host backup "$snapshot"; then exit 1; fi
dc stop relay
sh ops/host/host backup "$snapshot"
sh ops/host/host verify "$snapshot"
if sh ops/host/host restore "$snapshot"; then exit 1; fi
# Use a fresh, isolated data volume for a round trip before testing the original.
volume=$(docker volume create)
fresh() {
  dc run --rm --no-deps -T -v "$volume:/data" relay "$1"
}
fresh restore < "$snapshot"
fresh backup > "$snapshot.copy"
cmp "$snapshot" "$snapshot.copy"
dc up -d --force-recreate --wait relay
node "$source_root/ops/host/probe.mjs" verify
sh ops/host/host stop
export MP_HOST_CONFIG="$RUNNER_TEMP/loopback.env"
sh ops/host/host init localhost loopback
sh ops/host/host check
sh ops/host/host up
curl -fsS http://127.0.0.1:18787/healthz
sh ops/host/host stop
