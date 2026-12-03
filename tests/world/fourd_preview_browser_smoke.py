"""Open real converter output, reject tampering, and cancel an import in the UI.

The source clip below is authored numeric data matching the reviewed exporter
contract. This test does not run model inference or qualify CUDA/physical scale.
"""
import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import importlib.util
import json
import os
from pathlib import Path
import shutil
import struct
from tempfile import TemporaryDirectory
from threading import Thread

import numpy as np
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
PUBLIC = ROOT / "brainsnn-r3f-app/public"
spec = importlib.util.spec_from_file_location("fourd_converter", ROOT / "scripts/world-4danything/convert_preview.py")
converter = importlib.util.module_from_spec(spec)
spec.loader.exec_module(converter)


def make_previews(folder):
    recon = folder / "clip/recon"
    for space in ("object", "camera"):
        (recon / space).mkdir(parents=True)
    names = [f"{i:04d}.png" for i in range(4)]
    ids = np.arange(32, dtype=np.float32)
    canonical = np.stack(((ids % 4 - 1.5) * .12, (ids // 4 - 3.5) * .1, np.sin(ids) * .06), axis=1)
    tracks = np.stack([canonical + np.array([i * .15, 0, 0], dtype=np.float32) for i in range(4)])
    camera = tracks * np.float32(1.5) + np.array([.2, .1, .8], dtype=np.float32)
    np.savez_compressed(recon / "tracks.npz", object=tracks, camera=camera, canonical=canonical)
    (recon / "meta.json").write_text(json.dumps({"num_frames": 4, "frames": names}))
    (recon / "layout.json").write_text(json.dumps({"frames": names, "layout": [
        {"rotation_wxyz": [1, 0, 0, 0], "translation": [.2, .1, .8], "scale": [1.5, 1.5, 1.5]}
        for _ in names]}))
    properties = ["x", "y", "z", "nx", "ny", "nz", "f_dc_0", "f_dc_1", "f_dc_2", "opacity",
                  "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3"]
    header = ("ply\nformat binary_little_endian 1.0\nelement vertex 32\n" +
              "".join(f"property float {name}\n" for name in properties) + "end_header\n").encode()
    for space, positions in (("object", tracks), ("camera", camera)):
        for frame, xyzs in enumerate(positions):
            data = b"".join(struct.pack("<17f", *xyz, 0, 0, 0, .2, .5, .8, 2, -3, -3, -3, 1, 0, 0, 0)
                            for xyz in xyzs)
            (recon / space / f"{frame:04d}.ply").write_bytes(header + data)
        converter.convert(folder / "clip", folder / space, fps=4, space=space, max_points=16)
    bad = folder / "tampered"
    shutil.copytree(folder / "object", bad)
    altered = bytearray((bad / "frame_000003.ply").read_bytes())
    altered[-1] ^= 1
    (bad / "frame_000003.ply").write_bytes(altered)


def preview_files(folder):
    return [str(folder / "4danything-receipt.json"), str(folder / "export_meta.json"),
            *[str(file) for file in sorted(folder.glob("frame_*.ply"), reverse=True)]]


def verify(browser, origin, folder, output, width):
    page = browser.new_page(viewport={"width": width, "height": 900}, reduced_motion="reduce")
    errors, writes = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("request", lambda request: writes.append(request.method) if request.method not in ("GET", "HEAD", "OPTIONS") else None)
    page.goto(origin + "/world/index.html?nosw=1", wait_until="domcontentloaded")
    expect(page.locator("[data-layer-tab=open4dgs]")).to_be_attached()
    page.locator("#tab-world").click()
    page.get_by_role("tab", name="Watch a moving scene").click()
    panel = page.locator("#layer-panel-open4dgs")
    chooser = panel.locator("[data-open4dgs-files]")
    status = panel.locator("[data-open4dgs-status]")
    result = panel.locator("[data-open4dgs-result]")
    seek = panel.locator("[data-open4dgs-seek]")
    for space in ("object", "camera"):
        chooser.set_input_files(preview_files(folder / space))
        panel.locator("[data-open4dgs-import]").click()
        expect(status).to_contain_text("Local scene opened", timeout=15000)
        expect(panel.locator("[data-open4dgs-source]")).to_contain_text(space + " space")
        expect(panel.locator("[data-open4dgs-source]")).to_contain_text("unsigned receipt, metric scale and source model unverified")
        expect(panel.locator("[data-open4dgs-frame]")).to_contain_text("Frame 1 of 4")
        seek.press("End")
        expect(panel.locator("[data-open4dgs-frame]")).to_contain_text("Frame 4 of 4")
        panel.locator('[data-open4dgs-turn="right"]').click()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        assert panel.evaluate("element => element.scrollWidth <= Math.ceil(element.getBoundingClientRect().width) + 1")
    panel.screenshot(path=str(output / f"{browser.browser_type.name}-{width}-4d-preview.png"))

    chooser.set_input_files(preview_files(folder / "tampered"))
    panel.locator("[data-open4dgs-import]").click()
    expect(status).to_contain_text("frame hash mismatch")
    expect(result).to_be_hidden()
    expect(panel.locator("[data-open4dgs-play]")).to_be_disabled()
    expect(seek).to_be_disabled()
    expect(panel.locator("[data-open4dgs-source]")).to_have_text("")

    # Hold the first frame stream open so Clear must abort the actual pending
    # reader, not merely discard a result that already finished in the UI.
    page.evaluate("""() => {
      window.fourdReadState = {frames: [], cancelled: 0};
      window.fourdOriginalStream = File.prototype.stream;
      File.prototype.stream = function () {
        if (this.name.startsWith('frame_')) {
          window.fourdReadState.frames.push(this.name);
          return new ReadableStream({cancel() { window.fourdReadState.cancelled++; }});
        }
        return window.fourdOriginalStream.call(this);
      };
    }""")
    chooser.set_input_files(preview_files(folder / "object"))
    panel.locator("[data-open4dgs-import]").click()
    page.wait_for_function("window.fourdReadState.frames.length === 1")
    panel.locator("[data-open4dgs-clear]").click()
    expect(status).to_contain_text("Scene cleared")
    expect(result).to_be_hidden()
    page.wait_for_function("window.fourdReadState.cancelled === 1")
    assert page.evaluate("window.fourdReadState.frames") == ["frame_000000.ply"]
    page.evaluate("() => { File.prototype.stream = window.fourdOriginalStream; }")
    chooser.set_input_files(preview_files(folder / "object"))
    panel.locator("[data-open4dgs-import]").click()
    expect(status).to_contain_text("Local scene opened")
    panel.locator("[data-open4dgs-clear]").click()
    expect(result).to_be_hidden()
    assert not errors and not writes, (errors, writes)
    page.close()
    return {"browser": browser.browser_type.name, "width": width, "objectAndCameraImports": True,
            "tamperedFrameRejected": True, "cancelledReader": True, "networkWrites": 0,
            "authoredFixture": True, "modelInferenceExecuted": False, "cudaExecuted": False}


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--origin", help="Use an already running website")
    cli.add_argument("--output", type=Path, default=ROOT / "output/playwright/world/4danything")
    args = cli.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    server = None
    if args.origin:
        origin = args.origin.rstrip("/")
    else:
        class QuietHandler(SimpleHTTPRequestHandler):
            def log_message(self, *args):
                pass
        class StaticServer(ThreadingHTTPServer):
            request_queue_size = 128
        server = StaticServer(("127.0.0.1", 0), partial(QuietHandler, directory=str(PUBLIC)))
        Thread(target=server.serve_forever, daemon=True).start()
        origin = f"http://127.0.0.1:{server.server_port}"
    try:
        with TemporaryDirectory() as temporary, sync_playwright() as pw:
            folder = Path(temporary)
            make_previews(folder)
            results = []
            for name in os.environ.get("WORLD_BROWSERS", "chromium,webkit").split(","):
                options = {"headless": True}
                if binary := os.environ.get("PLAYWRIGHT_" + name.upper() + "_PATH"):
                    options["executable_path"] = binary
                browser = getattr(pw, name).launch(**options)
                try:
                    for width in (1360, 390):
                        results.append(verify(browser, origin, folder, args.output, width))
                finally:
                    browser.close()
                print(f"{name}: converted 4D previews, tamper rejection, import cancellation and mobile layout passed", flush=True)
            (args.output / "verification.json").write_text(json.dumps(results, indent=2) + "\n")
    finally:
        if server:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    main()
