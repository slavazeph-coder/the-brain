"""Actual browser/worker appearance review; authored inputs, never field qualification."""
import argparse
from functools import partial
from hashlib import sha256
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
import json
import os
from pathlib import Path
import struct
from threading import Thread
import zipfile

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
PUBLIC = ROOT / os.environ.get("WORLD_WEB_ROOT", "brainsnn-r3f-app/public")


class QuietHandler(SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_args):
        pass

    def handle(self):
        try:
            super().handle()
        except (BrokenPipeError, ConnectionResetError):
            pass


class StaticServer(ThreadingHTTPServer):
    request_queue_size = 128


def upload(page, selector, name, contents, mime="application/json"):
    page.locator(selector).set_input_files({"name": name, "mimeType": mime, "buffer": contents})


def open_input(page, contents, name="appearance-input.json", replay=False):
    upload(page, "[data-appearance-file]", name, contents)
    expect(page.locator("[data-appearance-status]")).to_contain_text(
        "Saved review verified." if replay else "Input matched to the original asset.", timeout=60_000
    )
    expect(page.locator("[data-appearance-run]")).to_be_enabled()


def run_repair(page):
    page.locator("[data-appearance-run]").click()
    expect(page.locator("[data-appearance-status]")).to_contain_text("Appearance review ready.", timeout=60_000)
    expect(page.locator("[data-appearance-export]")).to_be_enabled()


def pixel_hashes(page):
    return page.evaluate("""async () => {
      const result={};
      const sha=async values=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',values)),n=>n.toString(16).padStart(2,'0')).join('');
      for(const key of ['original','reprojected','repaired','coverage','conflict']){
        const c=document.querySelector(`[data-appearance-canvas="${key}"]`),pixels=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
        const mask=key==='coverage'||key==='conflict',values=new Uint8Array(c.width*c.height*(mask?1:3));
        for(let i=0;i<c.width*c.height;i++){
          if(pixels[i*4+3]!==255)throw Error('Unexpected transparent review pixel');
          if(mask)values[i]=pixels[i*4]===(key==='coverage'?61:255)?1:0;
          else values.set(pixels.subarray(i*4,i*4+3),i*3);
        }
        result[key]={width:c.width,height:c.height,sha256:await sha(values)};
      }
      return result;
    }""")


def original_viewer_hash(page):
    return page.locator("#asset-canvas").evaluate("""async c=>{
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      const gl=c.getContext('webgl2'),pixels=new Uint8Array(c.width*c.height*4);
      gl.readPixels(0,0,c.width,c.height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
      if(gl.getError()!==gl.NO_ERROR)throw Error('Original 3D framebuffer unavailable');
      return {width:c.width,height:c.height,sha256:Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',pixels)),n=>n.toString(16).padStart(2,'0')).join('')};
    }""")


def bundle(page, output):
    with page.expect_download() as pending:
        page.locator("[data-appearance-export]").click()
    download = pending.value
    assert download.failure() is None
    assert download.suggested_filename == "appearance-repair-review.zip"
    download.save_as(output)
    with zipfile.ZipFile(BytesIO(output.read_bytes())) as archive:
        names = set(archive.namelist())
        source_name = next(name for name in names if name.startswith("source."))
        assert names == {source_name, "appearance-input.json", "appearance-review.json", "README.txt"}, names
        source = archive.read(source_name)
        manifest = archive.read("appearance-input.json")
        review = archive.read("appearance-review.json")
    receipt = json.loads(review)
    assert receipt["source"]["sha256"] == sha256(source).hexdigest()
    assert receipt["source"]["bytes"] == len(source)
    assert receipt["inputSha256"] == sha256(manifest).hexdigest()
    assert receipt["inputBytes"] == len(manifest)
    assert receipt["inputJson"].encode() == manifest
    for claim in ("geometryModified", "learnedModelExecuted", "metricAccuracyVerified", "physicalRobotValidated", "sourceRegistrationVerified"):
        assert receipt["result"]["diagnostics"][claim] is False, claim
    return source_name, source, manifest, review, receipt


