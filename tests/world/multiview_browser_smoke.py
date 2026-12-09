"""Actual local four-camera evidence, clock worker, mask checks, and phone layout."""
import json
import os
from pathlib import Path
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from functools import partial
from threading import Thread
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[2]


def run(page, url, tmp):
    errors = []
    page.on("pageerror", lambda err: errors.append(str(err)))
    page.goto(url)
    expect(page.locator("#input")).to_be_disabled()
    page.locator("#example").click()
    expect(page.locator("#status")).to_contain_text("AUTHORED FIXTURE", timeout=20000)
    expect(page.locator("#metrics")).to_contain_text("21 / 0")
    expect(page.locator("#metrics")).to_contain_text("21 / 21")
    assert page.locator("#clips input[type=file]").count() == 4
    before = page.locator("#plot").evaluate("(c)=>c.toDataURL()")
    page.locator("#scrub").fill("2")
    expect(page.locator("#coverage")).to_contain_text("2.000 s")
    assert page.locator("#plot").evaluate("(c)=>c.toDataURL()") != before
    page.locator("#scrub").fill("2.1")
    expect(page.locator("#coverage")).to_contain_text("positions remain unknown")
    with page.expect_download() as dl:
        page.locator("#export").click()
    bundle = json.loads(dl.value.path().read_bytes())
    assert bundle["report"]["coverage"]["reconstructed"] == 21
    assert bundle["report"]["metrics"]["holdoutWithinGate"] == 21
    assert bundle["report"]["hardwareCommandsAllowed"] is False
    page.locator("#sync-example").click()
    expect(page.locator("#sync-status")).to_contain_text("consistent within 10 ms", timeout=20000)
    with page.expect_download() as dl:
        page.locator("#sync-export").click()
    report = json.loads(dl.value.path().read_bytes())["report"]
    assert abs(report["suggestedVideoOffsetS"] - .025) < .0003
    page.locator("#authorized").check()
    f = tmp / "check.json"
    a = {"width":2,"height":2,"frameSha256":"a"*64,"mask":[1,1,0,0]}
    f.write_text(json.dumps({"schema":"brainsnn.multiview-check.v1","kind":"silhouette-iou","reference":a,"candidate":dict(a,mask=[0,1,1,0])}))
    page.locator("#check-input").set_input_files(str(f))
    expect(page.locator("#check-status")).to_contain_text("Check complete")
    value = json.loads(page.locator("#check-result").inner_text())
    assert abs(value["value"]["iou"] - 1/3) < 1e-9
    clip = tmp / "unrelated.mp4"
    clip.write_bytes(b"authored rejected file, not footage")
    page.locator("#clips input[type=file]").first.set_input_files(str(clip))
    expect(page.locator("#clips .clip").first).to_contain_text("Recording hash does not match",timeout=10000)
    page.locator("#authorized").uncheck()
    expect(page.locator("#status")).to_contain_text("Local source cleared")
    expect(page.locator("#export")).to_be_disabled()
    expect(page.locator("#check-export")).to_be_disabled()
    assert page.locator("#clips input[type=file]").count() == 0
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth+1")
    assert not errors, errors


def main():
    import tempfile
    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(SimpleHTTPRequestHandler, directory=str(ROOT/"brainsnn-r3f-app/public")))
    Thread(target=server.serve_forever, daemon=True).start()
    try:
        with tempfile.TemporaryDirectory() as d, sync_playwright() as p:
            for engine in ("chromium", "webkit"):
                with getattr(p,engine).launch() as browser:
                    for width in (1360,390):
                        with browser.new_context(viewport={"width":width,"height":900},has_touch=width==390,accept_downloads=True,service_workers="block") as ctx:
                            run(ctx.new_page(),f"http://127.0.0.1:{server.server_port}/world/multiview-lab.html",Path(d))
                            print(f"PASS multiview {engine} {width}px", flush=True)
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    main()
