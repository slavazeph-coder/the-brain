import json
from functools import partial
from threading import Thread
from playwright.sync_api import sync_playwright,expect
from stereo_depth_browser_smoke import PUBLIC,QuietHandler,StaticServer
from workbench_browser_navigation import wait_for_workbench_document
def exercise(browser,origin,width):
    page=browser.new_page(viewport={"width":width,"height":900},accept_downloads=True)
    try:
        page.goto(origin+"/world/spatial-refine.html",wait_until="domcontentloaded")
        expect(page.locator("#source")).to_contain_text("AUTHORED")
        page.locator("#run").click()
        expect(page.locator("#status")).to_contain_text("Refinement complete",timeout=30000)
        with page.expect_download() as download:page.locator("#export").click()
        bundle=json.loads(download.value.path().read_text())
        assert bundle["report"]["dispatchAllowed"] is False
        assert bundle["report"]["refined"]["holdout"]["normalizedP95"]<bundle["report"]["initial"]["holdout"]["normalizedP95"]
        page.locator("#source-file").set_input_files({"name":"changed.json","mimeType":"application/json","buffer":json.dumps(dict(bundle,sourceText=bundle["sourceText"]+" ")).encode()})
        expect(page.locator("#status")).to_contain_text("digest mismatch")
        assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth+1")
        page.goto(origin+"/world/?open=spatial-refine&nosw=1",wait_until="domcontentloaded")
        wait_for_workbench_document(page,"/world/spatial-refine.html")
        expect(page.frame_locator("#studio-workbench-frame").locator("#source")).to_contain_text("AUTHORED")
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
