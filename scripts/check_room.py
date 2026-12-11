"""Run both shipped clients against a fresh Unix broker without network access."""
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "docs/fixtures"


def request(actor, command, path="room.sock"):
    with socket.socket(socket.AF_UNIX) as sock:
        sock.settimeout(15)
        sock.connect(str(path))
        sock.sendall(f"{actor} {command}\n".encode("ascii"))
        sock.shutdown(socket.SHUT_WR)
        with sock.makefile("rb") as stream:
            return stream.read()


def transport(args):
    # The test supplies each identity independently of the client's request.
    actor = os.environ["TEST_ACTOR"]
    flag, account, host, command = args[-4:]
    if flag != "-l" or host != "local.invalid" or actor not in ("runtime", "supervisor"):
        raise ValueError("unexpected client destination")
    if os.environ.get("TEST_DROPS") == "1":
        # Count wire operations, including requests the broker never sees.
        op = command.split()[0]
        task = command.split()[2] if op == "complete" else None
        with Path(actor + ".calls").open("a") as calls:
            print(op + " " + task if task else op, file=calls)
        if task:
            marker = Path("drop-" + task)
            if not marker.exists():
                marker.touch()
                if task in ("fingerprint", "compare"):
                    request(actor, command)  # Lose the acknowledgement after commit.
                # The check-replay report instead gets lost before delivery.
                raise SystemExit(255)
    if account == "mpviewer" and command == "replay":
        return Path("source.jsonl").read_bytes()
    if account == "mpjoin":
        return request(actor, command)
    raise ValueError("unexpected test request")


def exercise(folder, drops):
    node = shutil.which("node")
    if not node:
        raise RuntimeError("Node 20+ is required")
    # Only the temporary transport is on the client PATH. No fallback to SSH,
    # credentials, invitation or network host is needed to exercise join.mjs.
    shim = folder / "ssh"
    shim.write_text('#!/bin/sh\nexec "$TEST_PYTHON" "$TEST_DRIVER" --transport "$@"\n')
    shim.chmod(0o700)
    source = folder / "source.jsonl"
    shutil.copyfile(FIXTURES / "room-source.jsonl", source)

    def join(actor, expected, success=True):
        result = subprocess.run(
            [node, ROOT / "clients/room/join.mjs", "local.invalid"],
            cwd=folder, timeout=30, stdin=subprocess.DEVNULL,
            env={"PATH": str(folder), "HOME": str(folder), "TMPDIR": str(folder),
                 "TEST_ACTOR": actor, "TEST_PYTHON": sys.executable, "TEST_DRIVER": str(Path(__file__).resolve()),
                 "TEST_DROPS": "1" if drops else "0"},
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
        )
        if (result.returncode == 0) != success or expected not in result.stdout:
            raise RuntimeError(f"{actor} returned {result.returncode}\n{result.stdout}")
        print(f"{actor} · {result.stdout.strip().splitlines()[-1]}")

    with ThreadPoolExecutor(max_workers=2) as pool:
        runs = [pool.submit(join, role, "Room completed. Both checks agreed. 8 events verified.")
                for role in ("runtime", "supervisor")]
        for run in runs:
            run.result()

    if drops:
        for actor, reports in (("runtime", ["complete fingerprint", "complete compare"]),
                               ("supervisor", ["complete check-replay"] * 2)):
            calls = (folder / (actor + ".calls")).read_text().splitlines()
            if [c for c in calls if c.startswith("complete ")] != reports or calls.count("replay") != len(set(reports)):
                raise RuntimeError(f"unexpected repeated or missing work for {actor}: {calls}")
        print("PASS · Only the undelivered report was retried. Each assignment ran once.")
    join("runtime", "Existing run verified.")
    source.write_bytes(source.read_bytes() + b"\n")
    join("supervisor", "Room history does not match", success=False)
    if request("runtime", "events", folder / "room.sock") != (FIXTURES / "room.jsonl").read_bytes():
        raise RuntimeError("room history diverged from the two-device recording")
    print("PASS · Both clients finished, reconnect preserved the trace and changed bytes were rejected.")


def main(drops):
    binary = ROOT / "target/debug/multiplayer-room"
    # Keep the absolute socket name below the Unix limit even on macOS runners.
    with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
        folder = Path(tmp).resolve()
        with subprocess.Popen([binary, "serve", ROOT / "examples/room.json", "room.sock"], cwd=folder) as host:
            try:
                deadline = time.monotonic() + 5
                while not (folder / "room.sock").is_socket():
                    if host.poll() is not None or time.monotonic() >= deadline:
                        raise RuntimeError("room did not start")
                    time.sleep(0.02)
                exercise(folder, drops)
            finally:
                host.terminate()


if __name__ == "__main__":
    if sys.argv[1:2] == ["--transport"]:
        sys.stdout.buffer.write(transport(sys.argv[2:]))
    else:
        main(drops=False)
        main(drops=True)
