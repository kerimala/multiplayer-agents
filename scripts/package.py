"""Build and smoke-test local preview assets from a native Rust release binary."""
import argparse
import base64
import hashlib
import json
import os
import platform
import re
import stat
import subprocess
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CLIENT = ROOT / "clients/supervisor"


def execute(*command, **kwargs):
    return subprocess.run(command, check=True, timeout=60, stdout=subprocess.PIPE,
                          cwd=ROOT, **kwargs).stdout


def csp_hash(text):
    digest = hashlib.sha256(text.encode("utf-8")).digest()
    return "'sha256-" + base64.b64encode(digest).decode("ascii") + "'"


def replace_once(text, old, new):
    if text.count(old) != 1:
        raise ValueError(f"Supervisor template changed at {old!r}")
    return text.replace(old, new)


def standalone(recording):
    """Inline only reviewed assets and a freshly generated synthetic demo."""
    page = (CLIENT / "index.html").read_text(encoding="utf-8")
    css = (CLIENT / "style.css").read_text(encoding="utf-8")
    js = []
    for name in ("replay.js", "view.js"):
        script = (CLIENT / name).read_text(encoding="utf-8")
        if "</script" in script.lower():
            raise ValueError("Script contains an HTML end tag")
        js.append(script)
        page = replace_once(page, f'<script defer src="{name}"></script>', "")
    page = replace_once(page, '<link rel="stylesheet" href="style.css">', f"<style>{css}</style>")
    page = replace_once(page, "style-src 'self'", "style-src " + csp_hash(css))
    page = replace_once(page, "script-src 'self'", "script-src " + " ".join(map(csp_hash, js)))
    # JSON strings must remain data even when a value contains an HTML closing tag.
    sample = "\n".join(json.dumps(json.loads(line), separators=(",", ":")).replace("<", r"\u003c")
                       for line in recording.splitlines())
    start = page.index('id="sample">') + len('id="sample">')
    page = page[:start] + "\n" + sample + "\n" + page[page.index("</script>", start):]
    return replace_once(page, "</body>", "".join(f"<script>{s}</script>" for s in js) + "</body>")


def validate_demo(binary, folder):
    demo = execute(binary, "demo", "--jsonl")
    path = folder / "demo.jsonl"
    path.write_bytes(demo)
    execute("node", "--test", "clients/supervisor/replay.test.js",
            env={**os.environ, "DEMO_JSONL": str(path)})
    return demo


def notices():
    metadata = json.loads(execute("cargo", "metadata", "--offline", "--locked", "--format-version=1"))
    files = {}
    for package in metadata["packages"]:
        if not package["source"]:
            continue
        name = package["name"] + "-" + package["version"]
        folder = Path(package["manifest_path"]).parent
        licenses = [f for f in folder.iterdir() if f.name.startswith(("LICENSE", "COPYING", "NOTICE")) and f.is_file()]
        if not licenses:
            raise ValueError(f"Missing dependency notices for {name}")
        for license_file in licenses:
            files[f"licenses/{name}/{license_file.name}"] = license_file.read_bytes()
    return files


def build(binary, dest):
    version = execute(binary, "--version").decode().strip()
    if not re.fullmatch(r"multiplayer [0-9]+\.[0-9]+\.[0-9]+", version):
        raise ValueError("Unrecognized CLI version")
    system = platform.system().lower().replace("darwin", "macos")
    cpu = platform.machine().lower().replace("amd64", "x86_64").replace("aarch64", "arm64")
    name = f"multiplayer-{version.split()[1]}-preview-{system}-{cpu}"
    dest.mkdir(parents=True, exist_ok=True)
    artifact = dest / (name + ".zip")
    executable = "multiplayer.exe" if os.name == "nt" else "multiplayer"
    if binary.name != executable:
        raise ValueError(f"Expected {executable}")
    with tempfile.TemporaryDirectory() as work:
        folder = Path(work)
        demo = validate_demo(binary, folder)
        html = standalone(demo.decode("utf-8")).encode("utf-8")
        files = {
            **notices(),
            executable: binary.read_bytes(),
            "Supervisor.html": html,
            "demo.jsonl": demo,
            "START-HERE.txt": (ROOT / "docs/START-HERE.txt").read_bytes(),
            "LICENSE": (ROOT / "LICENSE").read_bytes(),
            "examples/site.json": (ROOT / "examples/site.json").read_bytes(),
            "examples/commands.jsonl": (ROOT / "examples/commands.jsonl").read_bytes(),
            "docs/protocol.md": (ROOT / "docs/protocol.md").read_bytes(),
            "docs/fixtures/events.jsonl": (ROOT / "docs/fixtures/events.jsonl").read_bytes(),
            "docs/threat-model.md": (ROOT / "docs/threat-model.md").read_bytes(),
            "SECURITY.md": (ROOT / "SECURITY.md").read_bytes(),
        }
        candidate = folder / "candidate.zip"
        with zipfile.ZipFile(candidate, "w", compression=zipfile.ZIP_DEFLATED) as z:
            for path, data in files.items():
                entry = zipfile.ZipInfo(name + "/" + path)
                entry.create_system = 3
                entry.external_attr = (stat.S_IFREG | (0o755 if path == executable else 0o644)) << 16
                z.writestr(entry, data, compress_type=zipfile.ZIP_DEFLATED)
        with zipfile.ZipFile(candidate) as z:
            if z.testzip() is not None or len(z.namelist()) != len(files):
                raise ValueError("Bad preview archive")
            z.extractall(folder)
        extracted = folder / name
        for path, data in files.items():
            if (extracted / path).read_bytes() != data:
                raise ValueError(f"Roundtrip mismatch for {path}")
        cli = extracted / executable
        cli.chmod(0o755)
        execute(cli, "check", extracted / "examples/site.json")
        validate_demo(cli, folder)
        # Expose only the two reviewed outputs and their checksums.
        for path, data in [(artifact, candidate.read_bytes()), (dest / "Supervisor.html", html)]:
            path.write_bytes(data)
            checksum = hashlib.sha256(data).hexdigest() + "  " + path.name + "\n"
            path.with_name(path.name + ".sha256").write_text(checksum, encoding="ascii")
            print(checksum, end="")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, required=True)
    parser.add_argument("--out", type=Path, default=ROOT / "dist")
    args = parser.parse_args()
    build(args.binary.resolve(strict=True), args.out.resolve())
