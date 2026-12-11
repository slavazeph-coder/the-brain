"""Run real MuJoCo in a browser worker, retain evidence, and review it on phone/desktop."""
import argparse
import copy
from functools import partial
import json
from pathlib import Path
import re
from threading import Thread

from playwright.sync_api import expect, sync_playwright
from stereo_depth_browser_smoke import PUBLIC, QuietHandler, StaticServer
from workbench_browser_navigation import wait_for_workbench_document


def download(page, target):
    with page.expect_download() as saved:
        page.locator("#embodied-export").click()
    saved.value.save_as(target)
    return json.loads(target.read_text())


def check_native(study):
    assert study["schema"] == "brainsnn-embodied-study/v1"
    assert len(study["episodes"]) == 2 and len(study["pairs"]) == 1
    assert {e["controller"]["kind"] for e in study["episodes"]} == {"snn", "feedback"}
    for episode in study["episodes"]:
        assert episode["status"] == "completed"
        assert episode["runtime"]["engine"] == "mujoco"
        assert episode["runtime"]["physicsExecuted"] is True
        assert episode["runtime"]["backend"] == "single-thread WebAssembly"
        assert episode["evidence"]["physicalRobot"] is False
        assert episode["evidence"]["biological"] is False
        assert len(episode["frames"]) == 201
        assert episode["metrics"]["heldAfterRelease"] is True
        assert episode["metrics"]["peakNormalForceN"] > 0.5
        assert episode["metrics"]["forceLimitViolations"] == 0
        assert episode["frames"][-1]["observation"]["supportPositionM"][2] < 0
        if episode["controller"]["kind"] == "snn":
            assert episode["metrics"]["neuralSpikeCount"] > 0
        else:
            assert episode["metrics"]["neuralSpikeCount"] == 0


