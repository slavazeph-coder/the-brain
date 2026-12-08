"""Actual local native receipt round trip in the browser."""
import json
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from playwright.sync_api import sync_playwright, expect
from robotics.physical_intelligence import contracts as c
from robotics.physical_intelligence.__main__ import main
from test_native import training

ROOT=Path(__file__).resolve().parents[2]


def check():
    server=ThreadingHTTPServer(("127.0.0.1",0),partial(SimpleHTTPRequestHandler,directory=str(ROOT/"brainsnn-r3f-app/public")))
    Thread(target=server.serve_forever,daemon=True).start()
    try:
        with TemporaryDirectory() as tmp:
            path=Path(tmp)/"training.json";path.write_bytes(c.json_bytes(training()))
            job=Path(tmp)/"job"
            assert main(["weather-train",str(path),"--out",str(job)])==0
            with sync_playwright() as p:
                for engine in ("chromium","webkit"):
                    with getattr(p,engine).launch() as browser:
                        for width in (1360,390):
                            page=browser.new_page(viewport={"width":width,"height":850})
                            page.goto(f"http://127.0.0.1:{server.server_port}/world/native-intelligence.html")
                            page.locator("#operation").select_option("loop-gaussian")
                            expect(page.locator("#command")).to_contain_text("--loop-report")
                            for item in ("receipt","request","result"):
                                page.locator("#"+item).set_input_files(str(job/(item+".json")))
                            page.locator("#verify").click()
                            expect(page.locator("#verify-status")).to_contain_text("Selected request and result match")
                            expect(page.locator("#preview")).to_contain_text("heldOut")
                            bad=Path(tmp)/"bad.json";bad.write_text("{}")
                            page.locator("#result").set_input_files(str(bad));page.locator("#verify").click()
                            expect(page.locator("#verify-status")).to_contain_text("Receipt rejected")
                            expect(page.locator("#preview")).to_be_hidden()
                            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth+1")
                            page.close()
                            print(f"PASS native workbench {engine} {width}px",flush=True)
    finally:server.shutdown();server.server_close()


if __name__=="__main__":check()
