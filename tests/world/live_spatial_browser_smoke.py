"""Real authored local mapping and fusion; no physical accuracy claims."""
import json
from functools import partial
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright
from stereo_depth_browser_smoke import PUBLIC, QuietHandler, StaticServer
from workbench_browser_navigation import wait_for_workbench_document


def downloaded(page, selector):
    with page.expect_download() as event:
        page.locator(selector).click()
    return Path(event.value.path()).read_bytes()


def exercise(page, url):
    page.goto(url + "/world/live-map.html?nosw=1", wait_until="domcontentloaded")
    expect(page.get_by_role("region", name="Your space")).to_be_visible()
    page.locator("#example").click()
    expect(page.locator("#status")).to_contain_text("Loaded 25 frames")
    page.locator("#step").click()
    expect(page.locator("#count")).to_have_text("1 / 1")
    page.locator("#play").click()
    expect(page.locator("#count")).to_have_text("25 / 25", timeout=45000)
    receipt = json.loads(downloaded(page, "#save-receipt"))
    assert len(receipt["frames"]) == 25 and receipt["points"] > 0
    assert receipt["physicalValidated"] is False and receipt["metricVerified"] is False
    assert downloaded(page, "#save-cloud").startswith(b"ply\n")
    page.locator("#depth-example").click()
    expect(page.locator("#mesh-status")).to_contain_text("triangles")
    glb = downloaded(page, "#mesh-export")
    assert glb[:4] == b"glTF" and int.from_bytes(glb[8:12], "little") == len(glb)
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    page.goto(url + "/world/site-fusion.html?nosw=1", wait_until="domcontentloaded")
    expect(page.get_by_role("region", name="Your space")).to_be_visible()
    page.locator("#example").click()
    expect(page.locator("#status")).to_contain_text("All declared held-out checks passed", timeout=30000)
    receipt = json.loads(downloaded(page, "#export-receipt"))
    assert len(receipt["sources"]) == 6 and receipt["retainedVoxels"] > 0
    assert receipt["physicalValidated"] is False and receipt["metricVerified"] is False
    assert downloaded(page, "#export-cloud").startswith(b"ply\n")
    assert downloaded(page, "#export-pack").startswith(b"BSP1")
    page.locator("#cut").check()
    assert int(page.locator("#visible-count").inner_text()) <= receipt["retainedVoxels"]
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    for slug, target, heading in (
        ("live-spatial-map", "/world/live-map.html", "Watch a map take shape."),
        ("site-fusion", "/world/site-fusion.html", "One building. Every viewpoint."),
    ):
        page.goto(url + "/world/?open=" + slug + "&nosw=1")
        wait_for_workbench_document(page, target)
        expect(page.locator("#studio-workbench-frame")).to_have_attribute("src", target + "?nosw=1")
        expect(page.frame_locator("#studio-workbench-frame").locator("h1")).to_have_text(heading)
        expect(page.frame_locator("#studio-workbench-frame").locator(".space-bar")).to_have_count(0)


def main():
    server = StaticServer(("127.0.0.1", 0), partial(QuietHandler, directory=str(PUBLIC)))
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        with sync_playwright() as p:
            for launcher in (p.chromium, p.webkit):
                browser = launcher.launch()
                try:
                    for width in (1280, 390):
                        page = browser.new_page(viewport={"width": width, "height": 900}, accept_downloads=True)
                        try:
                            exercise(page, f"http://127.0.0.1:{server.server_port}")
                        finally:
                            page.close()
                finally:
                    browser.close()
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


if __name__ == "__main__":
    main()
