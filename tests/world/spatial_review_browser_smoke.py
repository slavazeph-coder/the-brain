"""Actual spatial worker, projection, topology, source ZIP and cancellation in browsers."""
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
OUT = ROOT / "output/playwright/world/spatial-review"


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def polygon(fid, rings, **properties):
    return {"type": "Feature", "id": fid, "properties": {"name": fid, **properties},
            "geometry": {"type": "Polygon", "coordinates": rings}}


def fixture():
    return {"type": "FeatureCollection", "name": "Authored topology check", "features": [
        polygon("a", [[[0, 0], [4, 0], [4, 4], [0, 4], [0, 0]],
                      [[1, 1], [1, 2], [2, 2], [2, 1], [1, 1]]], baseM=0, heightM=5),
        polygon("b", [[[3, 0], [6, 0], [6, 3], [3, 3], [3, 0]]], baseM=0, heightM=3),
        polygon("mask", [[[2, -1], [5, -1], [5, 5], [2, 5], [2, -1]]], role="mask"),
    ]}


def upload(panel, value, coordinates="local-metres", name="authored-site.json"):
    intake = panel.locator("[data-spatial-intake]")
    if not intake.evaluate("e=>e.open"):
        intake.locator("summary").click()
    panel.locator("[data-spatial-coordinates]").select_option(coordinates)
    body = value if isinstance(value, bytes) else json.dumps(value).encode()
    panel.locator("[data-spatial-file]").set_input_files({"name": name, "mimeType": "application/json", "buffer": body})
    panel.locator("[data-spatial-open]").click()
    return body


def source_map_binding(page):
    # Exercise the real component's getWorld boundary and export-time staleness check.
    # The full app above already verifies the actual workspace entry and worker.
    page.evaluate("""async () => {
      const {spatialReviewPanel,mountSpatialReview}=await import('/world/spatial-review-ui.mjs');
      window.spatialTestWorld={schema:'brainsnn.world.v1',name:'Authored map',width:10,depth:8,
        objects:[{id:'bay',name:'Bay',kind:'obstacle',x:2,z:3,w:2,d:1,h:4}]};
      const root=document.createElement('div');root.id='spatial-test-root';root.innerHTML=spatialReviewPanel;
      root.style.cssText='position:relative;padding:20px;background:#08111b;z-index:9999';document.body.append(root);
      const controller=new AbortController();window.spatialTestCleanup=()=>{controller.abort();root.remove();};
      window.spatialTestController=mountSpatialReview({root,signal:controller.signal,getWorld:()=>window.spatialTestWorld});
      root.querySelector('section').hidden=false;window.spatialTestController.open();
    }""")
    panel = page.locator("#spatial-test-root #layer-panel-spatial")
    panel.locator("[data-spatial-world]").click()
    expect(panel.locator("[data-spatial-status]")).to_contain_text("Layer opened", timeout=30000)
    panel.locator("[data-spatial-run]").click()
    expect(panel.locator("[data-spatial-download]")).to_be_enabled(timeout=30000)
    receipt = json.loads(panel.locator("[data-spatial-receipt]").text_content())
    assert receipt["source"]["provenance"]["kind"] == "workspace-map"
    page.evaluate("() => {window.spatialTestWorld.objects[0].h=7;}")
    # No refresh call: the actual export handler must notice before asking its worker.
    panel.locator("[data-spatial-download]").click()
    expect(panel.locator("[data-spatial-stale]")).to_be_visible()
    expect(panel.locator("[data-spatial-download]")).to_be_disabled()
    expect(panel.locator("[data-spatial-run]")).to_be_disabled()
    panel.locator("[data-spatial-world]").click()
    expect(panel.locator("[data-spatial-status]")).to_contain_text("Layer opened", timeout=30000)
    panel.locator("[data-spatial-run]").click()
    save = panel.locator("[data-spatial-download]")
    expect(save).to_be_enabled(timeout=30000)
    downloads = []

    def track_download(download):
        downloads.append(download)

    page.on("download", track_download)
    page.evaluate("""() => {
      const post=Worker.prototype.postMessage;
      Worker.prototype.postMessage=function(message,...args){
        if(message.operation!=='bundle')return post.call(this,message,...args);
        Worker.prototype.postMessage=post;
        const worker=this;
        window.releaseSpatialBundle=()=>post.call(worker,message,...args);
      };
    }""")
    save.click()
    page.wait_for_function("() => typeof window.releaseSpatialBundle === 'function'")
    page.evaluate("() => {window.spatialTestWorld.objects[0].h=8;window.releaseSpatialBundle();delete window.releaseSpatialBundle;}")
    expect(panel.locator("[data-spatial-stale]")).to_be_visible(timeout=30000)
    expect(save).to_be_disabled()
    assert not downloads, "A map change while the worker bundles the previous review must suppress the download"
    page.remove_listener("download", track_download)
    page.evaluate("() => {window.spatialTestCleanup();delete window.spatialTestWorld;delete window.spatialTestController;delete window.spatialTestCleanup;}")


