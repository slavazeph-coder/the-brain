"""Actual WebGL material rendering and local source-bound review in Chromium/WebKit."""
import argparse
from functools import partial
from hashlib import sha256
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
import json
import os
from pathlib import Path
from threading import Thread
import zipfile

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
PUBLIC = ROOT / os.environ.get("WORLD_WEB_ROOT", "brainsnn-r3f-app/public")
PANEL = "#gaussian-material-review"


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


def canvas_pixels(canvas):
    # Compare rendered canvas pixels independently of the page's scroll compositor.
    canvas.scroll_into_view_if_needed()
    return canvas.evaluate("""element => new Promise(resolve => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(element.toDataURL())));
    })""")


def framebuffer_checks(page):
    result = page.evaluate("""async () => {
      const {createVisualViewer}=await import('./visual-viewer.mjs');
      const {displayDirectGGX}=await import('./gaussian-material-data.mjs');
      const canvas=document.createElement('canvas');
      canvas.style.cssText='position:fixed;left:0;top:0;width:320px;height:240px;z-index:100000';
      document.body.append(canvas);
      const viewer=createVisualViewer(canvas),gl=canvas.getContext('webgl2');
      const point=(x=0,z=0)=>[x,0,z,.18,.18,.04,.12,.18,.24,1,0,0,0,1];
      const view={eye:[0,0,4],target:[0,0,0],fov:60};
      const light={mode:'lit',lightDirection:[0,0,1],lightColor:[1,1,1],intensity:1,ambient:0};
      const material=(count=1)=>({normals:new Float32Array(Array.from({length:count},()=>[0,0,1]).flat()),linearAlbedo:new Float32Array(Array.from({length:count},()=>[.3,.5,.8]).flat()),roughness:new Float32Array(count).fill(1),metallic:new Float32Array(count),partIndex:new Float32Array(count),coverage:new Uint8Array(count).fill(1)});
      const pixels=()=>{const data=new Uint8Array(canvas.width*canvas.height*4);gl.readPixels(0,0,canvas.width,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,data);return data;};
      const pixel=(x,y)=>{const data=new Uint8Array(4);gl.readPixels(Math.floor(x),Math.floor(y),1,1,gl.RGBA,gl.UNSIGNED_BYTE,data);return Array.from(data.slice(0,3));};
      const centre=()=>pixel(canvas.width/2,canvas.height/2);
      const same=(a,b)=>a.length===b.length&&a.every((v,i)=>v===b[i]);
      try{
        const source=new Float32Array(point());source.set([.5,.5,.5],3);const unchanged=source.slice();
        viewer.setPoints(source,{kind:'gaussian-splat'});viewer.setView(view);
        const baseline=pixels();viewer.setGaussianMaterials(material());viewer.setGaussianMaterialView(light);
        const blocksBeforeFrame=viewer.getCaptureCanvas()===null;
        viewer.setView(view);const direct=centre();
        // Closed-form normal incidence, r=1, dielectric: (0.96*albedo+0.01)/pi.
        const srgb=x=>255*(x<=.0031308?12.92*x:1.055*x**(1/2.4)-.055);
        const expected=[.3,.5,.8].map(a=>srgb((.96*a+.01)/Math.PI));
        let snapshotBlocked=false;try{viewer.snapshot();}catch(e){snapshotBlocked=/original appearance/.test(e.message);}
        const grazingMaterial=material();grazingMaterial.roughness[0]=.5;viewer.setGaussianMaterials(grazingMaterial);
        const grazingView={eye:[4,0,.000004],target:[0,0,0],fov:60};viewer.setView(grazingView);const grazing=centre();
        const expectedGrazing=displayDirectGGX({normal:[0,0,1],viewDirection:grazingView.eye,lightDirection:[0,0,1],albedo:[.3,.5,.8],roughness:.5,metallic:0}).map(x=>x*255);
        viewer.setGaussianMaterials(material());
        viewer.setGaussianMaterialView({...light,lightDirection:[0,0,-1]});viewer.setView(view);const unlit=centre();
        viewer.setGaussianMaterialView({...light,mode:'albedo'});viewer.setView(view);const albedo=centre();
        viewer.setGaussianMaterialView({...light,mode:'original'});
        const exactRestore=same(baseline,pixels()),captureRestored=viewer.getCaptureCanvas()===canvas;
        viewer.setGaussianMaterialView(light);viewer.setView(view);
        viewer.setPoints(source,{kind:'gaussian-splat'});
        const oldPixelsBlocked=viewer.getCaptureCanvas()===null;
        viewer.setView(view);const replacementRestored=same(baseline,pixels())&&viewer.getCaptureCanvas()===canvas;

        const pair=new Float32Array([...point(-.7,-.25),...point(.7,.25)]),pairMaterial=material(2);
        pairMaterial.linearAlbedo.set([.8,0,0,0,.8,0]);pairMaterial.partIndex.set([0,1]);
        viewer.setPoints(pair,{kind:'gaussian-splat'});viewer.setGaussianMaterials(pairMaterial);
        viewer.setGaussianMaterialView({...light,mode:'albedo'});viewer.setView(view);
        const f=canvas.height/(2*Math.tan(Math.PI/6)),y=canvas.height/2;
        const frontA=pixel(canvas.width/2-.7*f/4.25,y),frontB=pixel(canvas.width/2+.7*f/3.75,y);
        viewer.setView({eye:[0,0,-4],target:[0,0,0],fov:60});
        const backA=pixel(canvas.width/2+.7*f/3.75,y),backB=pixel(canvas.width/2-.7*f/4.25,y);
        pairMaterial.coverage[0]=0;viewer.setGaussianMaterials(pairMaterial);viewer.setView(view);
        const missing=pixel(canvas.width/2-.7*f/4.25,y);
        viewer.setAppearanceLamp({position:[0,0,0],radius:2,strength:.8,tint:[1,1,1]});
        viewer.setView(view);const lampExclusive=viewer.getGaussianMaterialView().mode==='original'&&viewer.getCaptureCanvas()===null;
        viewer.setAppearanceLamp(null);
        return {direct,expected,grazing,expectedGrazing,unlit,albedo,blocksBeforeFrame,snapshotBlocked,exactRestore,captureRestored,oldPixelsBlocked,replacementRestored,
          frontA,frontB,backA,backB,missing,lampExclusive,sourceUnchanged:same(source,unchanged),glError:gl.getError()};
      }finally{viewer.destroy();canvas.remove();}
    }""")
    assert all(abs(actual - wanted) < 4 for actual, wanted in zip(result["direct"], result["expected"])), result
    assert all(abs(actual - wanted) < 4 for actual, wanted in zip(result["grazing"], result["expectedGrazing"])), result
    assert max(result["unlit"]) < 3, result
    assert all(result["albedo"][i] > result["direct"][i] for i in range(3)), result
    for key in ("blocksBeforeFrame", "snapshotBlocked", "exactRestore", "captureRestored", "oldPixelsBlocked", "replacementRestored", "lampExclusive", "sourceUnchanged"):
        assert result[key], (key, result)
    for key in ("frontA", "backA"):
        assert result[key][0] > 150 and result[key][1] < 5, (key, result)
    for key in ("frontB", "backB"):
        assert result[key][1] > 150 and result[key][0] < 5, (key, result)
    assert result["missing"][0] > 170 and result["missing"][1] < 60 and result["missing"][2] > 120, result
    assert result["glError"] == 0, result
    return result


