"""Offline regression checks for preview collection. No GitHub token required."""
from pathlib import Path
import io
import json
import tempfile
import unittest
from zipfile import ZipFile

from collect_preview import REPO, TARGETS, collect, sha


def archive(entries):
    data = io.BytesIO()
    with ZipFile(data, "w") as z:
        for name, value in entries.items():
            z.writestr(name, value)
    return data.getvalue()


class PreviewTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.dest = Path(folder.name) / "preview"
        self.run = dict(id=12, repository=dict(full_name=REPO), event="push", head_branch="main",
                        head_sha="a" * 40, path=".github/workflows/ci.yml", status="completed", conclusion="success")
        self.artifacts = []
        self.downloads = {}
        for i, (name, target) in enumerate(TARGETS.items()):
            prefix = "multiplayer-0.1.0-preview-" + target
            exe = "multiplayer.exe" if target.startswith("windows") else "multiplayer"
            entries = {prefix + "/" + key: b"test" for key in
                       [exe, "LICENSE", "START-HERE.txt", "demo.jsonl", "examples/site.json"]}
            html = target.encode()
            entries[prefix + "/Supervisor.html"] = html
            files = {prefix + ".zip": archive(entries), "Supervisor.html": html}
            for key, value in list(files.items()):
                files[key + ".sha256"] = f"{sha(value)}  {key}\n".encode()
            self.artifacts.append(dict(name=name, id=i, expired=False, size_in_bytes=4096))
            self.set_files(i, files)

    def set_files(self, index, files):
        raw = archive(files)
        self.downloads[f"artifacts/{index}/zip"] = raw
        self.artifacts[index]["digest"] = "sha256:" + sha(raw)

    def fetch(self, path):
        if path == "runs/12":
            return json.dumps(self.run)
        if path == "runs/12/artifacts":
            return json.dumps(dict(total_count=len(self.artifacts), artifacts=self.artifacts))
        return self.downloads[path]

    def collect(self):
        collect(12, "a" * 40, self.dest, self.fetch)

    def test_selects_one_pair_and_never_overwrites(self):
        self.collect()
        self.assertEqual(len(list(self.dest.iterdir())), 8)
        self.assertEqual((self.dest / "Supervisor.html").read_bytes(), b"linux-x86_64")
        with self.assertRaises(FileExistsError):
            self.collect()

    def test_rejects_wrong_source(self):
        for key, value in [("event", "pull_request"), ("head_sha", "b" * 40),
                           ("head_branch", "draft"), ("conclusion", "failure")]:
            previous = self.run[key]
            self.run[key] = value
            with self.assertRaises(ValueError):
                self.collect()
            self.run[key] = previous
        self.assertFalse(self.dest.exists())

    def test_requires_all_targets_and_digests(self):
        self.downloads["artifacts/2/zip"] += b"damage"
        with self.assertRaisesRegex(ValueError, "digest"):
            self.collect()
        self.artifacts.pop()
        with self.assertRaisesRegex(ValueError, "target"):
            self.collect()
        self.assertFalse(self.dest.exists())

    def test_rejects_mismatched_pair_even_with_new_outer_digest(self):
        with ZipFile(io.BytesIO(self.downloads["artifacts/0/zip"])) as z:
            files = {entry: z.read(entry) for entry in z.namelist()}
        files["Supervisor.html"] = b"changed"
        self.set_files(0, files)
        with self.assertRaisesRegex(ValueError, "checksum"):
            self.collect()
        files["Supervisor.html.sha256"] = (sha(b"changed") + "  Supervisor.html\n").encode()
        self.set_files(0, files)
        with self.assertRaisesRegex(ValueError, "Supervisor mismatch"):
            self.collect()
        self.assertFalse(self.dest.exists())


if __name__ == "__main__":
    unittest.main()
