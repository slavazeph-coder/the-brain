"""Export a portable read-only recording of the tabletop lab. No service or key required."""

import json
from base64 import b64encode
import html
from pathlib import Path
import re


PUBLIC = Path(__file__).resolve().parents[2] / "brainsnn-r3f-app" / "public"
LAB = PUBLIC / "platform" / "robot-lab"
FONTS = PUBLIC / "brand" / "fonts"


def _offline_only(text, start, end):
    if (
        text.count(start) != 1
        or text.count(end) != 1
        or text.index(start) > text.index(end)
    ):
        raise ValueError("Missing service boundaries in the Robot Lab assets")
    return text.partition(start)[0] + text.partition(end)[2]


def portable_html(records=None) -> str:
    def embed_font(match):
        data = (FONTS / match[1]).read_bytes()
        return f'url("data:font/woff2;base64,{b64encode(data).decode()}")'

    page = (LAB / "index.html").read_text(encoding="utf-8")
    page = _offline_only(
        page, "<!-- BEGIN ACCOUNT FORMS -->", "<!-- END ACCOUNT FORMS -->"
    )
    for href, path in [
        ("./lab.css", LAB / "lab.css"),
        ("/brand/brand.css", PUBLIC / "brand" / "brand.css"),
    ]:
        css = re.sub(
            r'url\("/brand/fonts/([\w.-]+\.woff2)"\)',
            embed_font,
            path.read_text(encoding="utf-8"),
        )
        page = page.replace(
            f'<link rel="stylesheet" href="{href}">', f"<style>{css}</style>"
        )
    fonts = "\n".join(
        (FONTS / f"{name}-OFL.txt").read_text(encoding="utf-8")
        for name in ["Inter", "Newsreader"]
    )
    scripts = []
    for filename in ("runs.js", "stage.js", "lab.js"):
        source = (LAB / filename).read_text(encoding="utf-8")
        if filename == "lab.js":
            source = _offline_only(
                source, "// BEGIN SERVICE CONTROLS", "// END SERVICE CONTROLS"
            )
        if filename == "runs.js" and records is not None:
            rows = [
                json.dumps(row, allow_nan=False, separators=(",", ":"))
                for row in records
            ]
            payload = json.dumps(rows).replace("<", r"\u003c")
            source = (
                f"window.BRAINSNN_RUNS_RAW = {payload};\n"
                "window.BRAINSNN_RUNS = window.BRAINSNN_RUNS_RAW.map(raw => JSON.parse(raw));"
            )
        if "</script" in source.lower():
            raise ValueError(f"Unexpected script boundary in {filename}")
        page = page.replace(f'<script defer src="./{filename}"></script>', "")
        scripts.append(f"<script>{source}</script>")
    if "<script " in page or 'rel="stylesheet"' in page or "/brand/fonts/" in page:
        raise ValueError("Unbundled script or stylesheet")
    # The export stays offline even if hosted on a server under /lab/.
    policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src data:; form-action 'none'"
    page = page.replace(
        "<head>",
        f'<head data-recording-only>\n  <meta http-equiv="Content-Security-Policy" content="{policy}">',
    )
    page = page.replace(
        "</main>",
        f"<details><summary>Font licenses</summary><pre>{html.escape(fonts)}</pre></details></main>",
    )
    return page.replace("</body>", "\n".join(scripts) + "\n</body>")
