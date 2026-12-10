"""Exercise the real operations editor, worker, 3D replay and review bundle.

The default gate requires Chromium and WebKit at desktop and phone widths.
WORLD_BROWSERS may narrow a local diagnostic run; the report retains its scope.
No run is substituted for a browser that cannot launch.
"""
import argparse
from functools import partial
import hashlib
import json
import os
from pathlib import Path
import re
from threading import Thread

from playwright.sync_api import expect, sync_playwright
from stereo_depth_browser_smoke import PUBLIC, QuietHandler, StaticServer
from workbench_browser_navigation import wait_for_workbench_document


def state(page):
    return page.evaluate("window.BrainSNNOperations.getState()")


def wait_for_run(page, expected_hash=None):
    page.wait_for_function("hash => { const bundle = window.BrainSNNOperations?.getState().bundle; return Boolean(bundle) && (!hash || bundle.reportSha256 === hash) && /Comparison complete|Compared \\d+ equipment|Selected equipment option/i.test(document.querySelector('#ops-status').textContent); }", arg=expected_hash, timeout=45_000)
    expect(page.locator("#ops-results")).to_be_visible()
    expect(page.locator("#ops-run")).to_be_enabled()
    return state(page)


def download_json(page, selector, target):
    with page.expect_download() as download:
        page.locator(selector).click()
    download.value.save_as(target)
    return json.loads(target.read_text())


def verify_report(bundle):
    assert bundle["schema"] == "brainsnn.operations-review/v1"
    assert re.fullmatch(r"[a-f0-9]{64}", bundle["sourceSha256"])
    assert re.fullmatch(r"[a-f0-9]{64}", bundle["reportSha256"])
    report = bundle["report"]
    assert report["seeds"] and len(report["baselineRuns"]) == len(report["seeds"])
    assert len(report["candidateRuns"]) == len(report["seeds"])
    for before, after in zip(report["baselineRuns"], report["candidateRuns"]):
        assert before["scenario"]["demand"] == after["scenario"]["demand"]
        assert before["scenario"]["horizonSeconds"] == after["scenario"]["horizonSeconds"]
        assert [(job["id"], job["arrivalSeconds"]) for job in before["jobs"]] == [
            (job["id"], job["arrivalSeconds"]) for job in after["jobs"]
        ]
        for run in (before, after):
            metrics = run["metrics"]
            assert metrics["completed"] + metrics["unfinished"] == metrics["arrived"]
            assert metrics["arrived"] + metrics["notArrived"] == run["scenario"]["demand"]["jobs"]
            expected_rate = metrics["completed"] * 3600 / run["scenario"]["horizonSeconds"]
            assert abs(metrics["throughputPerHour"] - expected_rate) < 1e-7
            assert run["events"] and run["segments"] and run["resources"]
            assert all(a["time"] <= b["time"] for a, b in zip(run["events"], run["events"][1:]))


