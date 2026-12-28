"""Real warehouse UI: rejected-scan review, portable replay and feed invalidation."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import tempfile
from threading import Thread

from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[2]
PUBLIC = ROOT / "brainsnn-r3f-app/public"
HTML = b'''<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/world/warehouse.css"><main id="root"></main>
<script type="module">
import {mountWarehouse} from '/world/warehouse-ui.mjs';
import {sample} from '/world/warehouse-sample.mjs';
window.fixture=sample();
const every=window.setInterval;
window.setInterval=(fn,ms)=>{if(ms===20000)window.refreshWarehouse=fn;return every(fn,ms)};
mountWarehouse(document.getElementById('root'),location.pathname==='/connected'?
 {feed:async()=>structuredClone(window.fixture)}:{});
</script>'''


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        if self.path in ("/", "/connected"):
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.end_headers()
            self.wfile.write(HTML)
        else:
            super().do_GET()


def scan(page, code):
    page.locator("#wh-scan").fill(code)
    page.locator("#wh-scan").press("Enter")


def main():
    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Handler, directory=str(PUBLIC)))
    Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{server.server_port}"
    try:
        with sync_playwright() as p:
            executable = os.environ.get("WAREHOUSE_CHROMIUM_EXECUTABLE")
            args = json.loads(os.environ.get("WAREHOUSE_CHROMIUM_ARGS", "[]"))
            with p.chromium.launch(args=args, **({"executable_path": executable} if executable else {})) as browser:
                for width in (1360, 390):
                    with browser.new_context(viewport={"width": width, "height": 900}, accept_downloads=True) as ctx:
                        errors, writes = [], []
                        ctx.on("page", lambda page: page.on("pageerror", lambda e: errors.append(str(e))))
                        ctx.on("request", lambda req: writes.append(req.method) if req.method != "GET" else None)
                        page = ctx.new_page()
                        page.goto(url)
                        scan(page, "PRIVATE WRONG LOCATION")
                        expect(page.locator("#wh-incidents")).to_contain_text("Location mismatch")
                        scan(page, "A-03")
                        scan(page, "PRIVATE WRONG PRODUCT")
                        expect(page.locator("#wh-incident-count")).to_contain_text("2 of 128")
                        expect(page.locator("#wh-incidents")).to_contain_text("Product mismatch")
                        page.locator("#wh-data").click()
                        with page.expect_download() as event:
                            page.locator("#wh-route-file").click()
                        raw = event.value.path().read_text()
                        doc = json.loads(raw)
                        assert doc["scans"] == ["A-03"]
                        assert doc["incidents"] == [{"afterScan": 0, "kind": "location-mismatch"}, {"afterScan": 1, "kind": "product-mismatch"}]
                        assert "PRIVATE WRONG" not in raw
                        with tempfile.TemporaryDirectory() as temp:
                            path = Path(temp) / "route.json"
                            path.write_text(raw)
                            restored = ctx.new_page()
                            restored.on("dialog", lambda dialog: dialog.accept())
                            restored.goto(url)
                            restored.locator("#wh-data").click()
                            restored.locator("#wh-file").set_input_files(path)
                            expect(restored.locator("#wh-incident-count")).to_contain_text("2 of 128")
                            expect(restored.locator("#wh-prompt")).to_contain_text("PT-1202")
                            doc["incidents"][1]["input"] = "must never be retained"
                            path.write_text(json.dumps(doc))
                            restored.locator("#wh-data").click()
                            restored.locator("#wh-file").set_input_files(path)
                            expect(restored.locator("#wh-data-error")).to_contain_text("File rejected")
                            assert not restored.locator("#wh-incidents").inner_text().count("must never")
                        connected = ctx.new_page()
                        connected.goto(url + "/connected")
                        scan(connected, "PRIVATE WRONG LOCATION")
                        expect(connected.locator("#wh-incident-count")).to_contain_text("1 of 128")
                        connected.evaluate("async()=>{fixture.equipment[0].status='idle';await refreshWarehouse()}")
                        expect(connected.locator("#wh-incident-count")).to_contain_text("1 of 128")
                        connected.evaluate("async()=>{fixture.bins.find(b=>b.id==='A-03').qty++;await refreshWarehouse()}")
                        expect(connected.locator("#wh-incident-count")).to_contain_text("0 of 128")
                        expect(connected.locator("#wh-error")).to_contain_text("history cleared")
                        assert not errors and not writes, (errors, writes)
                        print(f"PASS warehouse incidents Chromium {width}px: reject, export, reopen, tamper, refresh", flush=True)
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    main()
