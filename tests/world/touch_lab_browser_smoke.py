"""Touch Lab direct and Workspace entry, Chromium and WebKit at desktop/phone widths."""
import json
from functools import partial
from threading import Thread
from playwright.sync_api import sync_playwright, expect
from stereo_depth_browser_smoke import PUBLIC, QuietHandler, StaticServer
from workbench_browser_navigation import wait_for_workbench_document

def exercise(browser, origin, width):
    page=browser.new_page(viewport={"width":width,"height":900},accept_downloads=True)
    errors=[]
    page.on("pageerror",lambda error:errors.append(str(error)))
    try:
        page.goto(origin+"/world/touch-lab.html",wait_until="domcontentloaded")
        expect(page.locator("#origin")).to_contain_text("SIMULATED")
        page.locator("#timeline").evaluate("(el)=>{el.value=100;el.dispatchEvent(new Event('input'));}")
        expect(page.locator("#summary")).to_contain_text("2 contact cluster(s)")
        page.locator("#timeline").evaluate("(el)=>{el.value=160;el.dispatchEvent(new Event('input'));}")
        expect(page.locator("#summary")).to_contain_text("2 invalid taxels")
        with page.expect_download() as d:page.locator("#grace").click()
        result=json.loads(d.value.path().read_text())
        assert result["mode"]=="review-only" and result["motionLab"]["dispatchAllowed"] is False and len(result["captureSha256"])==64
        assert result["bundleSchema"]=="brainsnn-touch-bundle/v1"
        page.locator("#capture").set_input_files({"name":"bundle.json","mimeType":"application/json","buffer":json.dumps(result).encode()})
        expect(page.locator("#status")).to_contain_text("File accepted")
        expect(page.locator("#summary")).to_contain_text("2 invalid taxels")
        page.locator("#capture").set_input_files({"name":"altered.json","mimeType":"application/json","buffer":json.dumps(dict(result,mode="dispatch")).encode()})
        expect(page.locator("#status")).to_contain_text("Review differs")
        with page.expect_download() as d:page.locator("#benchmark").click()
        assert json.loads(d.value.path().read_text())["passed"]==48
        with page.expect_download() as d:page.locator("#export").click()
        raw=json.loads(d.value.path().read_text())
        page.locator("#capture").set_input_files({"name":"replay.json","mimeType":"application/json","buffer":json.dumps(raw).encode()})
        expect(page.locator("#status")).to_contain_text("File accepted")
        bad=dict(raw,origin="recorded")
        page.locator("#capture").set_input_files({"name":"bad.json","mimeType":"application/json","buffer":json.dumps(bad).encode()})
        expect(page.locator("#status")).to_contain_text("Mixed capture origin")
        expect(page.locator("#origin")).to_contain_text("SIMULATED")
        assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1")
        page.goto(origin+"/world/?open=touch-lab&nosw=1",wait_until="domcontentloaded")
        wait_for_workbench_document(page,"/world/touch-lab.html")
        expect(page.frame_locator("#studio-workbench-frame").locator("#origin")).to_contain_text("SIMULATED")
        assert not errors,errors
    finally:page.close()
def main():
    server=StaticServer(("127.0.0.1",0),partial(QuietHandler,directory=str(PUBLIC)))
    thread=Thread(target=server.serve_forever,daemon=True);thread.start()
    try:
        with sync_playwright() as p:
            for launcher in (p.chromium,p.webkit):
                browser=launcher.launch()
                try:
                    for width in (1280,390):exercise(browser,f"http://127.0.0.1:{server.server_port}",width)
                finally:browser.close()
    finally:server.shutdown();server.server_close();thread.join()
if __name__=="__main__":main()
