"""Actual local Python receipt round trip with Chromium and WebKit at both widths."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import tempfile
from threading import Thread

from playwright.sync_api import sync_playwright, expect

from robotics.engineering import run


ROOT = Path(__file__).resolve().parents[2]
WORLD = {"schema":"brainsnn.world.v1","name":"Engineering shared-space fixture","provenance":"observed",
         "scaleReviewed":True,"mapReviewed":True,"width":10,"depth":8,
         "objects":[{"id":"cabinet","name":"Cabinet","x":1,"z":1,"w":2,"d":1,"h":2,"kind":"obstacle"}]}


def main():
    server = ThreadingHTTPServer(("127.0.0.1",0),partial(SimpleHTTPRequestHandler,directory=str(ROOT/"brainsnn-r3f-app/public")))
    thread=Thread(target=server.serve_forever,daemon=True)
    thread.start()
    url=f"http://127.0.0.1:{server.server_port}/world/engineering-lab.html"
    try:
        with sync_playwright() as p:
            for engine in ("chromium","webkit"):
                with getattr(p,engine).launch() as browser:
                    for width in (1360,390):
                        with browser.new_context(viewport={"width":width,"height":900},has_touch=width==390,accept_downloads=True,service_workers="block") as ctx:
                            page=ctx.new_page()
                            errors=[]
                            page.on("pageerror",lambda error:errors.append(str(error)))
                            page.goto(url)
                            page.evaluate("(world)=>sessionStorage.setItem('brainsnn.space.v1',JSON.stringify({schema:'brainsnn.space.v1',source:'workspace',world}))",WORLD)
                            page.locator("#use-space").click()
                            expect(page.locator("#request-status")).to_contain_text("Engineering shared-space fixture")
                            request=json.loads(page.locator("#request").input_value())
                            assert request["params"]["world"]==WORLD
                            with page.expect_download() as download:
                                page.locator("#download").click()
                            raw=download.value.path().read_bytes()
                            with tempfile.TemporaryDirectory() as tmp:
                                root=Path(tmp)/"job"
                                run(raw,root)
                                page.locator("#bundle").set_input_files([str(f) for f in root.iterdir()])
                                expect(page.locator("#review-status")).to_contain_text("Integrity checked",timeout=15000)
                                expect(page.locator("#result")).to_contain_text('"floorAreaM2": 80')
                                expect(page.locator("#result")).to_contain_text('"unobstructedFootprintM2": 78')
                                (root/"result.json").write_text("{}")
                                page.locator("#bundle").set_input_files([])
                                page.locator("#bundle").set_input_files([str(f) for f in root.iterdir()])
                                expect(page.locator("#review-status")).to_contain_text("Receipt rejected")
                                expect(page.locator("#result")).to_be_hidden()
                            page.locator("#operation").select_option("beam-section-search")
                            with page.expect_download() as download:
                                page.locator("#download").click()
                            raw=download.value.path().read_bytes()
                            with tempfile.TemporaryDirectory() as tmp:
                                root=Path(tmp)/"job"
                                run(raw,root)
                                page.locator("#bundle").set_input_files([str(f) for f in root.iterdir()])
                                expect(page.locator("#review-status")).to_contain_text("Integrity checked",timeout=15000)
                                expect(page.locator("#comparison")).to_be_visible()
                                expect(page.locator("#comparison")).to_contain_text("lighter · selected")
                                expect(page.locator("#comparison")).to_contain_text("stress-limit")
                                expect(page.locator("#comparison")).to_contain_text("not engineering approval")
                                edited=page.locator("#request").input_value()+" "
                                page.locator("#request").fill(edited)
                                expect(page.locator("#comparison")).to_be_hidden()
                                expect(page.locator("#result")).to_be_hidden()
                                page.locator("#bundle").set_input_files([str(f) for f in root.iterdir()])
                                expect(page.locator("#review-status")).to_contain_text("Receipt rejected")
                                expect(page.locator("#comparison")).to_be_hidden()
                            page.locator("#operation").select_option("beam-study")
                            expect(page.locator("#request")).to_have_value(page.locator("#request").input_value())
                            assert json.loads(page.locator("#request").input_value())["operation"]=="beam-study"
                            expect(page.locator("#result")).to_be_hidden()
                            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth+1")
                            assert not errors,errors
                            print(f"PASS engineering real receipt {engine} {width}px",flush=True)
    finally:
        server.shutdown()
        server.server_close()


if __name__=="__main__":
    main()
