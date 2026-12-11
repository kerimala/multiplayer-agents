"""Build the two public replays from the checked-in synthetic fixtures."""
import json
from package import ROOT, replace_once, standalone

# The Pages job always starts from an empty output directory.
PAGES = ROOT / "target" / "dashboard"


def build():
    for slug, fixture, title, other, link in [
        ("", "room-source", "Five workers build a site", "Two-device handoff", "./room/"),
        ("room", "room", "Two-device handoff", "Five workers build a site", "../"),
    ]:
        recording = (ROOT / "docs" / "fixtures" / (fixture + ".jsonl")).read_text(encoding="utf-8")
        events = [json.loads(row) for row in recording.splitlines()]
        if events[-1].get("outcome") != "success":
            raise ValueError(f"Incomplete demo: {fixture}")
        # Keep the packaged viewer's CSP hashes. Only static markup changes.
        page = replace_once(standalone(recording), "<title>Supervisor ·", f"<title>{title} ·")
        page = replace_once(page, 'id="sample">', f'id="sample" data-title="{title}">')
        page = replace_once(page, "Local replay", "Recorded demo")
        page = replace_once(page, '<button id="reset">',
                            f'<a href="{link}">{other}</a><button id="reset">')
        out = PAGES / slug
        out.mkdir(parents=True, exist_ok=True)
        (out / "index.html").write_bytes(page.encode("utf-8"))


if __name__ == "__main__":
    build()
