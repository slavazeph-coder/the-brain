"""Operate 4D planning in the existing Work Schedule, using authored evidence only.

WORLD_SITE_URL selects an existing production server; otherwise serve WORLD_WEB_ROOT
(default public). WORLD_BROWSERS=chromium,webkit exercises both desktop and phone.
"""
import argparse
from functools import partial
from hashlib import sha256
import json
import os
from pathlib import Path
import re
from threading import Thread

from playwright.sync_api import expect, sync_playwright
from appearance_repair_browser_smoke import QuietHandler, StaticServer

ROOT = Path(__file__).resolve().parents[2]
PUBLIC = ROOT / "brainsnn-r3f-app/public"
FIXTURES = PUBLIC / "world/fixtures"
DOOR = "fb7f3300-65a2-5fa1-bf99-3408e3de140c"
PLINTH = "87117438-ba3d-5362-b999-4a3aae5b6dd8"
CABINET = "41beeac8-2307-558d-8126-822bdb1d2384"


def uploaded(name, data, mime="application/json"):
    return {"name": name, "mimeType": mime, "buffer": data}


def smoke(page, origin, output, engine, width):
    errors, uploads = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("request", lambda request: uploads.append(request.url) if request.method not in ("GET", "HEAD") else None)
    page.goto(origin + "/world/?open=check-a-work-schedule&nosw=1", wait_until="domcontentloaded")
    viewer = page.frame_locator('iframe[src="/world/facility.html?schedule=1"]')
    viewer.locator("#facility-example").click()
    review = viewer.locator("#scene-facility-review")
    schedule = viewer.locator("[data-work-schedule]")
    plan = viewer.locator("[data-work-schedule-plan]")
    expect(review).to_have_attribute("data-state", "ready", timeout=60_000)
    expect(schedule).to_have_attribute("data-ready", "true", timeout=60_000)
    expect(plan).to_have_attribute("data-ready", "true", timeout=30_000)
    tag = f"{engine}-{width}"

    def field(name):
        return plan.locator(f'[data-wsp-field="{name}"]')

    def journal(name):
        return schedule.locator(f'[data-ws-field="{name}"]')

    def action(name):
        return plan.locator(f'[data-wsp-action="{name}"]')

    def section(name):
        node = plan.locator(f'[data-wsp-section="{name}"]')
        if not node.evaluate("node => node.open"):
            node.locator(":scope > summary").click()

    def submit(name):
        plan.locator(f'[data-wsp-form="{name}"] button[type="submit"]').click()
        expect(plan.locator("[data-wsp-message]")).not_to_have_class(re.compile(r"\berror\b"))

    def export(name, legacy=False):
        with page.expect_download() as pending:
            if legacy:
                schedule.locator('[data-ws-action="export"]').click()
            else:
                action("export").click()
        path = output / f"{tag}-{name}.json"
        pending.value.save_as(path)
        if not legacy:
            expect(plan.locator("[data-wsp-message]")).to_contain_text("Planning replay saved")
        return path, json.loads(path.read_bytes())

    def open_plan(path, replace=False):
        plan.locator('[data-wsp-input="replay"]').set_input_files(str(path))
        if replace:
            expect(schedule.locator("[data-ws-pending]")).to_be_visible()
            schedule.locator('[data-ws-action="replace"]').click()
        expect(schedule.locator("[data-ws-message]")).to_contain_text("Planning replay opened", timeout=30_000)
        expect(plan).to_have_attribute("data-ready", "true")

    def visible(component, expected=True):
        expect(viewer.locator(f'[data-facility-component="{component}"]')).to_have_attribute("data-planned-visible", str(expected).lower())
        ids = json.loads(review.get_attribute("data-planning-visible"))
        assert (component in ids) is expected

    # Existing doorway references retain context by default. A delivery is not construction.
    field("phase").check()
    visible(DOOR)
    expect(plan).to_have_attribute("data-hidden-components", "0")
    section("roles")
    field("role-activity").select_option("delivery")
    field("role").select_option("access")
    field("role-source").fill("Authored browser rehearsal: existing doorway used for access.")
    submit("role")
    visible(DOOR)
    original_path, original = export("doorway")
    original_binding = original["scheduleReplay"]["baseline"]["binding"]
    assert original_binding["sceneSha256"] == sha256((FIXTURES / "work-schedule.scene.json").read_bytes()).hexdigest()
    assert {item["id"] for item in original["scheduleReplay"]["baseline"]["activities"]} == {"delivery", "install", "inspection"}
    assert not original["plan"]["quantities"]

    # A dedicated authored programme reuses exact source bytes and explicitly owns its lifecycle.
    action("example").click()
    expect(schedule.locator("[data-ws-message]")).to_contain_text("Authored fit-out plan opened")
    expect(plan.locator("[data-wsp-task]")).to_have_count(5)
    expect(plan.locator("[data-wsp-finish]")).to_have_text("2026-12-07")
    expect(plan.locator("[data-wsp-conflict-count]")).to_have_text("1 declared resource conflict(s)")
    field("phase").check()
    visible(DOOR)
    visible(PLINTH, False)
    visible(CABINET)
    field("date").fill("2026-12-04")
    field("date").dispatch_event("change")
    visible(DOOR)
    visible(PLINTH)
    visible(CABINET, False)
    viewer.locator('[data-facility-action="reset"]').click()
    expect(field("phase")).not_to_be_checked()
    for component in (DOOR, PLINTH, CABINET):
        visible(component)
    field("date").fill("2026-12-01")
    field("date").dispatch_event("change")

    # Numeric resource forms resolve contention and reveal missing demand coverage.
    section("resources")
    field("resource-picker").select_option("fitout")
    field("resource-capacity").fill("4")
    submit("resource")
    expect(plan.locator("[data-wsp-conflict-count]")).to_have_text("0 declared resource conflict(s)")
    field("resource-capacity").fill("2")
    submit("resource")
    plan.locator('[data-wsp-action="remove-assignment"][data-activity="handover"]').click()
    expect(plan.locator("[data-wsp-resource-summary]")).to_contain_text("4 / 5 activities")
    expect(plan.locator("[data-wsp-resource-summary]")).to_contain_text("unknown")
    field("assignment-activity").select_option("handover")
    field("assignment-resource").select_option("reviewer")
    field("assignment-units").fill("1")
    field("assignment-source").fill("Authored browser rehearsal: one reviewer declared.")
    submit("assignment")

    # A journal-only export cannot silently mark unsaved planning declarations as saved.
    export("journal-only", legacy=True)
    schedule.locator('[data-ws-input="csv"]').set_input_files(str(FIXTURES / "work-schedule.csv"))
    expect(schedule.locator("[data-ws-pending]")).to_be_visible()
    schedule.locator('[data-ws-action="cancel-replace"]').click()
    expect(plan.locator("[data-wsp-task]")).to_have_count(5)

    # Named alternatives use real form edits. Original planner dates are retained.
    section("scenarios")
    field("scenario").select_option("single-crew")
    expect(plan.locator("[data-wsp-finish]")).to_have_text("2026-12-09")
    field("scenario").select_option("parallel-crews")
    expect(plan.locator("[data-wsp-finish]")).to_have_text("2026-12-07")
    expect(plan.locator("[data-wsp-comparison]")).to_contain_text("+2 d")
    field("scenario-name").fill("Short install after delivery slot")
    field("scenario-source").fill("Authored browser alternative; unverified calendar-day assumptions.")
    action("new-scenario").click()
    scenario_id = field("scenario").input_value()
    assert scenario_id.startswith("alternative-")
    field("scenario-level").check()
    field("change-activity").select_option("install-plinth")
    field("change-duration").fill("2")
    field("change-date").fill("2026-12-05")
    submit("change")
    expect(plan.locator("[data-wsp-finish]")).to_have_text("2026-12-08")
    expect(plan.locator('[data-wsp-task="install-plinth"]')).to_have_attribute("data-start", "2026-12-05")
    expect(plan.locator('[data-wsp-task="install-plinth"]')).to_contain_text("2026-12-03 → 2026-12-05")
    field("capacity-resource").select_option("fitout")
    field("capacity-value").fill("0")
    submit("capacity")
    expect(plan.locator("[data-wsp-finish]")).to_have_text("Unresolved")
    field("phase").check()
    visible(PLINTH)  # Unresolved must not pretend a known absent/complete lifecycle state.
    field("capacity-value").fill("4")
    submit("capacity")
    expect(plan.locator("[data-wsp-finish]")).to_have_text("2026-12-08")

    # Add a second currency through the quantity editor; never merge currencies or units.
    section("quantities")
    field("quantity-picker").select_option("plinth-volume")
    field("quantity-rate").fill("180")
    field("quantity-currency").fill("USD")
    field("quantity-rate-source").fill("Authored rate for browser test; not a market price.")
    submit("quantity")
    expect(plan.locator("[data-wsp-quantity-totals]")).to_contain_text("m3")
    expect(plan.locator("[data-wsp-quantity-totals]")).to_contain_text("count")
    expect(plan.locator("[data-wsp-values]")).to_contain_text("CAD")
    expect(plan.locator("[data-wsp-values]")).to_contain_text("USD")
    expect(plan.locator('[data-wsp-field-value="new-plinth"]')).to_have_text("Unknown")

    # An accepted generic activity note cannot approve an arbitrary new quantity.
    journal_details = schedule.locator(".ws-events")
    if not journal_details.evaluate("node => node.open"):
        journal_details.locator(":scope > summary").click()
    journal("kind").select_option("observe")
    journal("activityId").select_option("install-plinth")
    journal("state").select_option("complete")
    journal("source").fill("Authored general note")
    journal("reason").fill("General activity note without a numeric quantity descriptor.")
    schedule.locator('[data-ws-action="record"]').click()
    journal("kind").select_option("review")
    journal("source").fill("Authored reviewer")
    journal("reason").fill("Accepted activity status only, not an amount.")
    schedule.locator('[data-ws-action="record"]').click()
    expect(plan.locator('[data-wsp-field-value="new-plinth"]')).to_have_text("Unknown")

    # Record the exact amount, then explicitly accept that report in the existing journal.
    section("field")
    field("field-quantity").select_option("new-plinth")
    field("field-amount").fill("1")
    field("field-state").select_option("working")
    field("field-source").fill("Authored numeric report: one fictional plinth counted.")
    submit("field")
    expect(plan.locator('[data-wsp-field-value="new-plinth"]')).to_have_text("Unknown")
    expect(journal("kind")).to_have_value("review")
    journal("source").fill("Authored numeric reviewer")
    journal("reason").fill("Accept the exact component, unit, total and reported amount in this fixture.")
    schedule.locator('[data-ws-action="record"]').click()
    expect(plan.locator('[data-wsp-field-value="new-plinth"]')).to_have_text("1 count")
    schedule.locator('[data-ws-action="previous"]').click()
    expect(plan.locator('[data-wsp-field-value="new-plinth"]')).to_have_text("Unknown")
    schedule.locator('[data-ws-action="next"]').click()
    expect(plan.locator('[data-wsp-field-value="new-plinth"]')).to_have_text("1 count")

    saved_path, saved = export("planning")
    assert saved["scenarioId"] == scenario_id
    assert saved["scheduleReplay"]["baseline"]["binding"] == original_binding
    assert saved["plan"]["fieldQuantities"][0]["source"] == "Authored numeric report: one fictional plinth counted."
    report = next(item for item in saved["scheduleReplay"]["events"] if item["id"] == saved["plan"]["fieldQuantities"][0]["observationId"])
    numeric = json.loads(report["reason"])
    assert numeric["amount"] == numeric["total"] == 1 and numeric["componentId"] == PLINTH
    assert report["source"] == saved["plan"]["fieldQuantities"][0]["source"]

    # Full planning export clears dirty state, so same-source reopen needs no discard prompt.
    open_plan(saved_path)
    expect(schedule.locator("[data-ws-pending]")).to_be_hidden()
    again_path, again = export("reopened")
    assert again == saved

    # A valid selected forecast can coexist with an unselected alternative that
    # exceeds the bounded horizon. Never show a stale comparison for the new plan.
    other_invalid = plan.evaluate("""async (node, receipt) => {
      const {exportPlanReplay}=await import('/world/work-schedule-plan.mjs');
      const draft=structuredClone(receipt.plan);
      draft.scenarios.push({id:'beyond-horizon',name:'Authored horizon alternative',source:'Authored comparison regression',
        changes:[{activityId:'install-plinth',durationDays:null,notBefore:'2040-01-01'}],capacities:[],releases:[],levelResources:false});
      return exportPlanReplay({baseline:receipt.scheduleReplay.baseline,events:receipt.scheduleReplay.events,
        eventCount:receipt.eventCount,plan:draft,asOf:receipt.asOf,scenarioId:receipt.scenarioId});
    }""", saved)
    comparison_path = output / f"{tag}-comparison-unavailable.json"
    comparison_path.write_text(json.dumps(other_invalid))
    open_plan(comparison_path)
    section("scenarios")
    expect(plan.locator("[data-wsp-comparison]")).to_contain_text("Comparison unavailable")
    expect(plan.locator("[data-wsp-comparison] tbody")).to_have_count(0)
    expect(plan).to_have_attribute("data-ready", "true")
    expect(action("export")).to_be_enabled()
    open_plan(saved_path)
    section("quantities")
    field("quantity-picker").select_option("new-plinth")
    field("quantity-amount").fill("2")
    plan.locator('[data-wsp-form="quantity"] button[type="submit"]').click()
    expect(plan.locator("[data-wsp-message]")).to_have_class(re.compile(r"\berror\b"))
    expect(plan.locator('[data-wsp-field-value="new-plinth"]')).to_have_text("1 count")
    expect(action("export")).to_be_enabled()  # Invalid draft never replaces the valid plan.
    section("field")
    plan.locator('[data-wsp-action="remove-field"]').click()
    field("quantity-amount").fill("2")
    submit("quantity")
    expect(plan.locator('[data-wsp-field-value="new-plinth"]')).to_have_text("Unknown")
    open_plan(saved_path, replace=True)

    # A valid legacy reschedule can exceed the planning horizon. Clear stale output,
    # preserve original controls, then recover by stepping before that journal event.
    field("phase").check()
    journal("kind").select_option("reschedule")
    journal("activityId").select_option("install-plinth")
    journal("start").fill("2040-01-01")
    journal("finish").fill("2040-01-03")
    journal("source").fill("Authored horizon regression")
    journal("reason").fill("Deliberately beyond the bounded planning horizon.")
    schedule.locator('[data-ws-action="record"]').click()
    expect(plan).to_have_attribute("data-ready", "false")
    expect(action("export")).to_be_disabled()
    expect(plan.locator("[data-wsp-task]")).to_have_count(0)
    expect(field("phase")).not_to_be_checked()
    visible(PLINTH)
    schedule.locator('[data-ws-action="previous"]').click()
    expect(plan).to_have_attribute("data-ready", "true")
    expect(action("export")).to_be_enabled()
    open_plan(saved_path, replace=True)

    # Both file controls share one request epoch: the latest chosen import wins.
    schedule.evaluate("""node => {
      const w=node.ownerDocument.defaultView, original=w.File.prototype.arrayBuffer;
      w.restorePlanFileRead=()=>{w.File.prototype.arrayBuffer=original;};
      w.File.prototype.arrayBuffer=function(){
        if(this.name==='slow.csv'||this.name==='slow-plan.json'){
          const file=this;return new Promise(resolve=>{w.releasePlanFileRead=()=>original.call(file).then(resolve);});
        }
        return original.call(this);
      };
    }""")
    schedule.locator('[data-ws-input="csv"]').set_input_files(uploaded("slow.csv", (FIXTURES / "work-schedule.csv").read_bytes(), "text/csv"))
    open_plan(saved_path)
    schedule.evaluate("async node => {await node.ownerDocument.defaultView.releasePlanFileRead();}")
    expect(plan.locator("[data-wsp-task]")).to_have_count(5)
    plan.locator('[data-wsp-input="replay"]').set_input_files(uploaded("slow-plan.json", saved_path.read_bytes()))
    schedule.locator('[data-ws-input="csv"]').set_input_files(str(FIXTURES / "work-schedule.csv"))
    expect(schedule.locator("[data-ws-message]")).to_contain_text("work-schedule.csv")
    schedule.evaluate("async node => {await node.ownerDocument.defaultView.releasePlanFileRead();}")
    expect(plan.locator("[data-wsp-task]")).to_have_count(3)
    schedule.evaluate("node => {node.ownerDocument.defaultView.restorePlanFileRead();}")
    open_plan(saved_path)

    # Check screenshot and document width with the detailed tables expanded. Tables
    # may scroll internally; the phone document itself must remain within its viewport.
    assert plan.evaluate("node => node.ownerDocument.documentElement.scrollWidth <= node.ownerDocument.documentElement.clientWidth + 1"), "Planning panel overflowed the page"
    plan.locator(".wsp-heading").scroll_into_view_if_needed()
    page.screenshot(path=str(output / f"{tag}-planning.png"), full_page=False)

    # Same geometry reserialized into different bytes is a different source. Refuse
    # the old replay and never carry a phase filter or authored quantity to that model.
    viewer.locator("#facility-clear").click()
    expect(review).to_have_count(0)
    viewer.locator("#facility-scene-file").set_input_files(uploaded("reserialized-scene.json", b"\n" + (FIXTURES / "work-schedule.scene.json").read_bytes()))
    viewer.locator("#facility-cloud-file").set_input_files(str(FIXTURES / "work-schedule.cloud.json"))
    expect(review).to_have_attribute("data-state", "ready", timeout=60_000)
    expect(action("example")).to_be_hidden()
    plan.locator('[data-wsp-input="replay"]').set_input_files(str(saved_path))
    expect(plan.locator("[data-wsp-message]")).to_contain_text("Planning replay refused", timeout=30_000)
    expect(plan).to_have_attribute("data-ready", "false")
    expect(action("export")).to_be_disabled()
    expect(review).to_have_attribute("data-planning-phase", "off")
    visible(DOOR)
    assert not errors, errors
    assert not uploads, uploads
    (output / f"{tag}-evidence.json").write_text(json.dumps({"engine": engine, "width": width,
        "sourceSceneSha256": original_binding["sceneSha256"], "planningReplaySha256": saved["sha256"],
        "authoredOnly": True, "fieldQualificationClaimed": False, "pageErrors": errors,
        "uploads": uploads, "checks": ["legacy-context", "explicit-lifecycle", "phase-reset", "resource-forms",
        "capacity-alternatives", "unknown-capacity-coverage", "typed-quantity-currency-groups", "numeric-review-binding",
        "generic-note-refused", "journal-prefix", "unchanged-baseline-binding", "replay-recompute", "dirty-boundaries",
        "quantity-link-recovery", "failed-recompute-invalidation", "failed-comparison-cleared", "latest-import-wins", "phone-width", "source-mismatch"]}, indent=2))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", default="output/playwright/world/work-schedule-plan")
    args = parser.parse_args()
    output = (ROOT / args.output).resolve()
    output.mkdir(parents=True, exist_ok=True)
    web_root = (ROOT / os.environ.get("WORLD_WEB_ROOT", "brainsnn-r3f-app/public")).resolve()
    server = StaticServer(("127.0.0.1", 0), partial(QuietHandler, directory=web_root))
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    origin = os.environ.get("WORLD_SITE_URL", f"http://127.0.0.1:{server.server_port}").rstrip("/")
    try:
        with sync_playwright() as playwright:
            for engine in os.environ.get("WORLD_BROWSERS", "chromium,webkit").split(","):
                options = {}
                if engine == "chromium":
                    options["args"] = ["--enable-unsafe-swiftshader", "--use-gl=angle", "--use-angle=swiftshader"]
                    if os.environ.get("PLAYWRIGHT_CHROMIUM_PATH"):
                        options["executable_path"] = os.environ["PLAYWRIGHT_CHROMIUM_PATH"]
                browser = getattr(playwright, engine.strip()).launch(**options)
                try:
                    for width in (1360, 390):
                        context = browser.new_context(viewport={"width": width, "height": 900 if width > 400 else 844},
                                                      has_touch=width == 390, accept_downloads=True)
                        context.tracing.start(screenshots=True, snapshots=True, sources=True)
                        page = context.new_page()
                        try:
                            smoke(page, origin, output, engine, width)
                            print(f"PASS {engine} {width}px: source-bound planning controls, roles, capacity, alternatives, numeric review and replay", flush=True)
                        except Exception:
                            page.screenshot(path=str(output / f"{engine}-{width}-failure.png"), full_page=True)
                            context.tracing.stop(path=str(output / f"{engine}-{width}-trace.zip"))
                            raise
                        else:
                            context.tracing.stop()
                        finally:
                            context.close()
                finally:
                    browser.close()
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)


if __name__ == "__main__":
    main()
