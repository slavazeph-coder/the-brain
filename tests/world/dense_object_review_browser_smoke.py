import json
from functools import partial
from threading import Thread
from playwright.sync_api import sync_playwright,expect
from stereo_depth_browser_smoke import PUBLIC,QuietHandler,StaticServer
from workbench_browser_navigation import wait_for_workbench_document

def main():
    server=StaticServer(("127.0.0.1",0),partial(QuietHandler,directory=str(PUBLIC)))
    thread=Thread(target=server.serve_forever,daemon=True);thread.start()
    try:
        with sync_playwright() as p:
            for launcher in (p.chromium,p.webkit):
                browser=launcher.launch()
                try:
                    for width in (1280,390):
                        page=browser.new_page(viewport={"width":width,"height":900})
                        page.goto(f"http://127.0.0.1:{server.server_port}/world/dense-object-review.html")
                        page.locator("#demo").click()
                        expect(page.locator("#counts")).to_contain_text("441 / 441")
                        page.locator("#size").select_option("large")
                        expect(page.locator("#counts")).to_contain_text("0 / 441")
                        page.goto(f"http://127.0.0.1:{server.server_port}/world/?open=dense-object-review&nosw=1")
                        wait_for_workbench_document(page,"/world/dense-object-review.html")
                        page.close()
                finally:browser.close()
    finally:server.shutdown();server.server_close();thread.join()
if __name__=="__main__":main()
