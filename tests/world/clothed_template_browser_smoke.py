"""Actual local worker, mesh renderer, source checks and ZIP round trip on desktop/phone."""
from functools import partial
import hashlib
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import io
import json
import os
from pathlib import Path
from threading import Thread
import zipfile

from PIL import Image, ImageStat
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
WEB = ROOT / os.environ.get("WORLD_WEB_ROOT", "brainsnn-r3f-app/public")
OUT = ROOT / "output/playwright/world/clothed-template"


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def run(browser, origin, name, width):
    page = browser.new_page(viewport={"width": width, "height": 900}, reduced_motion="reduce", accept_downloads=True)
    errors, writes = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("request", lambda request: writes.append(request.url) if request.method not in ("GET", "HEAD", "OPTIONS") else None)
    page.goto(origin + "/world/index.html?nosw=1&open=clothed-template", wait_until="domcontentloaded")
    panel = page.locator("#layer-panel-clothedtemplate")
    expect(panel).to_be_visible(timeout=15000)
    # An unavailable local worker must release the controls and leave no export.
    page.evaluate("() => { window.testTemplateWorker=window.Worker;window.Worker=class{constructor(){throw Error('Authored worker unavailable')}}; }")
    panel.locator("[data-clothed-example]").click()
    expect(panel.locator("[data-clothed-status]")).to_contain_text("Authored worker unavailable")
    expect(panel.locator("[data-clothed-example]")).to_be_enabled()
    page.evaluate("() => { window.Worker=window.testTemplateWorker;delete window.testTemplateWorker; }")
    panel.locator("[data-clothed-example]").click()
    status = panel.locator("[data-clothed-status]")
    expect(status).to_contain_text("Template and clothing opened", timeout=30000)
    expect(panel.locator("[data-clothed-download]")).to_be_enabled()
    read = lambda: json.loads(panel.locator("[data-clothed-receipt]").text_content())
    original = read()
    assert original["displayedBaseTemplate"] is False
    canvas = panel.locator("[data-clothed-stage] canvas")
    image = canvas.screenshot()
    picture = Image.open(io.BytesIO(image)).convert("RGB")
    assert max(ImageStat.Stat(picture).var) > 30, "The actual mesh preview is blank"
    assert len(picture.getcolors(picture.width * picture.height)) > 50
    panel.locator("[data-clothed-pose] summary").click()
    panel.locator("[data-clothed-bone]").select_option("upper-body")
    panel.locator("[data-clothed-angle=z]").fill("30")
    panel.locator("[data-clothed-angle=z]").press("Tab")
    expect(status).to_contain_text("Review updated", timeout=30000)
    expect(panel.locator("[data-clothed-download]")).to_be_enabled()
    posed = read()
    assert posed != original
    assert posed["settings"]["pose"]["upper-body"] == [0, 0, 30]
    assert canvas.screenshot() != image, "The pose did not change the rendered mesh"
    panel.locator("[data-clothed-amount]").evaluate("e=>{e.value='1.5';e.dispatchEvent(new Event('change',{bubbles:true}));}")
    expect(panel.locator("[data-clothed-download]")).to_be_enabled(timeout=30000)
    assert read()["settings"]["amount"] == 1.5
    panel.locator("[data-clothed-color]").select_option("offset")
    expect(panel.locator("[data-clothed-download]")).to_be_enabled(timeout=30000)
    assert read()["settings"]["colorMode"] == "offset"
    panel.locator("[data-clothed-base]").check()
    expect(panel.locator("[data-clothed-download]")).to_be_enabled(timeout=30000)
    assert read()["displayedBaseTemplate"] is True
    panel.locator("[data-clothed-base]").uncheck()
    expect(panel.locator("[data-clothed-download]")).to_be_enabled(timeout=30000)
    panel.locator("[data-clothed-turn=right]").click()
    panel.locator("[data-clothed-reset-view]").click()
    before_key = canvas.screenshot()
    canvas.press("ArrowRight")
    assert canvas.screenshot() != before_key, "Advertised keyboard orbit did not move the actual mesh view"
    canvas.screenshot(path=str(OUT / f"{name}-{width}-mesh.png"))
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), "Horizontal page overflow"
    with page.expect_download() as saved:
        panel.locator("[data-clothed-download]").click()
    path = OUT / f"{name}-{width}-review.zip"
    saved.value.save_as(path)
    with zipfile.ZipFile(path) as archive:
        assert set(archive.namelist()) == {"template.json", "surface.json", "reviewed-surface.obj", "reviewed-surface.glb", "review.json", "README.txt"}
        template, surface = archive.read("template.json"), archive.read("surface.json")
        receipt = json.loads(archive.read("review.json"))
        for output in receipt["outputs"]:
            body = archive.read(output["name"])
            assert len(body) == output["bytes"]
            assert hashlib.sha256(body).hexdigest() == output["sha256"]
        assert json.loads(surface)["templateSha256"] == hashlib.sha256(template).hexdigest()
    expect(panel.locator("[data-clothed-open]")).to_be_enabled()
    panel.locator("[data-clothed-inputs] summary").click()
    panel.locator("[data-clothed-template]").set_input_files({"name": "template.json", "mimeType": "application/json", "buffer": template + b" "})
    panel.locator("[data-clothed-surface]").set_input_files({"name": "surface.json", "mimeType": "application/json", "buffer": surface})
    panel.locator("[data-clothed-open]").click()
    expect(status).to_contain_text("SHA-256 does not match", timeout=30000)
    expect(panel.locator("[data-clothed-review]")).to_be_hidden()
    panel.locator("[data-clothed-template]").set_input_files({"name": "template.json", "mimeType": "application/json", "buffer": template})
    panel.locator("[data-clothed-open]").click()
    expect(status).to_contain_text("Template and clothing opened", timeout=30000)
    expect(panel.locator("[data-clothed-download]")).to_be_enabled()
    # A legitimate joint id that is also an Object prototype property must work.
    inherited = json.loads(template)
    inherited["rig"]["bones"][1]["id"] = "constructor"
    inherited_bytes = json.dumps(inherited).encode()
    rebound = json.loads(surface)
    rebound["templateSha256"] = hashlib.sha256(inherited_bytes).hexdigest()
    panel.locator("[data-clothed-template]").set_input_files({"name": "template.json", "mimeType": "application/json", "buffer": inherited_bytes})
    panel.locator("[data-clothed-surface]").set_input_files({"name": "surface.json", "mimeType": "application/json", "buffer": json.dumps(rebound).encode()})
    panel.locator("[data-clothed-open]").click()
    expect(status).to_contain_text("Template and clothing opened", timeout=30000)
    expect(panel.locator("[data-clothed-download]")).to_be_enabled()
    if not panel.locator("[data-clothed-pose]").get_attribute("open"):
        # get_attribute returns an empty string for a present boolean attribute.
        if not panel.locator("[data-clothed-pose]").evaluate("e=>e.open"):
            panel.locator("[data-clothed-pose] summary").click()
    panel.locator("[data-clothed-bone]").select_option("constructor")
    panel.locator("[data-clothed-angle=z]").fill("20")
    panel.locator("[data-clothed-angle=z]").press("Tab")
    expect(panel.locator("[data-clothed-download]")).to_be_enabled(timeout=30000)
    assert read()["settings"]["pose"]["constructor"] == [0, 0, 20]
    panel.locator("[data-clothed-clear]").click()
    # Cancel synchronously while the example is hashing in a new worker.
    panel.evaluate("p=>{p.querySelector('[data-clothed-example]').click();p.querySelector('[data-clothed-clear]').click();}")
    page.wait_for_timeout(300)
    expect(panel.locator("[data-clothed-review]")).to_be_hidden()
    expect(status).to_contain_text("Review cleared")
    assert not errors, errors
    assert not writes, "Local surface review must not upload files"
    page.close()
    return {"browser": name, "width": width, "sourceRoundTrip": True, "tamperRejected": True, "poseRendered": True, "cancelled": True}


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Quiet, directory=str(WEB)))
    Thread(target=server.serve_forever, daemon=True).start()
    results = []
    try:
        with sync_playwright() as playwright:
            for name in os.environ.get("WORLD_BROWSERS", "chromium,webkit").split(","):
                options = {"headless": True}
                if name == "chromium" and os.environ.get("PLAYWRIGHT_CHROMIUM_PATH"):
                    options["executable_path"] = os.environ["PLAYWRIGHT_CHROMIUM_PATH"]
                browser = getattr(playwright, name).launch(**options)
                try:
                    for width in (1360, 390):
                        results.append(run(browser, f"http://127.0.0.1:{server.server_port}", name, width))
                finally:
                    browser.close()
    finally:
        server.shutdown()
        server.server_close()
    (OUT / "checks.json").write_text(json.dumps(results, indent=2) + "\n")
    print(json.dumps(results))


if __name__ == "__main__":
    main()
