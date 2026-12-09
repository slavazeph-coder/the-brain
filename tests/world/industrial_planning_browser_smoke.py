import json
from functools import partial
from threading import Thread
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
from stereo_depth_browser_smoke import PUBLIC,QuietHandler,StaticServer
from workbench_browser_navigation import wait_for_workbench_document

def exercise(page,url):
    page.goto(url+"/world/industrial-planning.html",wait_until="domcontentloaded")
    expect(page.locator("#status")).to_contain_text("Authored metal-products")
    page.locator("#trials").fill("60")
    page.locator("#run").click()
    expect(page.locator("#status")).to_contain_text("Independent study complete",timeout=45000)
    expect(page.locator("#results")).to_be_visible()
    with page.expect_download() as event:page.locator("#receipt").click()
    value=json.loads(Path(event.value.path()).read_text())
    assert value["report"]["dispatchAllowed"] is False
    assert value["report"]["reserveTargetM2"]==80
    assert len(value["report"]["candidates"])>0
    with page.expect_download() as event:page.locator("#csv").click()
    assert "utilization" in Path(event.value.path()).read_text()
    with page.expect_download() as event:page.locator("#dxf").click()
    assert "INSUNITS" in Path(event.value.path()).read_text()
    page.locator("#file").set_input_files({"name":"tampered.json","mimeType":"application/json","buffer":json.dumps({**value,"sourceText":value["sourceText"]+" "}).encode()})
    expect(page.locator("#status")).to_contain_text("digest mismatch",timeout=20000)
    expect(page.locator("#results")).to_be_hidden()
    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth+1")
    page.goto(url+"/world/?open=industrial-planning&nosw=1")
    wait_for_workbench_document(page,"/world/industrial-planning.html")
    # The shared workbench propagates nosw=1; verify its exact admitted document.
    expect(page.locator("#studio-workbench-frame")).to_have_attribute("src", "/world/industrial-planning.html?nosw=1")
    frame=page.frame_locator("#studio-workbench-frame")
    expect(frame.locator("h1")).to_have_text("Industrial planning")
def main():
    server=StaticServer(("127.0.0.1",0),partial(QuietHandler,directory=str(PUBLIC)))
    t=Thread(target=server.serve_forever,daemon=True);t.start()
    try:
        with sync_playwright() as p:
            for launcher in (p.chromium,p.webkit):
                b=launcher.launch()
                try:
                    for width in (1280,390):
                        page=b.new_page(viewport={"width":width,"height":900},accept_downloads=True)
                        try:exercise(page,f"http://127.0.0.1:{server.server_port}")
                        finally:page.close()
                finally:b.close()
    finally:server.shutdown();server.server_close();t.join()
if __name__=="__main__":main()
