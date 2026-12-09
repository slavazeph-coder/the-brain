"""Real playback/canvas/evidence flow, Chromium/WebKit desktop and phone."""
import json
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from playwright.sync_api import sync_playwright, expect

ROOT=Path(__file__).resolve().parents[2]


def run(page,url):
    errors=[]
    page.on("pageerror",lambda e:errors.append(str(e)))
    page.goto(url)
    expect(page.locator("#source-status")).to_contain_text("91 ego samples",timeout=30000)
    expect(page.locator("#source-status")).to_contain_text("authored")
    assert page.locator("#replay").evaluate("(c)=>c.width>100 && c.height>100")
    before=page.locator("#replay").evaluate("(c)=>c.toDataURL()")
    page.locator("#play").click()
    page.wait_for_function("Number(document.querySelector('#scrub').value)>0.4",timeout=15000)
    page.locator("#play").click()
    expect(page.locator("#play")).to_have_text("Play")
    assert page.locator("#replay").evaluate("(c)=>c.toDataURL()")!=before
    with page.expect_download() as d:
        page.locator("#timing-download").click()
    timing=json.loads(d.value.path().read_bytes())
    assert timing["metrics"]["count"]>0 and timing["metrics"]["meanFps"]>0
    print("Measured browser timing",json.dumps(timing["metrics"]),flush=True)
    page.locator("#camera").select_option("overhead")
    expect(page.locator("#replay-status")).to_contain_text("BASELINE")
    page.locator("#scrub").fill("7.5")
    expect(page.locator("#metrics")).to_contain_text("Unknown within track")
    with page.expect_download() as d:
        page.locator("#audit-download").click()
    base=json.loads(d.value.path().read_bytes())
    assert base["audit"]["missingTrackIntervals"]==1
    page.locator("#track").select_option("cart-1")
    page.locator("#variant").click()
    expect(page.locator("#variant-status")).to_contain_text("Hypothetical retiming")
    expect(page.locator("#replay-status")).to_contain_text("COUNTERFACTUAL")
    with page.expect_download() as d:
        page.locator("#variant-download").click()
    variant=json.loads(d.value.path().read_bytes())
    assert variant["sourceSceneSha256"]==base["sceneSha256"] and not variant["closedLoopExecuted"]
    page.locator("#baseline").click()
    expect(page.locator("#replay-status")).to_contain_text("BASELINE")
    page.locator("#diagnostics").click()
    expect(page.locator("#diagnostics-status")).to_contain_text("Diagnostic complete")
    result=json.loads(page.locator("#diagnostics-result").inner_text())
    assert result["alignment"]["holdout"]["after"]["rmsM"]<1e-8
    page.locator("#weather-example").click()
    expect(page.locator("#weather-status")).to_contain_text("2 members")
    page.locator("#weather-sample").click()
    expect(page.locator("#weather-status")).to_contain_text("Sampled grid cell")
    with page.expect_download() as d:
        page.locator("#weather-download").click()
    weather=json.loads(d.value.path().read_bytes())
    assert weather["sample"]["registrationSha256"]==base["sceneSha256"]
    assert weather["sample"]["values"]["temperatureC"]["mean"]==-1
    assert not weather["sample"]["physicalValidated"]
    page.locator("#scrub").fill("2")
    expect(page.locator("#weather-download")).to_be_disabled()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth+1")
    assert not errors,errors


def main():
    server=ThreadingHTTPServer(("127.0.0.1",0),partial(SimpleHTTPRequestHandler,directory=str(ROOT/"brainsnn-r3f-app/public")))
    Thread(target=server.serve_forever,daemon=True).start()
    try:
        with sync_playwright() as p:
            for engine in ("chromium","webkit"):
                with getattr(p,engine).launch() as browser:
                    for width in (1360,390):
                        with browser.new_context(viewport={"width":width,"height":900},has_touch=width==390,accept_downloads=True,service_workers="block") as ctx:
                            run(ctx.new_page(),f"http://127.0.0.1:{server.server_port}/world/world-replay.html")
                            print(f"PASS 4D replay {engine} {width}px",flush=True)
    finally:
        server.shutdown();server.server_close()


if __name__=="__main__":
    main()