def run(browser, origin, name, width):
    page = browser.new_page(viewport={"width": width, "height": 920}, reduced_motion="reduce", accept_downloads=True)
    errors, writes = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("request", lambda request: writes.append(request.url) if request.method not in ("GET", "HEAD", "OPTIONS") else None)
    try:
        page.goto(origin + "/world/index.html?nosw=1&open=site-geometry", wait_until="domcontentloaded")
        panel = page.locator("#layer-panel-spatial")
        expect(panel).to_be_visible(timeout=15000)
        status = panel.locator("[data-spatial-status]")
        save = panel.locator("[data-spatial-download]")
        read = lambda: json.loads(panel.locator("[data-spatial-receipt]").text_content())
        page.evaluate("() => {window.testSpatialWorker=window.Worker;window.Worker=class{constructor(){throw Error('Authored spatial worker unavailable')}};}")
        panel.locator("[data-spatial-example]").click()
        expect(status).to_contain_text("Authored spatial worker unavailable")
        expect(panel.locator("[data-spatial-example]")).to_be_enabled()
        page.evaluate("() => {window.Worker=window.testSpatialWorker;delete window.testSpatialWorker;}")
        panel.locator("[data-spatial-example]").click()
        expect(status).to_contain_text("Authored intersection opened", timeout=30000)
        expect(save).to_be_enabled()
        receipt = read()
        assert receipt["execution"]["backend"] == "cpu" and receipt["execution"]["gpuExecuted"] is False
        assert receipt["qualification"]["physicalClearanceVerified"] is False
        assert receipt["stats"]["rayCounts"]["blocked"] > 0
        assert receipt["stats"]["rayCounts"]["unknown"] > 0
        assert receipt["stats"]["rayCounts"]["unobserved"] > 0
        assert panel.locator("[data-spatial-operation]").input_value() == "visibility"
        assert panel.locator("[data-spatial-range]").evaluate("e=>e.checkValidity()"), "The authored range must remain valid for a rerun"
        canvas = panel.locator("[data-spatial-canvas]")
        picture = Image.open(io.BytesIO(canvas.screenshot())).convert("RGB")
        assert max(ImageStat.Stat(picture).var) > 20, "The actual geometry preview is blank"
        assert len(picture.getcolors(picture.width * picture.height)) > 30
        canvas.screenshot(path=str(OUT / f"{name}-{width}-visibility.png"))
        assert page.evaluate("() => document.documentElement.scrollWidth<=innerWidth+2"), "Phone layout overflows the viewport"
        bounds = canvas.bounding_box()
        canvas.click(position={"x": bounds["width"] * .573, "y": bounds["height"] * .437})
        placed_x = float(panel.locator("[data-spatial-east]").input_value())
        placed_y = float(panel.locator("[data-spatial-north]").input_value())
        assert panel.locator("[data-spatial-east]").evaluate("e=>e.checkValidity()"), "Canvas placement must accept its decimal coordinates"
        expect(save).to_be_disabled()
        panel.locator("[data-spatial-heading]").fill("35")
        expect(save).to_be_disabled()
        expect(panel.locator("[data-spatial-dirty]")).to_be_visible()
        panel.locator("[data-spatial-run]").click()
        expect(save).to_be_enabled(timeout=30000)
        assert read()["settings"]["sensor"]["headingDeg"] == 35
        assert read()["settings"]["sensor"]["position"][:2] == [placed_x, placed_y]
        original = upload(panel, fixture())
        expect(status).to_contain_text("Layer opened", timeout=30000)
        expect(save).to_be_disabled()
        panel.locator("[data-spatial-operation]").select_option("union")
        panel.locator("[data-spatial-run]").click()
        expect(save).to_be_enabled(timeout=30000)
        assert abs(read()["stats"]["resultAreaM2"] - 21) < 1e-8
        assert read()["stats"]["resultFeatureCount"] == 1
        assert read()["source"]["sha256"] == hashlib.sha256(original).hexdigest()
        with page.expect_download() as saved:
            save.click()
        path = OUT / f"{name}-{width}-review.zip"
        saved.value.save_as(path)
        with zipfile.ZipFile(path) as archive:
            assert set(archive.namelist()) == {"source.json", "layer.json", "result.json", "review.json", "README.txt"}
            assert archive.read("source.json") == original
            exported = json.loads(archive.read("review.json"))
            for entry in exported["outputs"]:
                body = archive.read(entry["name"])
                assert len(body) == entry["bytes"]
                assert hashlib.sha256(body).hexdigest() == entry["sha256"]
            assert json.loads(archive.read("result.json"))["features"][0]["geometry"]["type"] in ("Polygon", "MultiPolygon")
        for operation, area in (("select", 24), ("clip", 14)):
            panel.locator("[data-spatial-operation]").select_option(operation)
            panel.locator("[data-spatial-mask]").select_option("mask")
            expect(save).to_be_disabled()
            panel.locator("[data-spatial-run]").click()
            expect(save).to_be_enabled(timeout=30000)
            assert abs(read()["stats"]["resultAreaM2"] - area) < 1e-8
        panel.locator("[data-spatial-operation]").select_option("buffer")
        panel.locator("[data-spatial-distance]").fill("0")
        panel.locator("[data-spatial-run]").click()
        expect(status).to_contain_text("non-zero buffer")
        expect(panel.locator("[data-spatial-review]")).to_be_visible()
        panel.locator("[data-spatial-distance]").fill("1")
        panel.locator("[data-spatial-run]").click()
        expect(save).to_be_enabled(timeout=30000)
        assert read()["stats"]["resultAreaM2"] > 24
        geographic = {"type": "FeatureCollection", "features": [polygon("geo", [[
            [-79.401, 43.65], [-79.400, 43.65], [-79.400, 43.651], [-79.401, 43.651], [-79.401, 43.65]
        ]], baseM=0, heightM=8)]}
        geographic_bytes = upload(panel, geographic, "wgs84")
        expect(status).to_contain_text("Layer opened", timeout=30000)
        expect(panel.locator("[data-spatial-run]")).to_be_disabled()
        expect(panel.locator("[data-spatial-project]")).to_be_enabled()
        expect(save).to_be_disabled()
        panel.locator("[data-spatial-origin-lon]").fill("-79.4")
        panel.locator("[data-spatial-origin-lat]").fill("43.65")
        panel.locator("[data-spatial-project]").click()
        expect(status).to_contain_text("Projection ready", timeout=30000)
        expect(panel.locator("[data-spatial-run]")).to_be_enabled()
        expect(save).to_be_disabled()
        panel.locator("[data-spatial-run]").click()
        expect(save).to_be_enabled(timeout=30000)
        projected = read()
        assert projected["source"]["sha256"] == hashlib.sha256(geographic_bytes).hexdigest()
        assert projected["workingCoordinates"]["projection"]["origin"] == [-79.4, 43.65]
        assert projected["workingCoordinates"]["units"] == "metres"
        malformed = fixture()
        malformed["features"][1]["id"] = "a"
        upload(panel, malformed)
        expect(status).to_contain_text("unique", timeout=30000)
        expect(panel.locator("[data-spatial-review]")).to_be_hidden()
        panel.evaluate("p=>{p.querySelector('[data-spatial-example]').click();p.querySelector('[data-spatial-cancel]').click();}")
        page.wait_for_timeout(300)
        expect(status).to_contain_text("Operation cancelled")
        expect(panel.locator("[data-spatial-review]")).to_be_hidden()
        panel.evaluate("p=>{p.querySelector('[data-spatial-example]').click();p.querySelector('[data-spatial-file]').dispatchEvent(new Event('change',{bubbles:true}));}")
        page.wait_for_timeout(300)
        expect(status).to_contain_text("Input changed")
        expect(panel.locator("[data-spatial-review]")).to_be_hidden()
        if width == 1360:
            source_map_binding(page)
        assert not errors, errors
        assert not writes, "Local spatial review must not upload source files"
        return {"browser": name, "width": width, "visibilityRendered": True, "topologyVerified": True,
                "projectionGated": True, "sourceZipVerified": True, "cancelled": True,
                "mapExportStaleness": width == 1360}
    except Exception:
        page.screenshot(path=str(OUT / f"{name}-{width}-failure.png"), full_page=True)
        (OUT / f"{name}-{width}-failure.txt").write_text(page.locator("body").inner_text()[-18000:])
        raise
    finally:
        page.close()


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
