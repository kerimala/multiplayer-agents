"""Run both shipped clients against a fresh Unix broker without network access."""
import hashlib
import json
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
MAX_REPLY = 2 * 1024 * 1024


def request(actor, command, path="room.sock"):
    with socket.socket(socket.AF_UNIX) as sock:
        sock.settimeout(15)
        sock.connect(str(path))
        return roundtrip(sock, actor, command)


def roundtrip(sock, actor, command):
    # The newline completes the request. The broker may already have closed
    # after replying, so go straight to reading the queued bytes.
    sock.sendall(f"{actor} {command}\n".encode("ascii"))
    with sock.makefile("rb") as stream:
        reply = stream.read(MAX_REPLY + 1)
    if len(reply) > MAX_REPLY or not reply.endswith(b"\n"):
        raise RuntimeError("incomplete broker reply")
    return reply


def check_fast_reply(folder):
    # Force the macOS race deterministically, without relying on scheduling.
    class DelayedSender(socket.socket):
        def sendall(self, data):
            super().sendall(data)
            with server.accept()[0] as peer:
                peer.settimeout(3)
                with peer.makefile("rb") as stream:
                    if stream.readline() != b"runtime status\n":
                        raise RuntimeError("unexpected request")
                peer.sendall(b'{"kind":"status"}\n')

    with socket.socket(socket.AF_UNIX) as server, DelayedSender(socket.AF_UNIX) as client:
        server.bind(str(folder / "fast.sock"))
        server.listen()
        client.settimeout(3)
        client.connect(server.getsockname())
        if roundtrip(client, "runtime", "status") != b'{"kind":"status"}\n':
            raise RuntimeError("lost reply after broker closed")
    print("PASS · A fast broker can reply and close before the client starts reading.")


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
        if command == "inbox":
            line = sys.stdin.readline().rstrip("\n")
            response = request(actor, line, "inbox.sock")
            if os.environ.get("TEST_WORKER") and json.loads(line)["op"] == "reply":
                with Path("submissions").open("a") as calls:
                    print(json.loads(line)["id"], file=calls)
                if json.loads(line)["id"] == "proposal":
                    raise SystemExit(255)  # Lost after commit. Restart before reconciliation.
            return response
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


def check_inbox(folder):
    node = shutil.which("node")

    def exchange(actor, *args, text=None):
        output = subprocess.run(
            [node, ROOT / "clients/room/inbox.mjs", *args], input=text, text=True,
            env={"PATH": str(folder), "HOME": str(folder), "TMPDIR": str(folder),
                 "MP_HOST": "local.invalid", "TEST_ACTOR": actor, "TEST_PYTHON": sys.executable,
                 "TEST_DRIVER": str(Path(__file__).resolve())},
            cwd=folder, stdout=subprocess.PIPE, timeout=15, check=True)
        return json.loads(output.stdout)

    with ThreadPoolExecutor(max_workers=1) as pool:
        first = exchange("supervisor", "list")
        if first["items"]:
            raise RuntimeError("fresh inbox is not empty")
        waiting = pool.submit(exchange, "supervisor", "wait", str(first["cursor"]))
        exchange("runtime", "send", "review", "supervisor", text="Check the example")
        if waiting.result()["items"][0]["id"] != "review":
            raise RuntimeError("no correlated handoff")
        exchange("supervisor", "claim", "review")
        exchange("runtime", "idea", "demo", text="One click demo")
        exchange("supervisor", "reply", "review", text="Verified")
        snapshot = exchange("runtime", "list")
        answered, queued = snapshot["items"]
        if answered["reply"] != "Verified" or queued["owner"] is not None or queued["id"] != "demo":
            raise RuntimeError("an incoming idea disrupted the handoff")
        print("PASS · Addressed request, claim and reply with a new idea queued during the task.")
    if "--worker" in sys.argv:
        check_worker(folder, exchange)


