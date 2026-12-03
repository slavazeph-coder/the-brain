"""Exercise the mesh workbench, native worker and exact report download."""

from functools import partial
import hashlib
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
from threading import Thread

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
WEB = ROOT / os.environ.get("WORLD_WEB_ROOT", "brainsnn-r3f-app/public")
OUT = ROOT / "output/playwright/world/mesh-readiness"
TETRA = b"v 0 0 0\nv 1 0 0\nv 0 1 0\nv 0 0 1\nf 1 3 2\nf 1 2 4\nf 2 3 4\nf 3 1 4\n"


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def run(browser, origin, label, width, mobile=False):
    page = browser.new_page(
        viewport={"width": width, "height": 850},
        reduced_motion="reduce",
        accept_downloads=True,
        has_touch=mobile,
        is_mobile=mobile,
    )
    writes = []
    page.on("request", lambda request: writes.append(request.url) if request.method not in ("GET", "HEAD", "OPTIONS") else None)
    try:
        entry = "/world/index.html?nosw=1&open=mesh-readiness"
        page.goto(origin + entry, wait_until="domcontentloaded")
        frame = page.frame_locator("#studio-workbench-frame")
        expect(frame.get_by_role("heading", name="Screen a simulation surface")).to_be_visible(timeout=20000)
        status = frame.get_by_role("status")
        frame.get_by_role("button", name="Try the example").click()
        expect(status).to_have_text("Surface screening complete.", timeout=15000)
        expect(frame.get_by_role("heading", name="Review flagged geometry")).to_be_visible()
        expect(frame.get_by_text("Below quality floor", exact=True)).to_be_visible()
        expect(frame.get_by_text("Zero area", exact=True)).to_be_visible()
        expect(frame.locator("#mesh-flags")).to_have_attribute("d", re.compile("^M"))
        page.screenshot(path=OUT / (label + "-example.png"))

        selected = frame.get_by_label("Triangulated OBJ")
        run_button = frame.get_by_role("button", name="Screen selected mesh")
        save_button = frame.get_by_role("button", name="Download report")
        selected.set_input_files(
            {"name": "local-tetra.obj", "mimeType": "text/plain", "buffer": TETRA}
        )
        expect(save_button).to_be_hidden()
        run_button.click()
        expect(frame.get_by_role("heading", name="No surface screening flags")).to_be_visible(timeout=15000)

        with page.expect_download() as event:
            save_button.click()
        download = event.value
        assert download.suggested_filename == "mesh-readiness.json"
        report = json.loads(download.path().read_text())
        assert report["source"] == {
            "name": "local-tetra.obj",
            "provenance": "local-file",
            "bytes": len(TETRA),
            "sha256": hashlib.sha256(TETRA).hexdigest(),
        }
        assert report["topology"]["triangles"] == 4 and report["topology"]["boundaryEdges"] == 0
        assert report["solverQualified"] is False
        (OUT / (label + "-report.json")).write_text(json.dumps(report, indent=2) + "\n")

        floor = frame.get_by_label("Triangle quality floor")
        floor.fill("0.90")
        expect(save_button).to_be_hidden()
        run_button.click()
        expect(frame.get_by_role("heading", name="Review flagged geometry")).to_be_visible(timeout=15000)

        selected.set_input_files({
            "name": "not-triangulated.obj",
            "mimeType": "text/plain",
            "buffer": TETRA.replace(b"f 1 3 2", b"f 1 3 2 4"),
        })
        expect(save_button).to_be_hidden()
        run_button.click()
        expect(status).to_contain_text("Triangulate the OBJ", timeout=15000)
        expect(save_button).to_be_hidden()
        frame.locator("body").evaluate("""root => {
            root.querySelector('#mesh-example').click();
            root.querySelector('#mesh-cancel').click();
        }""")
        expect(status).to_have_text("Screening canceled.")
        expect(save_button).to_be_hidden()
        assert frame.locator("body").evaluate("e => e.scrollWidth <= e.clientWidth + 1")
        assert not writes, "Mesh screening must keep local files in the browser"
    finally:
        page.close()


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    handler = partial(Quiet, directory=str(WEB))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        origin = "http://127.0.0.1:" + str(server.server_port)
        try:
            with sync_playwright() as playwright:
                for engine in os.environ.get("WORLD_BROWSERS", "chromium,webkit").split(","):
                    engine = engine.strip()
                    launch = {}
                    if engine == "chromium":
                        launch["args"] = ["--no-sandbox", "--enable-unsafe-swiftshader"]
                        executable = os.environ.get("PLAYWRIGHT_CHROMIUM_PATH")
                        if executable:
                            launch["executable_path"] = executable
                    browser = getattr(playwright, engine).launch(**launch)
                    try:
                        run(browser, origin, engine + "-desktop", 1280)
                        run(browser, origin, engine + "-phone", 390, mobile=True)
                    finally:
                        browser.close()
        finally:
            server.shutdown()


if __name__ == "__main__":
    main()