def check_pixels_against_receipt(pixels, receipt):
    for name, raster in (("original", "originalRgb"), ("reprojected", "reprojectedRgb"), ("repaired", "repairedRgb"), ("coverage", "coverageMask"), ("conflict", "conflictMask")):
        assert pixels[name]["sha256"] == receipt["result"]["rasters"][raster]["sha256"], name
        assert (pixels[name]["width"], pixels[name]["height"]) == (receipt["result"]["width"], receipt["result"]["height"])


def splat_fixture():
    # Authored nondegenerate visible sample grid; tests file binding, not image/scene accuracy.
    return b"".join(struct.pack("<6f8B", x * .25, y * .25, 0., .07, .07, .07,
                                90 + x * 30, 110 + y * 30, 180, 255, 255, 128, 128, 128)
                    for x in range(3) for y in range(3))


def check_other_source_formats(page, manifest, output, name, width):
    files = [("binding.splat", splat_fixture()), ("service-cabinet.glb", (PUBLIC / "world/forma/service-cabinet.glb").read_bytes())]
    for filename, contents in files:
        upload(page, "#asset", filename, contents, "application/octet-stream")
        expect(page.locator("#viewer-status")).to_contain_text(filename, timeout=60_000)
        expect(page.locator("[data-appearance-file]")).to_be_enabled()
        expect(page.locator("[data-appearance-review]")).to_be_hidden()
        fixture = json.loads(manifest)
        fixture["source"] = {"name": filename, "bytes": len(contents), "sha256": sha256(contents).hexdigest()}
        fixture["provenance"]["description"] = "Authored source-format binding regression; camera images are separate authored test observations."
        raw = json.dumps(fixture).encode()
        open_input(page, raw)
        run_repair(page)
        pixels = pixel_hashes(page)
        saved = bundle(page, output / f"{name}-{width}-{Path(filename).suffix[1:]}.zip")
        assert saved[1] == contents and saved[2] == raw
        check_pixels_against_receipt(pixels, saved[4])
        # The GLB branch must retain exact bytes and invalidate its matching review on an axis change.
        page.locator("#flip").click()
        expect(page.locator("[data-appearance-file]")).to_be_disabled()
        expect(page.locator("[data-appearance-review]")).to_be_hidden()
        page.locator("#flip").click()
        expect(page.locator("[data-appearance-file]")).to_be_enabled()
        open_input(page, saved[3], "appearance-review.json", replay=True)
        run_repair(page)
        assert pixel_hashes(page) == pixels


