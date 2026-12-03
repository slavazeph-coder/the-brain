"""Exercise the native site replay and local generated-asset receipt on desktop and phone."""

from functools import partial
from hashlib import sha256
import json
import os
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright

from stereo_depth_browser_smoke import PUBLIC, QuietHandler, StaticServer


OUT = Path("output/playwright/world/site-timeline")
ASSET = b"Authored synthetic scenario fixture for the browser check."


def download(page, selector, path):
    with page.expect_download() as event:
        page.locator(selector).click()
    event.value.save_as(path)
    return json.loads(path.read_bytes())


def json_file(name, value):
    return {"name": name, "mimeType": "application/json", "buffer": json.dumps(value).encode()}


def fill_asset(page):
    page.locator("#generated-model").fill("External sampler")
    page.locator("#generated-seed").fill("42")
    page.locator("#generated-summary").fill("Synthetic truck queue rehearsal")
    page.locator("#generated-file").set_input_files({
        "name": "scenario.bin", "mimeType": "application/octet-stream", "buffer": ASSET,
    })


def ensure_cancelled_on_new_history(page, path):
    page.evaluate("""() => {
      const original = SubtleCrypto.prototype.digest;
      SubtleCrypto.prototype.digest = function (...args) {
        SubtleCrypto.prototype.digest = original;
        return new Promise((resolve, reject) => {
          window.releaseTimelineHash = async () => {
            try { resolve(await original.apply(this, args)); }
            catch (error) { reject(error); }
          };
        });
      };
    }""")
    fill_asset(page)
    page.locator("#register-asset").click()
    page.wait_for_function("() => typeof window.releaseTimelineHash === 'function'")
    expect(page.locator("#generated-model")).to_be_disabled()
    page.locator("#load-example").click()
    page.evaluate("() => window.releaseTimelineHash()")
    expect(page.locator("#generated-status")).to_have_text("")
    history = download(page, "#export-history", path)
    assert history["mode"] == "example"
    assert not any("asset" in record for record in history["records"]), "A pending hash entered the replacement history."


def run(browser, origin, engine, width):
    phone = width == 390
    path = OUT / f"{engine}-{width}"
    path.mkdir(parents=True, exist_ok=True)
    errors, writes = [], []
    page = browser.new_page(viewport={"width": width, "height": 844}, has_touch=phone, is_mobile=phone,
                            reduced_motion="reduce", accept_downloads=True)
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("request", lambda request: writes.append(request.url) if request.method not in ("GET", "HEAD") else None)
    try:
        page.goto(f"{origin}/world/site-timeline.html?asOf=2026-12-03T14:17:00Z", wait_until="domcontentloaded")
        expect(page.locator("[data-timeline-ready]")).to_be_visible()
        expect(page.locator("#history-mode")).to_contain_text("Authored example")
        bay = page.locator('[data-zone="bay"]')
        current = bay.locator('[data-kind="observed"]')
        expect(current).to_contain_text("Crew reports the bay is clear")
        expect(bay.locator('[data-kind="estimated"]')).to_contain_text("A booked truck is expected")
        expect(page.locator('[data-zone="lane"] [data-kind="simulated"]')).to_contain_text("A rehearsal closes the lane")
        (page.locator("#next-time").tap if phone else page.locator("#next-time").click)()
        expect(current).to_contain_text("Stale · 8m 0s")
        expect(current).to_contain_text("The retained frame shows a truck")
        page.locator("#filter-kind").select_option("simulated")
        expect(current).to_have_count(0)
        snapshot = download(page, "#export-snapshot", path / "snapshot.json")
        assert snapshot["asOf"] == "2026-12-03T14:18:00.000Z"
        observed = next(record for record in snapshot["records"] if record["id"] == "bay-occupied")
        assert observed["kind"] == "observed" and observed["ageSeconds"] == 480 and observed["stale"]
        assert not any(record["id"] == "bay-release" for record in snapshot["records"])

        fixture = download(page, "#export-history", path / "example.json")
        imported = {**fixture, "mode": "site", "siteName": "Imported yard"}
        page.locator("#timeline-import").set_input_files(json_file("history.json", imported))
        expect(page.get_by_role("heading", name="Imported yard")).to_be_visible()
        bad = {**imported, "schema": "unknown"}
        page.locator("#timeline-import").set_input_files(json_file("bad.json", bad))
        expect(page.locator("#timeline-status")).to_contain_text("History schema")
        expect(page.get_by_role("heading", name="Imported yard")).to_be_visible()

        fill_asset(page)
        page.locator("#register-asset").click()
        expect(page.locator("#generated-status")).to_contain_text("Registered scenario.bin as simulated evidence")
        generated = download(page, "#export-history", path / "history-with-asset.json")
        record, = (entry for entry in generated["records"] if "asset" in entry)
        source = next(source for source in generated["sources"] if source["id"] == record["sourceId"])
        assert source["type"] == "generated-asset" and record["state"] == "unknown"
        assert record["asset"] == {"name": "scenario.bin", "bytes": len(ASSET), "sha256": sha256(ASSET).hexdigest(),
                                   "model": "External sampler", "seed": "42"}
        page.locator("#timeline-import").set_input_files(str(path / "history-with-asset.json"))
        expect(page.locator("#timeline-status")).to_contain_text("Imported 8 records")
        assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth + 2")
        page.screenshot(path=path / "timeline.png", full_page=True, animations="disabled")
        ensure_cancelled_on_new_history(page, path / "after-cancelled-hash.json")
        assert not errors, errors
        assert not writes, f"The local timeline attempted network writes: {writes}"
        print(f"PASS {engine} {width}px: availability, freshness, classes, imports, downloads and hash cancellation", flush=True)
    finally:
        page.close()


def main():
    web_root = Path(os.environ.get("WORLD_WEB_ROOT", PUBLIC)).resolve()
    with StaticServer(("127.0.0.1", 0), partial(QuietHandler, directory=web_root)) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with sync_playwright() as playwright:
                for name in os.environ.get("WORLD_BROWSERS", "chromium,webkit").split(","):
                    name = name.strip()
                    binary = os.environ.get(f"PLAYWRIGHT_{name.upper()}_PATH")
                    options = {"executable_path": binary} if binary else {}
                    with getattr(playwright, name).launch(headless=True, **options) as browser:
                        for width in (1360, 390):
                            run(browser, f"http://127.0.0.1:{server.server_port}", name, width)
        finally:
            server.shutdown()
            thread.join()


if __name__ == "__main__":
    main()
