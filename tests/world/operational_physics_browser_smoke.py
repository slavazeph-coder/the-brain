"""Exercise physical input edits, review invalidation and actual pack downloads."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import hashlib
import json
import os
import tempfile
import threading
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[2]
PUBLIC = ROOT / "brainsnn-r3f-app/public"
OUTPUT = ROOT / "output/playwright/world"


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def main():
    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Quiet, directory=str(PUBLIC)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    OUTPUT.mkdir(parents=True, exist_ok=True)
    try:
        with sync_playwright() as pw, tempfile.TemporaryDirectory(prefix="interactive-browser-") as temp:
            for engine in os.environ.get("WORLD_BROWSERS", "chromium").split(","):
                options = {"headless": True}
                if engine == "chromium" and os.environ.get("PLAYWRIGHT_CHROMIUM_PATH"):
                    options["executable_path"] = os.environ["PLAYWRIGHT_CHROMIUM_PATH"]
                browser = getattr(pw, engine).launch(**options)
                try:
                    for width in (1280, 390):
                        page = browser.new_page(viewport={"width": width, "height": 900}, accept_downloads=True)
                        errors, writes = [], []
                        page.on("pageerror", lambda e: errors.append(str(e)))
                        page.on("request", lambda r: writes.append(r.url) if r.method != "GET" else None)
                        page.goto(f"http://127.0.0.1:{server.server_port}/world/twin.html")
                        expect(page.locator(".twin-count")).to_have_text("8 components · 1 source · 3 authored joints")
                        page.get_by_role("button", name="Open interactive cabinet example", exact=True).click()
                        expect(page.locator(".twin-count")).to_have_text("7 components · 1 source · 2 authored joints")
                        page.locator("[data-twin-component]").filter(has_text="Free box on floor").click()
                        page.get_by_role("button", name="Simulation inputs", exact=True).click()
                        expect(page.get_by_label("Mass · kg (blank = unknown)")).to_have_value("1")
                        page.get_by_role("button", name="Review support and joint motion", exact=True).click()
                        expect(page.locator(".twin-physics-result")).to_contain_text("Proxy checks clear")
                        expect(page.locator(".twin-physics-result")).to_contain_text("0 missing inputs")
                        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), "Horizontal overflow"
                        with page.expect_download() as ticket:
                            page.get_by_role("button", name="Export native simulation pack", exact=True).click()
                        target = Path(temp) / f"{engine}-{width}.json"
                        ticket.value.save_as(target)
                        pack = json.loads(target.read_text())
                        assert hashlib.sha256(pack["xml"].encode()).hexdigest() == pack["xmlSha256"]
                        assert hashlib.sha256(pack["overlayJson"].encode()).hexdigest() == pack["overlaySha256"]
                        assert pack["review"]["proxyReviewClear"] is True
                        assert pack["dynamicsExecuted"] is False and pack["physicalRobotValidated"] is False

                        # Blank entry stays unknown, invalidates the prior review and blocks export.
                        page.get_by_label("Mass · kg (blank = unknown)").fill("")
                        page.get_by_role("button", name="Save sourced simulation inputs", exact=True).click()
                        expect(page.locator(".twin-message")).to_contain_text("Physical inputs saved")
                        expect(page.get_by_role("button", name="Download proxy review", exact=True)).to_be_disabled()
                        page.get_by_role("button", name="Export native simulation pack", exact=True).click()
                        expect(page.locator(".twin-message")).to_contain_text("missing physical inputs")
                        page.get_by_role("button", name="Review support and joint motion", exact=True).click()
                        expect(page.locator(".twin-physics-result")).to_contain_text("Free box on floor: missing mass")
                        page.get_by_label("Mass · kg (blank = unknown)").fill("1")
                        page.get_by_role("button", name="Save sourced simulation inputs", exact=True).click()
                        expect(page.locator(".twin-message")).to_contain_text("Physical inputs saved")
                        page.get_by_role("button", name="Review support and joint motion", exact=True).click()
                        expect(page.locator(".twin-physics-result")).to_contain_text("Proxy checks clear")
                        with page.expect_download() as ticket:
                            page.get_by_role("button", name="Download proxy review", exact=True).click()
                        report = Path(temp) / "review.json"
                        ticket.value.save_as(report)
                        assert json.loads(report.read_text())["proxyReviewClear"] is True

                        page.locator(".twin-physics-result").screenshot(path=str(OUTPUT / f"interactive-twin-{engine}-{width}.png"))
                        assert not errors, errors
                        assert not writes, writes
                        page.close()
                finally:
                    browser.close()
    finally:
        server.shutdown()
        server.server_close()
    print("Interactive twin desktop/mobile physical input, review and export checks passed.")


if __name__ == "__main__":
    main()
