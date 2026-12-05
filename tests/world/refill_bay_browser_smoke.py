"""Open the normal World Builder entry and exercise the field and simulation workflows."""
from functools import partial
import json
import os
from threading import Thread

from playwright.sync_api import expect, sync_playwright

from stereo_depth_browser_smoke import PUBLIC, QuietHandler, StaticServer
from workbench_browser_navigation import wait_for_workbench_document


def file_input(name, contents):
    return {"name": name, "mimeType": "application/json", "buffer": json.dumps(contents).encode()}


def exercise(browser, origin, width):
    page = browser.new_page(viewport={"width": width, "height": 900}, accept_downloads=True)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    try:
        page.goto(origin + "/world/?open=refill-bay&nosw=1", wait_until="domcontentloaded")
        wait_for_workbench_document(page, "/world/refill-bay.html")
        lab = page.frame_locator("#studio-workbench-frame")
        state = lab.locator("#decision-state")
        expect(state).to_have_attribute("data-status", "ready")
        assert lab.locator("html").evaluate("(el) => el.scrollWidth <= el.clientWidth")
        for scenario, status in [("incomplete", "retry"), ("wrong-bay", "hold"), ("stale-fill", "request")]:
            lab.locator("#scenario").select_option(scenario)
            expect(state).to_have_attribute("data-status", status)
        lab.locator("#run-benchmark").click()
        expect(lab.locator("#bench-rows tr")).to_have_count(30)
        expect(lab.locator("#bench-summary")).to_contain_text("Wrong bay")
        lab.locator("#play-replay").click()
        expect(state).to_have_attribute("data-status", "retry", timeout=5500)
        expect(lab.locator("#replay-status")).to_contain_text("Complete", timeout=12000)
        expect(state).to_have_attribute("data-status", "ready")
        expect(lab.locator("#sense-list details")).to_have_count(5)

        with page.expect_download() as saved:
            lab.locator("#export-run").click()
        with saved.value.path().open() as source:
            simulated = json.load(source)
        assert simulated["origin"] == "simulated"
        recorded = dict(simulated, origin="recorded", site="integration fixture", referenceId="fixture-ref")
        for o in recorded["observations"]:
            o.update(instrument="integration-fixture-" + o["sense"], calibration="fixture-ref")
        lab.locator("#run-file").set_input_files(file_input("fixture.json", recorded))
        expect(lab.locator("#blind-review")).to_be_visible()
        expect(state).to_be_hidden()
        lab.locator("#ground-truth-link").click()
        lab.locator("#actual-bay").fill(recorded["targetBay"])
        lab.locator("#actual-seat").select_option("yes")
        lab.locator("#actual-fill").select_option("yes")
        lab.locator("#score-recorded").click()
        expect(lab.locator("#field-status")).to_contain_text("blinded")
        expect(state).to_have_attribute("data-status", "ready")
        with page.expect_download() as ledger_file:
            lab.locator("#export-ledger").click()
        with ledger_file.value.path().open() as source:
            row = json.load(source)["rows"][0]
        assert row["decisionRevealedBeforeScoring"] is False
        assert row["camera"]["observedTrips"] is None
        assert row["multisense"]["status"] == "ready"

        lab.locator("#run-file").set_input_files(file_input("bad.json", dict(recorded, referenceId="")))
        expect(lab.locator("#file-status")).to_contain_text("reference ID")
        expect(state).to_have_attribute("data-status", "ready")
        assert not errors, errors
    finally:
        page.close()


def main():
    with StaticServer(("127.0.0.1", 0), partial(QuietHandler, directory=PUBLIC)) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as p:
                for engine in os.environ.get("WORLD_BROWSERS", "chromium,webkit").split(","):
                    options = {}
                    if engine == "chromium" and os.environ.get("CHROMIUM_EXECUTABLE"):
                        options["executable_path"] = os.environ["CHROMIUM_EXECUTABLE"]
                    browser = getattr(p, engine).launch(**options)
                    try:
                        for width in (1280, 390):
                            exercise(browser, f"http://127.0.0.1:{server.server_port}", width)
                            print(f"{engine} {width}px: refill bay, replay and paired ledger passed.", flush=True)
                    finally:
                        browser.close()
        finally:
            server.shutdown()


if __name__ == "__main__":
    main()