def check_worker(folder, exchange):
    # Stage only known source files. Never read or copy the checkout's enrollment.
    client = folder / "clients/room"
    worker = client / "worker"
    worker.mkdir(parents=True)
    for name in ("worker.mjs", "connection.mjs", "ssh.mjs", "proof.mjs"):
        shutil.copyfile(ROOT / "clients/room" / name, client / name)
    for name in ("adapter.mjs", "codex.mjs", "journal.mjs", "listen.mjs", "validate.mjs", "check.mjs"):
        shutil.copyfile(ROOT / "clients/room/worker" / name, worker / name)
    (worker / "node_modules").symlink_to(ROOT / "clients/room/worker/node_modules", target_is_directory=True)
    (client.parent / "supervisor").mkdir()
    shutil.copyfile(ROOT / "clients/supervisor/replay.js", client.parent / "supervisor/replay.js")
    (folder / "docs/fixtures").mkdir(parents=True)
    for name in ("room.jsonl", "room-source.jsonl"):
        shutil.copyfile(FIXTURES / name, folder / "docs/fixtures" / name)
    (folder / ".ssh").mkdir()
    (folder / ".ssh/test.pub").write_text("ssh-ed25519 dGVzdA==\n")
    (client / "room.invite").write_text(json.dumps({
        "host": "local.invalid", "server": "AAAAC3NzaC1lZDI1NTE5AAAAI" + "A" * 43,
        "device": hashlib.sha256(b"test").hexdigest(),
    }))
    # Substitute only generation. The real listener, verification, SSH shim,
    # journal and broker run in separate processes. Block until the idea arrives.
    (worker / "propose.py").write_text(r'''
import json, os, sys, time
from pathlib import Path
assert "TEST_WORKER" not in os.environ and os.environ["HF_HUB_OFFLINE"] == "1"
root = Path(sys.argv[1])
source = json.load(sys.stdin)["source"]
(root / "started").touch(exist_ok=False)
while not (root / "continue").exists():
    time.sleep(0.02)
print(json.dumps(source + "\nexport const isDigest = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);\n"))
''')
    env = {"PATH": str(folder), "HOME": str(folder), "TMPDIR": str(folder),
           "TEST_ACTOR": "supervisor", "TEST_PYTHON": sys.executable, "TEST_WORKER": "1",
           "TEST_DRIVER": str(Path(__file__).resolve())}
    cli = [shutil.which("node"), client / "worker.mjs"]
    start = [*cli, "start", "runtime", "--ideas", "--jobs", "2", "--minutes", "2",
             "--file", "clients/room/worker/validate.mjs", "--cases", ROOT / "examples/worker-cases.json",
             "--python", sys.executable, "--model", folder]
    exchange("runtime", "send", "proposal", "supervisor", text="mp:propose Add the digest helper")
    with subprocess.Popen(start, cwd=folder, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          text=True) as listener:
        try:
            deadline = time.monotonic() + 15
            while not (folder / "started").exists():
                if listener.poll() is not None or time.monotonic() >= deadline:
                    raise RuntimeError("local proposal did not start")
                time.sleep(0.02)
            exchange("runtime", "idea", "second", text="mp:check")
            active, pending = exchange("runtime", "list")["items"][-2:]
            if active["owner"] != "supervisor" or active["reply"] or pending["owner"]:
                raise RuntimeError("unexpected ownership during proposal")
            (folder / "continue").touch()
            # The shim drops the first acknowledgement. Crash with a durable outbox.
            for line in listener.stdout:
                if json.loads(line)["event"] == "reconnecting":
                    break
            else:
                raise RuntimeError("no lost receipt")
        finally:
            (folder / "continue").touch()
            listener.kill()

    def control(*args):
        return subprocess.check_output([*cli, *args], env=env, cwd=folder, text=True, timeout=20)

    control("run")
    state = json.loads(control("status"))
    first, second = exchange("runtime", "list")["items"][-2:]
    proposal = Path(control("export", "proposal").strip()).read_bytes()
    if (state["spent"] != 2 or state["listening"] or not first["reply"].endswith(hashlib.sha256(proposal).hexdigest())
            or not second["reply"].endswith(hashlib.sha256((FIXTURES / "room.jsonl").read_bytes()).hexdigest())
            or (folder / "submissions").read_text().splitlines() != ["proposal", "second"]):
        raise RuntimeError("recovery duplicated work or lost a result")
    control("revoke")
    print("PASS · Worker recovered a lost reply after restart and handled the mid-task idea exactly once.")


def main(drops):
    binary = ROOT / "target/debug/multiplayer-room"
    # Keep the absolute socket name below the Unix limit even on macOS runners.
    with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
        folder = Path(tmp).resolve()
        if not drops:
            check_fast_reply(folder)
        with subprocess.Popen([binary, "serve", ROOT / "examples/room.json", "room.sock"], cwd=folder) as host:
            try:
                deadline = time.monotonic() + 5
                while not (folder / "room.sock").is_socket():
                    if host.poll() is not None or time.monotonic() >= deadline:
                        raise RuntimeError("room did not start")
                    time.sleep(0.02)
                exercise(folder, drops)
                if not drops:
                    with subprocess.Popen([binary, "inbox", ROOT / "examples/room.json", "inbox.sock", folder],
                                          cwd=folder) as inbox:
                        try:
                            check_inbox(folder)
                        finally:
                            inbox.terminate()
            finally:
                host.terminate()


if __name__ == "__main__":
    if sys.argv[1:2] == ["--transport"]:
        sys.stdout.buffer.write(transport(sys.argv[2:]))
    else:
        main(drops=False)
        main(drops=True)