def exercise(page, origin, output, browser_name, width, diagnostics):
    errors, writes = diagnostics["pageErrors"], diagnostics["unexpectedWrites"]
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("console", lambda message: diagnostics["consoleErrors"].append(message.text) if message.type == "error" else None)

    def local_only(route):
        if route.request.method not in ("GET", "HEAD", "OPTIONS"):
            writes.append(route.request.url)
            route.abort()
        else:
            route.continue_()

    page.route("**/*", local_only)
    page.goto(origin + "/world/industrial-planning.html?mode=operations&nosw=1", wait_until="domcontentloaded")
    page.wait_for_function("Boolean(window.BrainSNNOperations)")
    expect(page.locator("#ops-panel")).to_be_visible()
    expect(page.locator("#ops-stage")).to_be_visible()
    page.wait_for_function("['webgl','software'].includes(document.querySelector('#ops-stage').dataset.renderer)")
    renderer = state(page)["renderer"]
    if renderer == "webgl":
        expect(page.locator("#ops-stage canvas")).to_be_visible()
    else:
        expect(page.locator("#ops-stage svg")).to_be_visible()
        assert page.locator("#ops-stage svg polygon").count() > 20, "The software fallback must project the actual 3D parts."

    # Configuration changes must rebuild the actual drawn geometry before a run.
    stage = page.locator("#ops-stage")
    original_count = int(stage.get_attribute("data-geometry-count"))
    first_picture = stage.screenshot()
    levels = int(page.locator("#ops-levels").input_value())
    page.locator("#ops-levels").fill(str(levels + 1))
    page.wait_for_function("level => window.BrainSNNOperations.getState().scenario.rack.levels === level", arg=levels + 1)
    page.wait_for_function("count => Number(document.querySelector('#ops-stage').dataset.geometryCount) > count", arg=original_count)
    assert first_picture != stage.screenshot(), "Editing rack levels must change the rendered geometry."
    page.locator("#ops-levels").fill(str(levels))

    # Freeze one explicit workload, then compare a physical equipment edit.
    page.locator("#ops-jobs").fill("60")
    page.locator("#ops-arrival").fill("20")
    page.locator("#ops-horizon").fill("30")
    page.locator("#ops-lifts").fill("1")
    page.locator("#ops-save-baseline").click()
    saved_baseline = state(page)["baseline"]
    page.locator("#ops-lifts").fill("2")
    page.locator("#ops-run").click()
    ready = wait_for_run(page)
    assert ready["baseline"] == saved_baseline
    bundle = ready["bundle"]
    study = download_json(page, "#ops-export", output / f"{browser_name}-{width}-comparison.json")
    assert study["schema"] == "brainsnn.operations-study/v1"
    assert "report" not in study and study["engineVersion"]
    assert study["sourceText"] == bundle["sourceText"]
    assert hashlib.sha256(study["sourceText"].encode()).hexdigest() == study["sourceSha256"]
    assert study["reportSha256"] == bundle["reportSha256"]
    verify_report(bundle)
    assert bundle["report"]["baselineRuns"][0]["scenario"]["equipment"]["lifts"] == 1
    assert bundle["report"]["candidateRuns"][0]["scenario"]["equipment"]["lifts"] == 2

    # The selected resource and the animated time refer to the saved run.
    resource_ids = page.locator("#ops-resource option").evaluate_all("options => options.map(option => option.value)")
    lift_id = next(value for value in resource_ids if "lift" in value)
    page.locator("#ops-resource").select_option(lift_id)
    expect(page.locator("#ops-resource-detail")).not_to_be_empty()
    frozen_report_hash = bundle["reportSha256"]
    page.locator("#ops-time").evaluate("input => { input.value = Math.min(Number(input.max), 75); input.dispatchEvent(new Event('input', {bubbles:true})); }")
    page.wait_for_function("window.BrainSNNOperations.getState().time > 0")
    queue_at_75 = sum(1 if event["type"] == "queue-enter" else -1 if event["type"] == "queue-leave" else 0
                      for event in ready["run"]["events"] if event["time"] <= 75 and event.get("resourceId") == lift_id)
    expect(page.locator("#ops-resource-detail")).to_contain_text(f"{queue_at_75} waiting")
    before_play = state(page)["time"]
    page.locator("#ops-play").click()
    page.wait_for_function("time => window.BrainSNNOperations.getState().time > time", arg=before_play)
    page.locator("#ops-play").click()
    after_play = state(page)
    assert after_play["bundle"]["reportSha256"] == frozen_report_hash
    assert after_play["playing"] is False
    stage.screenshot(path=str(output / f"{browser_name}-{width}-replay.png"))

    with page.expect_download() as download:
        page.locator("#ops-csv").click()
    csv_text = Path(download.value.path()).read_text()
    assert "completed" in csv_text and "throughput" in csv_text

    # Compare a clearly authored observation fixture; this verifies the import,
    # pairing and missing-job report, not predictive accuracy at a real site.
    page.locator(".ops-evidence summary").click()
    page.locator("#ops-observation-reference").fill("Authored browser qualification fixture")
    completed_jobs = [job for job in bundle["report"]["candidateRuns"][0]["jobs"] if job["completedSeconds"] is not None]
    assert completed_jobs, "The fixture must complete work before observed comparison is exercised."
    selected_jobs = completed_jobs[:3]
    observation_csv = "job_id,arrival_seconds,completed_seconds\n" + "\n".join(
        f"{job['id']},{job['arrivalSeconds']},{job['completedSeconds']}" for job in selected_jobs
    ) + "\n"
    page.locator("#ops-observations").set_input_files({"name":"authored-observations.csv", "mimeType":"text/csv", "buffer":observation_csv.encode()})
    expect(page.locator("#ops-calibration")).to_contain_text("3 matched jobs", timeout=45_000)
    assert state(page)["observations"]["physicalValidated"] is False

    # Invalid evidence is rejected without replacing the retained experiment.
    page.locator("#ops-observations").set_input_files({"name":"invalid-observations.csv", "mimeType":"text/csv", "buffer":b"job_id,arrival_seconds,completed_seconds\njob-0001,100,10\n"})
    expect(page.locator("#ops-calibration")).to_contain_text(re.compile("Completion must be|completion time", re.I), timeout=45_000)
    assert state(page)["bundle"]["reportSha256"] == frozen_report_hash

    # Direct service-time samples change a sourced parameter and invalidate the
    # previous result until the actual comparison has been run again.
    page.locator("#ops-observation-reference").fill("Authored service-time qualification fixture")
    page.locator("#ops-timings").set_input_files({"name":"authored-service-times.csv", "mimeType":"text/csv", "buffer":b"resource_id,service_seconds\nstation:exit,19\nstation:exit,21\n"})
    page.locator("#ops-apply-timings").click()
    expect(page.locator("#ops-calibration")).to_contain_text("Applied 1 measured service-time parameters", timeout=45_000)
    calibrated = state(page)
    assert calibrated["bundle"] is None and calibrated["scenario"]["equipment"]["exitSeconds"] == 20
    assert calibrated["scenario"]["parameterSources"]["equipment.exitSeconds"]["samples"] == 2
    expect(page.locator("#ops-results")).to_be_hidden()
    page.locator("#ops-run").click()
    measured = wait_for_run(page)
    assert measured["bundle"]["report"]["candidateRuns"][0]["scenario"]["parameterSources"]["equipment.exitSeconds"]["kind"] == "measured"
    assert measured["bundle"]["reportSha256"] != frozen_report_hash

    # Reopening reruns the inputs. A forged result cannot be presented as saved evidence.
    page.locator("#ops-import").set_input_files({"name":"study.json", "mimeType":"application/json", "buffer":json.dumps(study).encode()})
    reopened = wait_for_run(page)
    assert reopened["bundle"]["reportSha256"] == frozen_report_hash
    forged = json.loads(json.dumps(study))
    forged["reportSha256"] = "0" * 64
    page.locator("#ops-import").set_input_files({"name":"tampered.json", "mimeType":"application/json", "buffer":json.dumps(forged).encode()})
    expect(page.locator("#ops-status")).to_contain_text(re.compile("digest|mismatch|differ|modified", re.I), timeout=45_000)
    expect(page.locator("#ops-results")).to_be_hidden()

    # A normal edit and a malformed input both clear old result claims.
    page.locator("#ops-import").set_input_files({"name":"study.json", "mimeType":"application/json", "buffer":json.dumps(study).encode()})
    wait_for_run(page)
    page.locator("#ops-shuttles").fill("3")
    expect(page.locator("#ops-results")).to_be_hidden()
    assert state(page)["bundle"] is None
    page.locator("#ops-lifts").fill("0")
    expect(page.locator("#ops-status")).to_contain_text(re.compile("lift|between|range|positive|invalid", re.I))
    assert state(page)["bundle"] is None
    page.locator("#ops-lifts").fill("2")

    # The local Grace action runs the same real comparison machinery.
    page.locator("#ops-command").fill("Compare one lift against two")
    page.locator("#ops-ask").click()
    grace = wait_for_run(page)
    expect(page.locator("#ops-answer")).to_contain_text(re.compile("completed work|throughput", re.I))
    assert grace["bundle"]["graceHandoff"]["hardwareCommandsAllowed"] is False

    page.get_by_text("Compare equipment options", exact=True).click()
    page.locator("#ops-target").fill("1")
    page.locator("#ops-rank").click()
    ranked = wait_for_run(page)
    expect(page.locator("#ops-ranking-table")).to_be_visible()
    assert len(ranked["ranking"]["rows"]) == 4
    assert all(row["study"]["schema"] == "brainsnn.operations-study/v1" for row in ranked["ranking"]["rows"])
    page.locator("#ops-ranking-table button").last.click()
    selected_option = wait_for_run(page, ranked["ranking"]["rows"][-1]["study"]["reportSha256"])
    assert selected_option["bundle"]["reportSha256"] == ranked["ranking"]["rows"][-1]["study"]["reportSha256"]

    # The service-robot preset is a second use of the same resource engine.
    page.locator("#ops-preset").select_option("service-delivery")
    page.wait_for_function("window.BrainSNNOperations.getState().scenario.kind === 'service-delivery'")
    expect(page.locator("#ops-results")).to_be_hidden()
    page.locator("#ops-run").click()
    service = wait_for_run(page)
    verify_report(service["bundle"])
    assert service["run"]["metrics"]["completed"] > 0

    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1"), "Operations mode must fit the phone width."
    page.screenshot(path=str(output / f"{browser_name}-{width}-page.png"), full_page=True)

    # The shared workspace admits the exact operations mode, without a nested workspace.
    page.goto(origin + "/world/?open=operations-simulator&nosw=1", wait_until="domcontentloaded")
    wait_for_workbench_document(page, "/world/industrial-planning.html?mode=operations")
    frame = page.frame_locator("#studio-workbench-frame")
    expect(frame.locator("#ops-panel")).to_be_visible()
    expect(frame.locator("h1")).to_have_text("Industrial planning")
    assert not errors, errors
    assert not writes, writes
    return {"browser":browser_name, "viewportWidth":width, "renderer":ready["renderer"], "comparisonSha256":frozen_report_hash, "completed":True}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path, default=Path("output/playwright/world/operations"))
    parser.add_argument("--url", help="Existing site origin; otherwise serve built public assets locally")
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    server = thread = None
    if args.url:
        origin = args.url.rstrip("/")
    else:
        server = StaticServer(("127.0.0.1",0), partial(QuietHandler, directory=str(PUBLIC)))
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        origin = f"http://127.0.0.1:{server.server_port}"
    rows = []
    requested = os.environ.get("WORLD_BROWSERS", "chromium,webkit").split(",")
    assert requested and all(name in ("chromium", "webkit") for name in requested)
    try:
        with sync_playwright() as playwright:
            for name in requested:
                engine = getattr(playwright, name)
                launch = {"headless":True}
                executable = os.environ.get(f"PLAYWRIGHT_{name.upper()}_EXECUTABLE")
                if executable:
                    launch["executable_path"] = executable
                if name == "chromium":
                    launch["args"] = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"]
                browser = engine.launch(**launch)
                try:
                    for width in (1360,390):
                        page = browser.new_page(viewport={"width":width,"height":960}, accept_downloads=True, reduced_motion="reduce")
                        diagnostics = {"browser":name,"viewportWidth":width,"pageErrors":[],"consoleErrors":[],"unexpectedWrites":[]}
                        try:
                            rows.append(exercise(page, origin, args.out, name, width, diagnostics))
                        except Exception as error:
                            diagnostics["failure"] = str(error)
                            try:
                                diagnostics["page"] = page.evaluate("""() => {
                                  const state = window.BrainSNNOperations?.getState();
                                  return {url:location.href,status:document.querySelector('#ops-status')?.textContent,
                                    stage:document.querySelector('#ops-stage')?.dataset,
                                    renderer:state?.renderer,valid:state?.valid,generation:state?.generation,
                                    compiledParts:state?.compiled?.geometry?.length,
                                    reportSha256:state?.bundle?.reportSha256,runMetrics:state?.run?.metrics,
                                    observationStatus:document.querySelector('#ops-calibration')?.textContent};
                                }""")
                                page.screenshot(path=str(args.out / f"{name}-{width}-failure.png"), full_page=True)
                            except Exception as capture_error:
                                diagnostics["captureError"] = str(capture_error)
                            (args.out / f"{name}-{width}-failure.json").write_text(json.dumps(diagnostics, indent=2) + "\n")
                            print(json.dumps(diagnostics, indent=2), flush=True)
                            raise
                        finally:
                            page.close()
                finally:
                    browser.close()
    finally:
        (args.out / "qualification.json").write_text(json.dumps({"requestedBrowsers":requested,"runs":rows}, indent=2) + "\n")
        if server:
            server.shutdown()
            server.server_close()
            thread.join()
    assert len(rows) == len(requested) * 2
    print(json.dumps({"verified":rows}, indent=2))


if __name__ == "__main__":
    main()
