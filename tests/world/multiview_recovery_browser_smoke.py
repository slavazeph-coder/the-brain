"""Interactive camera recovery with local replay, incremental intake and revocation."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright

PUBLIC = Path(__file__).resolve().parents[2] / "brainsnn-r3f-app/public"


def exercise(page, url):
    errors = []
    page.on("pageerror", lambda err: errors.append(str(err)))
    page.goto(url)
    box = page.locator("#authorized")
    status = page.locator("#recovery-status")
    file = page.locator("#recovery-input")
    save = page.locator("#recovery-save")
    run = page.locator("#recovery-run")
    views = page.locator("#recovery-views")
    scrub = page.locator("#recovery-scrub")
    expect(file).to_be_disabled()
    page.locator("#recovery-demo").click()
    expect(status).to_contain_text("Authored example", timeout=20000)
    expect(status).to_contain_text("2 pose corrections")
    expect(views).to_contain_text("cam-c · recovered")
    expect(views).to_contain_text("Before")
    expect(views).to_contain_text("After")
    expect(views).to_contain_text("cam-d · witness")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth+1")
    expect(page.locator("#recovery-refs input[value=cam-d]")).to_be_disabled()
    image = page.locator("#recovery-plot").evaluate("e=>e.toDataURL()")
    page.locator("#recovery-jump").select_option("7")
    expect(scrub).to_have_value("7")
    expect(views).to_contain_text("cam-c · excluded")
    scrub.fill("8")
    expect(views).to_contain_text("cam-c · missing")
    assert page.locator("#recovery-plot").evaluate("e=>e.toDataURL()") != image
    play = page.locator("#recovery-play")
    play.click()
    expect(play).to_have_text("Pause")
    play.click()
    expect(play).to_have_text("Play frames")
    with page.expect_download() as result:
        save.click()
    bundle = json.loads(result.value.path().read_bytes())
    data = json.loads(bundle["sourceText"])
    report = bundle["report"]
    assert report["referenceCameraIds"] == ["cam-a", "cam-b"]
    assert report["recovery"]["corrections"] == 2
    assert report["physicalValidated"] is False
    page.locator("#recovery-refs input[value=cam-a]").uncheck()
    expect(save).to_be_disabled()
    expect(page.locator("#recovery-results")).to_be_hidden()
    run.click()
    expect(status).to_contain_text("Recovery rejected")
    page.locator("#recovery-calibrate").click()
    expect(status).to_contain_text("Initial poses solved 1")
    expect(views).to_contain_text("Initial pose solved")
    box.check()
    raw = bundle["sourceText"].encode()
    file.set_input_files({"name":"local.json", "mimeType":"application/json", "buffer":raw})
    expect(status).to_contain_text("Confirm the fixed views")
    run.click()
    expect(status).to_contain_text("Local evidence")
    expect(save).to_be_enabled()
    frames = data.pop("frames")
    lines = "\n".join(json.dumps(r) for r in [data, *frames])
    file.set_input_files({"name":"local.ndjson", "mimeType":"application/x-ndjson", "buffer":lines.encode()})
    expect(status).to_contain_text("Confirm the fixed views")
    expect(save).to_be_disabled()
    run.click()
    expect(views).to_contain_text("cam-c · recovered")
    expect(save).to_be_enabled()
    with page.expect_download() as result:
        save.click()
    replay = json.loads(result.value.path().read_bytes())
    assert replay["report"]["recovery"] == report["recovery"]
    assert replay["report"]["frames"] == report["frames"]
    pending = json.loads(bundle["sourceText"])
    pending["cameras"][2].update(centreM=None, cameraToWorldRotation=None)
    file.set_input_files({"name":"pending.json", "mimeType":"application/json",
                          "buffer":json.dumps(pending).encode()})
    expect(page.locator("#recovery-refs")).to_contain_text("awaiting pose")
    expect(page.locator("#recovery-refs input[value=cam-c]")).to_be_disabled()
    run.click()
    expect(status).to_contain_text("Initial poses solved 1")
    expect(scrub).to_have_value("0")
    expect(views).to_contain_text("Initial pose solved")
    # With no observation in the first frame the pending camera has no location.
    # Scrub to it, checking that drawing the missing camera does not throw.
    for point in pending["frames"][0]["points"]:
        point["observations"] = [o for o in point["observations"] if o["cameraId"] != "cam-c"]
    file.set_input_files({"name":"missing.json", "mimeType":"application/json",
                          "buffer":json.dumps(pending).encode()})
    expect(status).to_contain_text("Confirm the fixed views")
    run.click()
    expect(status).to_contain_text("Initial poses solved 1")
    expect(scrub).to_have_value("1")
    scrub.fill("0")
    expect(views).to_contain_text("cam-c · missing")
    no_witness = json.loads(bundle["sourceText"])
    no_witness["cameras"] = no_witness["cameras"][:-1]
    for frame in no_witness["frames"]:
        for point in frame["points"]:
            point["observations"] = [o for o in point["observations"] if o["cameraId"] != "cam-d"]
    file.set_input_files({"name":"local.json", "mimeType":"application/json",
                          "buffer":json.dumps(no_witness).encode()})
    expect(status).to_contain_text("Confirm the fixed views")
    run.click()
    expect(page.locator("#recovery-note")).to_contain_text("No independent camera checks")
    # A malformed frame after a good one must not leave a partial report.
    broken = json.dumps(data)+"\n"+json.dumps(frames[0])+"\n"+json.dumps(frames[0])
    file.set_input_files({"name":"bad.jsonl", "mimeType":"application/x-ndjson", "buffer":broken.encode()})
    expect(status).to_contain_text("Confirm the fixed views")
    run.click()
    expect(status).to_contain_text("Recovery rejected")
    expect(page.locator("#recovery-results")).to_be_hidden()
    expect(save).to_be_disabled()
    # Leave a real reader pending. Removing authorization must cancel upstream,
    # remove the visible samples and forbid subsequent downloads.
    page.evaluate("""async lines => {
        const {reviewRecoveryFeed} = await import('./multiview-lab.mjs');
        const stream = new ReadableStream({
          start(controller) {
            const bytes = new TextEncoder().encode(lines);
            controller.enqueue(bytes.slice(0, 13));
            controller.enqueue(bytes.slice(13));
          },
          cancel() { window.cancelled = true; }
        });
        window.done = reviewRecoveryFeed(stream, ['cam-a','cam-b']).then(()=>false, ()=>true);
    }""", json.dumps(data)+"\n"+json.dumps(frames[0])+"\n")
    expect(status).to_contain_text("Reviewing frame 1")
    expect(save).to_be_disabled()
    box.uncheck()
    expect(status).to_contain_text("cleared")
    assert page.evaluate("async()=>await window.done && window.cancelled")
    expect(views).to_have_text("")
    expect(file).to_be_disabled()
    expect(save).to_be_disabled()
    page.locator("#example").click()
    expect(page.locator("#recover-current")).to_be_enabled()
    page.locator("#recover-current").click()
    expect(status).to_contain_text("Authored example")
    expect(status).to_contain_text("0 pose corrections")
    assert not errors, errors


def main():
    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(SimpleHTTPRequestHandler, directory=str(PUBLIC)))
    Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as p:
            override = os.environ.get("PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH")
            with p.chromium.launch(executable_path=override) as browser:
                for width in (1360, 390):
                    with browser.new_context(viewport={"width":width,"height":900}, has_touch=width==390,
                                             accept_downloads=True, service_workers="block") as context:
                        exercise(context.new_page(), f"http://127.0.0.1:{server.server_port}/world/multiview-lab.html")
                        print(f"PASS camera recovery ({width}px)")
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    main()
