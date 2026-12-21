"""Check the Grace draft and site report after a new replay on the same revision."""
import json
import os
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import sync_playwright

PUBLIC = Path(__file__).resolve().parents[2] / "brainsnn-r3f-app/public"
FIXTURE = """async () => {
      const {empty,mission}=await import('./model.mjs')
      const {createProject,portable,digest}=await import('./project.mjs')
      const board=empty('Aisle 7',13,8)
      board.stops=[{x:6,z:4}]
      const old=createProject(board),doc=await portable(old),m=mission(board)
      return {doc,raw:{schema:'brainsnn.robot-trace.v1',mode:'offline',status:'completed',partial:false,
        project:{id:old.id,revision:1},mission_json:JSON.stringify(m,null,2),sha256:await digest(m),
        positions:[{...m.goals[1],goal:2,arrived:true,stamp:20}]}}
    }"""


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def check(page, base):
    def upload(field, data):
        page.locator("#" + field).set_input_files({
            "name": field + ".json", "mimeType": "application/json",
            "buffer": json.dumps(data).encode(),
        })

    def click(action):
        page.locator(f'#modal [data-act="{action}"]').first.click()

    def download(action):
        with page.expect_download() as event:
            click(action)
        return json.loads(Path(event.value.path()).read_text())

    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.route("**/*", lambda route: route.continue_()
               if route.request.url.startswith(base + "/") else route.abort())
    page.goto(base + "/world/play/index.html?demo=projects")
    fixture = page.evaluate(FIXTURE)
    upload("file", fixture["doc"])
    page.locator("#modal #title", has_text="Route review").wait_for()
    click("task")
    quote = page.locator('[name="sourceQuote"]')
    page.locator('[name="task"]').fill("Custom task")
    quote.fill("Original field note")
    page.locator("#graceform button").click()
    click("task")
    assert quote.input_value() == "Original field note"

    upload("traceFile", fixture["raw"])
    page.locator("#traceProblem").wait_for()
    click("review")
    click("task")
    assert "Expected goal 1 before goal 2" in quote.input_value()
    assert "Original field note" in page.locator("#modal details").text_content()
    assert "portable-parent" in quote.input_value()
    draft = download("draftjson")
    assert "Expected goal 1" in draft["sourceQuote"]
    assert "Original field note" not in draft["sourceQuote"]
    assert sorted(draft) == ["due", "location", "owner", "sourceQuote", "task"]

    click("review")
    click("report")
    assert "earlier evidence" in page.locator(".reportSheet").inner_text()
    report = download("downloadReport")
    assert report["reviewDraftStatus"] == "refresh-required"
    assert report["reviewDraft"] == draft
    assert report["trace"]["binding"] == "portable-parent"
    assert report["motionAuthorized"] is False
    assert not errors, errors


def main():
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(Handler, directory=str(PUBLIC))) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as pw:
                browser = pw.chromium.launch(executable_path=os.getenv("BRAINSNN_CHROMIUM"))
                for width, height in ((1360, 900), (390, 844)):
                    page = browser.new_page(viewport={"width": width, "height": height}, has_touch=width == 390)
                    check(page, f"http://127.0.0.1:{server.server_port}")
                    print("PASS", width, "Grace draft and site report agree after a missed stop")
                    page.close()
                browser.close()
        finally:
            server.shutdown()


if __name__ == "__main__":
    main()