def exercise(engine, origin, output, width):
    flags = {"args": ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"]} if engine.name == "chromium" else {}
    browser = engine.launch(headless=True, **flags)
    page = browser.new_page(viewport={"width": width, "height": 950}, accept_downloads=True, reduced_motion="reduce")
    errors, writes = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))

    def read_only(route):
        if route.request.method not in ("GET", "HEAD", "OPTIONS"):
            writes.append(route.request.url)
            route.abort()
        else:
            route.continue_()

    page.route("**/*", read_only)
    prefix = f"{engine.name}-{width}"
    try:
        page.goto(origin + "/world/touch-lab.html?nosw=1", wait_until="domcontentloaded")
        status = page.locator("#embodied-status")
        page.locator("#embodied-compare").click()
        expect(status).to_contain_text("Native MuJoCo trial complete", timeout=90_000)
        expect(page.locator("#embodied-comparison tbody tr")).to_have_count(2)
        expect(page.locator("#embodied-view")).to_have_attribute("data-renderer", "webgl" if engine.name == "chromium" else re.compile("webgl|projection"))
        study = download(page, output / f"{prefix}-native.json")
        check_native(study)
        expect(page.locator("#embodied-neural")).to_contain_text(f'{study["episodes"][-1]["metrics"]["neuralSpikeCount"]} in the episode')
        view = page.locator("#embodied-view")
        initial = view.screenshot()
        page.locator("#embodied-timeline").evaluate("el => {el.value=200;el.dispatchEvent(new Event('input'));}")
        expect(page.locator("#embodied-time")).to_have_text("4.00 s")
        assert initial != view.screenshot(), "The view must render actual changing body poses."
        expect(page.locator("#embodied-observation")).to_contain_text("contacts")
        page.locator("#embodied-play").click()
        expect(page.locator("#embodied-play")).to_have_text("Pause replay")
        page.locator("#embodied-play").click()
        expect(page.locator("#embodied-play")).to_have_text("Play replay")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), "Page overflows on phone."
        page.locator("#embodied").screenshot(path=str(output / f"{prefix}.png"))

        # Saved data is reviewed, never silently re-executed on reload.
        page.reload(wait_until="domcontentloaded")
        expect(status).to_contain_text("Previous recorded trial restored", timeout=20_000)
        expect(page.locator("#embodied-comparison tbody tr")).to_have_count(2)
        page.locator("#embodied-mass").select_option("0.12")
        expect(status).to_contain_text("retains its original conditions")
        assert download(page, output / f"{prefix}-unchanged.json")["episodes"][0]["task"]["massKg"] == 0.08
        # Hold the real file read at a promise boundary: import is busy, but
        # Cancel must not pretend a native worker can cancel this operation.
        page.evaluate("""() => {
          const original=File.prototype.text;
          const descriptor=Object.getOwnPropertyDescriptor(File.prototype,'text');
          window.__restoreEmbodiedFileRead=() => {
            if(descriptor)Object.defineProperty(File.prototype,'text',descriptor);
            else delete File.prototype.text;
            delete window.__releaseEmbodiedFileRead;
            delete window.__restoreEmbodiedFileRead;
          };
          File.prototype.text=function() {
            if(this.name!=='held-native.json')return original.call(this);
            return new Promise(resolve => {
              window.__releaseEmbodiedFileRead=() => resolve(original.call(this));
            });
          };
        }""")
        try:
            page.locator("#embodied-import").set_input_files({"name": "held-native.json", "mimeType": "application/json", "buffer": json.dumps(study).encode()})
            page.wait_for_function("typeof window.__releaseEmbodiedFileRead === 'function'")
            expect(page.locator("#embodied-run")).to_be_disabled()
            expect(page.locator("#embodied-cancel")).to_be_disabled()
            unchanged_status = status.inner_text()
            page.locator("#embodied-cancel").evaluate("el => el.click()")
            expect(status).to_have_text(unchanged_status)
            page.evaluate("window.__releaseEmbodiedFileRead()")
            expect(status).to_contain_text("trace and metrics verified", timeout=20_000)
        finally:
            page.evaluate("window.__restoreEmbodiedFileRead?.()")
        bad = copy.deepcopy(study)
        bad["episodes"][0]["metrics"]["peakNormalForceN"] += 1
        page.locator("#embodied-import").set_input_files({"name": "changed.json", "mimeType": "application/json", "buffer": json.dumps(bad).encode()})
        expect(status).to_contain_text("Episode metrics differ from the recorded trace")
        assert download(page, output / f"{prefix}-retained.json") == study

        # Exercise the persisted-page lifecycle deterministically; this checks
        # our recovery handlers, not the browser's discretionary cache policy.
        # Leave immediately after starting: no new episode is allowed to replace
        # the previously retained record when the worker is terminated.
        page.evaluate("""() => {
          document.getElementById('embodied-run').click();
          window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));
          window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
        }""")
        expect(status).to_contain_text("Trial stopped when leaving this page")
        expect(page.locator("#embodied-run")).to_be_enabled()
        expect(page.locator("#embodied-cancel")).to_be_disabled()
        expect(view.locator("canvas,svg")).to_have_count(1)
        assert download(page, output / f"{prefix}-returned.json") == study

        # Cancel at the first visible worker update, before the next control interval.
        page.evaluate("""() => {
          const status=document.getElementById('embodied-status');
          const observer=new MutationObserver(() => {
            if(status.textContent.startsWith('Running ')) {
              observer.disconnect();document.getElementById('embodied-cancel').click();
            }
          });observer.observe(status,{childList:true,subtree:true});
        }""")
        page.locator("#embodied-run").click()
        expect(status).to_contain_text("Cancelled; completed prefix retained", timeout=30_000)
        interrupted = download(page, output / f"{prefix}-cancelled.json")
        assert interrupted["episodes"][0]["status"] == "failed"
        assert interrupted["episodes"][0]["metrics"]["durationS"] < 4
        assert interrupted["pairs"] == []

        page.locator("#embodied-recorded").click()
        expect(status).to_contain_text("no new trial was run", timeout=20_000)
        expect(page.locator("#embodied-comparison tbody tr")).to_have_count(2)
        page.locator("#embodied-recorded-source").select_option("sorosimpp")
        page.locator("#embodied-recorded").click()
        expect(status).to_contain_text("SoRoSim++ comparison opened", timeout=20_000)
        soft = download(page, output / f"{prefix}-sorosim.json")
        assert len(soft["episodes"]) == 2 and len(soft["pairs"]) == 1
        assert all(e["runtime"]["engine"] == "sorosimpp" and e["metrics"]["heldAfterRelease"] for e in soft["episodes"])
        assert len(soft["episodes"][1]["frames"][-1]["observation"]["geometry"]["pads"]) == 2
        page.locator("#embodied-timeline").evaluate("el => {el.value=200;el.dispatchEvent(new Event('input'));}")
        page.locator("#embodied").screenshot(path=str(output / f"{prefix}-sorosim.png"))
        page.goto(origin + "/world/?open=touch-lab&nosw=1", wait_until="domcontentloaded")
        wait_for_workbench_document(page, "/world/touch-lab.html")
        inside = page.frame_locator("#studio-workbench-frame")
        expect(inside.locator("#embodied-heading")).to_have_text("Closed-loop grip trial")
        expect(inside.locator("#embodied-status")).to_contain_text("Previous recorded trial restored", timeout=20_000)
        assert not errors and not writes, (errors, writes)
        print(f"{prefix}: native matched loop, replay, import, tamper rejection, cancellation, persisted-page recovery, persistence and Workspace entry passed.", flush=True)
    finally:
        browser.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path, default=Path("output/playwright/world/embodied"))
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    server = StaticServer(("127.0.0.1", 0), partial(QuietHandler, directory=str(PUBLIC)))
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        with sync_playwright() as playwright:
            for name in ("chromium", "webkit"):
                for width in (1360, 390):
                    exercise(getattr(playwright, name), f"http://127.0.0.1:{server.server_port}", args.out, width)
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


if __name__ == "__main__":
    main()
