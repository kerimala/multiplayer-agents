"""Collect three verified CI packages from one reviewed main commit. Never publish."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import re
import stat
import subprocess
from zipfile import ZipFile

REPO = "kerimala/multiplayer-agents"
TARGETS = {
    "multiplayer-preview-Linux-X64": "linux-x86_64",
    "multiplayer-preview-macOS-ARM64": "macos-arm64",
    "multiplayer-preview-Windows-X64": "windows-x86_64",
}


def api(path):
    return subprocess.check_output(["gh", "api", f"repos/{REPO}/actions/{path}"], timeout=90)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def read_archive(raw):
    with ZipFile(io.BytesIO(raw)) as z:
        info = z.infolist()
        require(len(info) <= 256 and sum(i.file_size for i in info) <= 64 * 1024**2, "Archive too large")
        require(len(set(z.namelist())) == len(info), "Duplicate archive entry")
        for entry in info:
            name = entry.filename
            require(re.fullmatch(r"[a-zA-Z0-9._/-]+", name) and
                    all(p not in ("", ".", "..") for p in name.split("/")) and
                    not stat.S_ISLNK(entry.external_attr >> 16), "Unexpected archive entry")
        return {i.filename: z.read(i) for i in info}


def check_pair(files, name):
    expected = f"{sha(files[name])}  {name}\n".encode("ascii")
    require(files.get(name + ".sha256") == expected, f"Bad checksum for {name}")


def verify_bundle(raw, artifact):
    require("sha256:" + sha(raw) == artifact["digest"], "CI artifact digest mismatch")
    files = read_archive(raw)
    target = TARGETS[artifact["name"]]
    pattern = r"multiplayer-([0-9]+\.[0-9]+\.[0-9]+)-preview-" + re.escape(target) + r"\.zip"
    names = [name for name in files if re.fullmatch(pattern, name)]
    require(len(names) == 1 and len(files) == 4, "Expected one native ZIP and one supervisor with checksums")
    name = names[0]
    for item in (name, "Supervisor.html"):
        check_pair(files, item)
    bundle = read_archive(files[name])
    prefix = name[:-4] + "/"
    require(all(key.startswith(prefix) for key in bundle), "Unexpected package root")
    executable = "multiplayer.exe" if target.startswith("windows") else "multiplayer"
    for entry in (executable, "LICENSE", "START-HERE.txt", "demo.jsonl", "examples/site.json"):
        require(bundle.get(prefix + entry), f"Missing {entry}")
    require(bundle.get(prefix + "Supervisor.html") == files["Supervisor.html"], "Supervisor mismatch")
    return files, re.fullmatch(pattern, name)[1]


def collect(run_id, revision, dest, fetch=api):
    require(re.fullmatch("[a-f0-9]{40}", revision), "Supply the full reviewed commit ID")
    run = json.loads(fetch(f"runs/{run_id}"))
    require(run["repository"]["full_name"] == REPO and run["id"] == run_id and
            run["event"] == "push" and run["head_branch"] == "main" and
            run["head_sha"] == revision and run["path"] == ".github/workflows/ci.yml" and
            run["status"] == "completed" and run["conclusion"] == "success",
            "Expected successful main CI at the reviewed revision")
    listing = json.loads(fetch(f"runs/{run_id}/artifacts"))
    artifacts = listing["artifacts"]
    require(listing["total_count"] == len(artifacts) == len(TARGETS) and
            {a["name"] for a in artifacts} == set(TARGETS), "Incomplete or ambiguous target set")
    output, versions = {}, set()
    for artifact in artifacts:
        require(not artifact["expired"] and artifact["size_in_bytes"] <= 32 * 1024**2,
                "Invalid or expired artifact")
        files, version = verify_bundle(fetch(f"artifacts/{int(artifact['id'])}/zip"), artifact)
        versions.add(version)
        # Task completion order can vary. Choose one entire standalone pair.
        for name, data in files.items():
            if name.startswith("Supervisor.") and TARGETS[artifact["name"]] != "linux-x86_64":
                continue
            output[name] = data
    require(len(versions) == 1 and len(output) == 8, "Mixed release versions or assets")
    dest.mkdir(parents=True, exist_ok=False)
    for name, data in output.items():
        (dest / name).write_bytes(data)
    print(f"Verified eight files from {revision} in {dest}. Review only. Nothing published.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run_id", type=int)
    parser.add_argument("revision")
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    collect(args.run_id, args.revision, args.destination)