def verify_flow(page, origin, output, name, width):
    errors, uploads, workers = [], [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("request", lambda request: uploads.append(request.url) if request.method in ("POST", "PUT", "PATCH") else None)
    page.on("worker", lambda worker: workers.append(worker.url))
    page.add_init_script("""(() => {
      const NativeWorker=window.Worker;window.appearanceWorkerLog=[];
      window.Worker=class extends NativeWorker{
        constructor(url,options){super(url,options);this.isAppearance=String(url).includes('appearance-repair-worker.mjs');if(this.isAppearance)window.appearanceWorkerLog.push({kind:'created'});}
        postMessage(value,...rest){if(this.isAppearance)window.appearanceWorkerLog.push({kind:'sent',operation:value.operation});return super.postMessage(value,...rest);}
        terminate(){if(this.isAppearance)window.appearanceWorkerLog.push({kind:'terminated'});return super.terminate();}
      };
    })();""")
    page.goto(origin + "/world/splat.html?nosw=1#appearance-repair", wait_until="domcontentloaded")
    page.locator("[data-appearance-example]").click()
    expect(page.locator("[data-appearance-status]")).to_contain_text("Appearance review ready.", timeout=60_000)
    expect(page.locator("[data-appearance-provenance]")).to_contain_text("Authored example")
    expect(page.locator("[data-appearance-canvas]")).to_have_count(5)
    for key in ("original", "reprojected", "repaired", "coverage", "conflict"):
        expect(page.locator(f'[data-appearance-canvas="{key}"]')).to_be_visible()
    assert any("appearance-repair-worker.mjs" in url for url in workers), workers
    pixels = pixel_hashes(page)
    assert pixels["original"]["sha256"] != pixels["repaired"]["sha256"], "Authored repair must change visible camera-image pixels"
    saved = bundle(page, output / f"{name}-{width}-review.zip")
    source_name, source, manifest, review, receipt = saved
    check_pixels_against_receipt(pixels, receipt)
    assert receipt["result"]["summary"]["repairedPixels"] > 0

    # Rendering/rerunning this panel must not alter the original 3D framebuffer or tour source.
    original = original_viewer_hash(page)
    open_input(page, manifest)
    run_repair(page)
    assert original_viewer_hash(page) == original, "Appearance comparison altered the original 3D view"
    page.locator("[data-tour-add]").click()
    page.locator("[data-tour-add]").click()
    with page.expect_download() as pending:
        page.locator("[data-tour-export]").click()
    tour = json.loads(pending.value.path().read_bytes())
    assert tour["source"]["sha256"] == sha256(source).hexdigest(), tour["source"]

    # Terminate an actual queued run before its worker reply can reach the main event loop.
    before = page.evaluate("window.appearanceWorkerLog.filter(x=>x.kind==='terminated').length")
    page.evaluate("""() => {document.querySelector('[data-appearance-run]').click();document.querySelector('[data-appearance-cancel]').click();}""")
    expect(page.locator("[data-appearance-status]")).to_contain_text("Appearance repair cancelled.")
    expect(page.locator("[data-appearance-export]")).to_be_disabled()
    assert page.evaluate("window.appearanceWorkerLog.filter(x=>x.kind==='terminated').length") == before + 1
    run_repair(page)
    assert pixel_hashes(page) == pixels

    # Export uses exact source bytes. A different selected filename is permitted when bytes match.
    upload(page, "#asset", "renamed.ply", source, "application/octet-stream")
    expect(page.locator("#viewer-status")).to_contain_text("renamed.ply")
    expect(page.locator("[data-appearance-review]")).to_be_hidden()
    open_input(page, review, "appearance-review.json", replay=True)
    run_repair(page)
    assert pixel_hashes(page) == pixels
    expect(page.locator("[data-appearance-status]")).to_contain_text("Saved review reproduced")

    bad_review = json.loads(review)
    bad_review["result"]["summary"]["repairedPixels"] += 1
    upload(page, "[data-appearance-file]", "edited-review.json", json.dumps(bad_review).encode())
    expect(page.locator("[data-appearance-status]")).to_contain_text("Appearance input rejected:")
    expect(page.locator("[data-appearance-review]")).to_be_hidden()
    expect(page.locator("[data-appearance-export]")).to_be_disabled()
    bad_input = json.loads(manifest)
    bad_input["source"]["sha256"] = "0" * 64
    upload(page, "[data-appearance-file]", "wrong-source.json", json.dumps(bad_input).encode())
    expect(page.locator("[data-appearance-status]")).to_contain_text("does not match the exact original source bytes")

    open_input(page, manifest)
    run_repair(page)
    page.locator("#flip").click()
    expect(page.locator("[data-appearance-review]")).to_be_hidden()
    expect(page.locator("[data-appearance-file]")).to_be_disabled()
    page.locator("#flip").click()
    expect(page.locator("[data-appearance-file]")).to_be_enabled()
    open_input(page, manifest)
    run_repair(page)
    page.locator("[data-objectify-select]").click()
    expect(page.locator("[data-appearance-review]")).to_be_hidden()
    expect(page.locator("[data-appearance-file]")).to_be_disabled()
    canvas = page.locator("#asset-canvas")
    canvas.scroll_into_view_if_needed()
    box = canvas.bounding_box()
    assert box
    page.mouse.move(box["x"] + 3, box["y"] + 3)
    page.mouse.down()
    page.mouse.move(box["x"] + box["width"] - 3, box["y"] + box["height"] - 3, steps=5)
    page.mouse.up()
    expect(page.locator("[data-objectify-selection]")).not_to_contain_text("No samples selected")
    page.locator("[data-objectify-name]").fill("Authored review selection")
    page.locator("[data-objectify-reviewed]").check()
    page.locator("[data-objectify-create]").click()
    page.locator("[data-objectify-tx]").fill("0.5")
    page.locator("[data-objectify-apply]").click()
    expect(page.locator("[data-appearance-export]")).to_be_disabled()
    expect(page.locator("[data-appearance-file]")).to_be_disabled()
    page.locator("[data-objectify-reset]").click()
    expect(page.locator("[data-appearance-file]")).to_be_enabled()

    # Hold a real File stream while replacing the source. The pending read must be cancelled.
    page.evaluate("""() => {
      window.appearanceOriginalStream=File.prototype.stream;window.appearanceReadStarted=false;window.appearanceReadCancelled=0;
      File.prototype.stream=function(){if(this.name!=='held-appearance.json')return window.appearanceOriginalStream.call(this);
        return new ReadableStream({start(c){c.enqueue(new Uint8Array([123,34]));window.appearanceReadStarted=true;},cancel(){window.appearanceReadCancelled++;}});};
    }""")
    upload(page, "[data-appearance-file]", "held-appearance.json", manifest)
    page.wait_for_function("window.appearanceReadStarted")
    page.locator("[data-scan-example=studio]").click()
    page.wait_for_function("window.appearanceReadCancelled===1")
    expect(page.locator("#viewer-status")).to_contain_text("Empty studio ready")
    expect(page.locator("[data-appearance-review]")).to_be_hidden()
    expect(page.locator("[data-appearance-export]")).to_be_disabled()
    page.evaluate("() => { File.prototype.stream = window.appearanceOriginalStream; }")
    upload(page, "[data-appearance-file]", "previous-source.json", manifest)
    expect(page.locator("[data-appearance-status]")).to_contain_text("does not match the exact original source bytes")

    check_other_source_formats(page, manifest, output, name, width)
    page.locator("[data-appearance-example]").click()
    expect(page.locator("[data-appearance-status]")).to_contain_text("Appearance review ready.", timeout=60_000)
    if width == 390:
        page.set_viewport_size({"width": 320, "height": 844})
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 2"), "320px horizontal overflow"
        page.set_viewport_size({"width": 390, "height": 844})
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 2"), "Horizontal overflow"
    page.locator("#appearance-repair").screenshot(path=str(output / f"{name}-{width}-appearance.png"))

    page.goto(origin + "/world/index.html?nosw=1&open=appearance-repair", wait_until="domcontentloaded")
    expect(page.locator("#studio-workbench")).to_be_visible(timeout=30_000)
    frame = page.frame_locator("#studio-workbench-frame")
    expect(frame.locator("[data-appearance-example]")).to_be_visible(timeout=30_000)
    assert frame.locator("body").evaluate("() => location.pathname+location.hash") == "/world/splat.html#appearance-repair"
    frame.locator("[data-appearance-example]").click()
    expect(frame.locator("[data-appearance-status]")).to_contain_text("Appearance review ready.", timeout=60_000)
    assert not uploads, uploads
    assert not errors, errors
    print(f"{name} {width}: actual worker/canvas hashes, cancel/restart, exact ZIP replay, tamper/source rejection, stream cancellation, edit/axis invalidation, PLY/SPLAT/GLB binding, unchanged 3D capture, Workspace and responsive layout passed", flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path, default=Path("output/playwright/world/appearance-repair"))
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    server = StaticServer(("127.0.0.1", 0), partial(QuietHandler, directory=str(PUBLIC)))
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    origin = f"http://127.0.0.1:{server.server_port}"
    try:
        with sync_playwright() as playwright:
            for name in (value.strip() for value in os.environ.get("WORLD_BROWSERS", "chromium,webkit").split(",") if value.strip()):
                options = {"headless": True}
                if name == "chromium":
                    options["args"] = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"]
                    if os.environ.get("PLAYWRIGHT_CHROMIUM_PATH"):
                        options["executable_path"] = os.environ["PLAYWRIGHT_CHROMIUM_PATH"]
                browser = getattr(playwright, name).launch(**options)
                try:
                    for width in (1360, 390):
                        mobile = width == 390
                        context = browser.new_context(viewport={"width": width, "height": 844 if mobile else 900}, reduced_motion="reduce", accept_downloads=True, is_mobile=mobile, has_touch=mobile)
                        page = context.new_page()
                        try:
                            verify_flow(page, origin, args.out, name, width)
                        except Exception:
                            page.screenshot(path=str(args.out / f"{name}-{width}-failure.png"), full_page=True)
                            raise
                        finally:
                            context.close()
                finally:
                    browser.close()
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)


if __name__ == "__main__":
    main()
