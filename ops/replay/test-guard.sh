#!/bin/sh
# Exercise the exact login-shell argument checks without a server or a real key.
set -eu
cd "$(dirname "$0")"
deny() {
    original=$1
    shift
    code=0
    output=$(SSH_ORIGINAL_COMMAND="$original" ./multiplayer-replay-only "$@" 2>/dev/null) || code=$?
    if [ "$code" -ne 64 ] || [ -n "$output" ]; then
        echo 'A non-replay request did not fail closed.' >&2
        exit 1
    fi
}
deny '' -c replay
deny id -c replay
deny replay
deny replay -c id
deny replay -c replay extra
deny 'replay other' -c replay
deny 'replay; id' -c replay
deny 'internal-sftp' -c replay
echo 'Viewer guard passed.'