def verify_flow(page, origin, output, name, width):
    errors, uploads = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("request", lambda request: uploads.append(request.url) if request.method in ("POST", "PUT", "PATCH") else None)
    page.goto(origin + "/world/splat.html?nosw=1#gaussian-material-review", wait_until="domcontentloaded")
    expect(page.locator("[data-material-example]")).to_be_visible()
    pixels = framebuffer_checks(page)
    page.locator("[data-material-example]").click()
    expect(page.locator("[data-material-status]")).to_contain_text("Materials ready.", timeout=60_000)
    expect(page.locator("[data-material-source]")).to_contain_text("598 source Gaussians")
    canvas, mode = page.locator("#asset-canvas"), page.locator("[data-material-mode]")
    page.locator("[data-tour-add]").click()
    page.locator("[data-material-turn=right]").click()
    page.locator("[data-tour-add]").click()
    expect(page.locator("[data-tour-play]")).to_be_enabled()
    original = canvas_pixels(canvas)
    mode.select_option("lit")
    expect(page.locator("[data-tour-play]")).to_be_disabled()
    expect(page.locator("[data-tour-video]")).to_be_disabled()
    lit = canvas_pixels(canvas)
    assert lit != original, "Actual material light must change framebuffer pixels"
    azimuth = page.locator('[data-material-light="azimuth"]')
    azimuth.press("Home")
    expect(azimuth).to_have_value("-180")
    expect(page.locator('[data-material-value="azimuth"]')).to_contain_text("-180")
    for value in ("albedo", "roughness", "metallic", "normals", "parts", "coverage"):
        mode.select_option(value)
        diagnostic = canvas_pixels(canvas)
        assert diagnostic != original, value
    page.locator("[data-material-original]").click()
    expect(mode).to_have_value("original")
    expect(page.locator("[data-tour-play]")).to_be_enabled()
    # The responsive canvas can redraw at another size as controls and notices reflow.
    # framebuffer_checks verifies exact RGBA restoration with a fixed camera and viewport.
    assert canvas_pixels(canvas) != diagnostic, "Restoring original appearance must clear the diagnostic preview"

    page.locator("#splat-appearance-lamp > summary").click()
    page.locator("[data-lamp-enabled]").check()
    mode.select_option("lit")
    expect(page.locator("[data-lamp-enabled]")).not_to_be_checked()
    page.locator("[data-lamp-enabled]").check()
    expect(mode).to_have_value("original")
    page.locator("[data-lamp-enabled]").uncheck()
    expect(page.locator("[data-tour-play]")).to_be_enabled()
    for proposal in ("authored-view-A", "authored-view-B"):
        page.locator(f'[data-material-proposal="{proposal}"]').check()
        expect(page.locator("[data-material-status]")).to_contain_text("Materials ready.")
    page.locator('[data-material-proposal="authored-view-C-conflict"]').check()
    expect(page.locator("[data-material-status]")).to_contain_text("56 conflicts")
    expect(page.locator("[data-material-warning]")).to_contain_text("baseline materials are retained")
    page.locator('[data-material-proposal="authored-view-C-conflict"]').uncheck()
    expect(page.locator("[data-material-status]")).to_contain_text("0 conflicts")
    mode.select_option("lit")
    with page.expect_download() as event:
        page.locator("[data-material-export]").click()
    archive_path = output / f"{name}-{width}-review.zip"
    event.value.save_as(archive_path)
    with zipfile.ZipFile(BytesIO(archive_path.read_bytes())) as archive:
        assert set(archive.namelist()) == {"source.ply", "original-materials.json", "reviewed-materials.json", "material-review.json", "README.txt"}
        source, sidecar, reviewed = (archive.read(item) for item in ("source.ply", "original-materials.json", "reviewed-materials.json"))
        receipt = json.loads(archive.read("material-review.json"))
    assert receipt["source"]["sha256"] == sha256(source).hexdigest()
    assert receipt["originalSidecar"]["sha256"] == sha256(sidecar).hexdigest()
    assert receipt["review"]["sha256"] == sha256(reviewed).hexdigest()
    assert receipt["acceptedProposalIds"] == ["authored-view-A", "authored-view-B"]
    for claim in ("geometryChanged", "materialModelExecuted", "albedoRecovered", "originalLightingRecovered", "shadowRaysTraced", "indirectLighting", "physicalValidation", "evidenceVerified"):
        assert receipt[claim] is False, claim
    assert receipt["lighting"]["mode"] == "lit"

    page.locator("#asset").set_input_files({"name": "source.ply", "mimeType": "application/octet-stream", "buffer": source})
    expect(page.locator("#viewer-status")).to_contain_text("source.ply")
    expect(page.locator("[data-material-review]")).to_be_hidden()
    page.locator("[data-material-file]").set_input_files({"name": "reviewed-materials.json", "mimeType": "application/json", "buffer": reviewed})
    expect(page.locator("[data-material-status]")).to_contain_text("Materials ready.", timeout=30_000)
    expect(page.locator('[data-material-proposal="authored-view-A"]')).to_be_checked()
    expect(page.locator('[data-material-proposal="authored-view-B"]')).to_be_checked()
    bad = json.loads(sidecar)
    bad["source"]["sha256"] = "0" * 64
    page.locator("[data-material-file]").set_input_files({"name": "mismatched.json", "mimeType": "application/json", "buffer": json.dumps(bad).encode()})
    expect(page.locator("[data-material-status]")).to_contain_text("Materials rejected:")
    expect(page.locator("[data-material-review]")).to_be_hidden()
    expect(page.locator("[data-material-export]")).to_be_disabled()

    # Hold a real File stream mid-read. Clear must cancel it, not merely hide its result.
    page.evaluate("""() => {
      window.originalMaterialStream=File.prototype.stream;window.materialReadStarted=false;window.materialReadCancelled=0;
      File.prototype.stream=function(){if(this.name!=='held-materials.json')return window.originalMaterialStream.call(this);
        return new ReadableStream({start(controller){controller.enqueue(new Uint8Array([123,34]));window.materialReadStarted=true;},cancel(){window.materialReadCancelled++;}});};
    }""")
    page.locator("[data-material-file]").set_input_files({"name": "held-materials.json", "mimeType": "application/json", "buffer": sidecar})
    page.wait_for_function("() => window.materialReadStarted")
    page.locator("[data-material-clear]").click()
    page.wait_for_function("() => window.materialReadCancelled === 1")
    expect(page.locator("[data-material-review]")).to_be_hidden()
    expect(page.locator("[data-material-export]")).to_be_disabled()
    page.evaluate("() => {window.materialReadStarted=false;}")
    page.locator("[data-material-file]").set_input_files({"name": "held-materials.json", "mimeType": "application/json", "buffer": sidecar})
    page.wait_for_function("() => window.materialReadStarted")
    page.locator("[data-scan-example=studio]").click()
    page.wait_for_function("() => window.materialReadCancelled === 2")
    expect(page.locator("#viewer-status")).to_contain_text("Empty studio ready")
    expect(page.locator("[data-material-review]")).to_be_hidden()
    expect(page.locator("[data-material-export]")).to_be_disabled()
    page.evaluate("() => {File.prototype.stream=window.originalMaterialStream;}")

    # A source replacement invalidates a fully loaded review and axis flips require a new binding.
    page.locator("#asset").set_input_files({"name": "source.ply", "mimeType": "application/octet-stream", "buffer": source})
    expect(page.locator("#viewer-status")).to_contain_text("source.ply")
    page.locator("[data-material-file]").set_input_files({"name": "materials.json", "mimeType": "application/json", "buffer": sidecar})
    expect(page.locator("[data-material-status]")).to_contain_text("Materials ready.")
    mode.select_option("lit")
    page.locator("#flip").click()
    expect(page.locator("[data-material-review]")).to_be_hidden()
    expect(page.locator("[data-material-file]")).to_be_disabled()
    page.locator("#flip").click()
    expect(page.locator("[data-material-file]")).to_be_enabled()
    page.locator("[data-scan-example=studio]").click()
    expect(page.locator("#viewer-status")).to_contain_text("Empty studio ready")
    expect(page.locator("[data-material-review]")).to_be_hidden()
    page.locator("[data-material-example]").click()
    expect(page.locator("[data-material-status]")).to_contain_text("Materials ready.")
    mode.select_option("lit")
    if width == 390:
        page.set_viewport_size({"width": 320, "height": 844})
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 2"), "320px horizontal overflow"
        page.locator("[data-material-turn=left]").click()
        page.set_viewport_size({"width": 390, "height": 844})
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 2"), "Horizontal overflow"
    page.screenshot(path=str(output / f"{name}-{width}-materials.png"), full_page=True)
    page.goto(origin + "/world/index.html?nosw=1&open=gaussian-materials", wait_until="domcontentloaded")
    expect(page.locator("#studio-workbench")).to_be_visible(timeout=30_000)
    frame = page.frame_locator("#studio-workbench-frame")
    expect(frame.locator("[data-material-example]")).to_be_visible(timeout=30_000)
    assert frame.locator("body").evaluate("() => location.pathname + location.hash") == "/world/splat.html#gaussian-material-review"
    frame.locator("[data-material-example]").click()
    expect(frame.locator("[data-material-status]")).to_contain_text("Materials ready.", timeout=30_000)
    frame.locator("[data-material-mode]").select_option("lit")
    expect(frame.locator("[data-material-review]")).to_be_visible()
    page.screenshot(path=str(output / f"{name}-{width}-workspace.png"), full_page=True)
    assert not uploads, uploads
    assert not errors, errors
    print(f"{name} {width}: actual GGX framebuffer/ordering, material diagnostics, proposal conflict/review, source-bound ZIP round trip, tamper rejection, stream cancellation, axis/source invalidation and no uploads passed; pixels={pixels['direct']}", flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path, default=Path("output/playwright/world/gaussian-materials"))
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
                        context = browser.new_context(
                            viewport={"width": width, "height": 844 if mobile else 900},
                            reduced_motion="reduce",
                            accept_downloads=True,
                            is_mobile=mobile,
                            has_touch=mobile,
                        )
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
