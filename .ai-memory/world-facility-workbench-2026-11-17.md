---
type: project
description: Source-bound scan/model facility review, display-origin rebasing and truthful completed-model assembly playback
---

Owner asked to finish/merge and build a simpler large-space workflow inspired by
Prevu3D's November16 industrial agent-CAD reel. PR306 independently reviewed and
merged at a8af59c after exact-head CI and reproduced spawn-clearance regression.
PR308 was already merged and postmerge CI/live checks successful.

New Space Workbench mounts natively in the BIM scene dialog; direct local-file
entry /world/facility.html shares the same component. Scan/model/overlay,
source-bound stable component selection/search, envelope isolation, focus,
shared vertical clipping, completed-model assembly playback, 12 session camera
bookmarks, export-only review receipt. No model/worker defaults changed. Strict
ordered cloud hash must match scene.cloudPointsSha256 and graph.sourceSha256.
Caller supplies exact original scene-byte digest. Graph Python content digest
retained, not independently recomputed by browser. Dirty/stale source blocks
actions; malformed/mismatched local inputs clear previous panel.

Renderer subtracts display origin before Float32 conversion and conjugates world
poses; public camera/clip/pose semantics retain original source coordinates.
This addresses numeric precision only. Fixed compiler50000point/browser1024part
limits stay; no full-facility streaming or multi-capture registration. Fallback
5000point SVG has no clipping/transparency and says so. Source points remain
context when envelopes isolated, not complete object segmentation.

Assembly order is completed compiler inventory, not AI execution/timing. Example
is six authored components/2916 authored points, not phone/laser accuracy proof.
IFC/Rhino/names/quantities/routes remain original. No new model/API/dependency.
Prevu3D source https://www.prevu3d.com/news/ai-scan-to-cad-reality-data/ is proprietary
workflow claims, not reusable reconstruction code or independently verified
24hour metric-MEP benchmark. Follow docs/world-facility-workbench.md for tests
and required real-scan/device qualification. Never call this automatic MEP CAD,
survey-grade or physically validated robot output.

## 2026-12-10 — construction planning in the existing Work Schedule

The reference lnkd.in/p/eM9Zkvzb resolves to a Kristijan Vilibić 4D BIM dashboard
post crediting Thien Do Lam. No reusable source/model/benchmark was verified;
the implementation is first-party planning logic, documented in
`docs/world-construction-planning.md`, integrated at
`/world/facility.html?schedule=1` and the compiled scene Space Workbench.

`work-schedule-plan.mjs` keeps strict schedule/journal v1 intact and adds a
versioned sidecar/replay: inclusive UTC-day finish/start CPM, explicit release
constraints, numeric resource capacities/demands and deterministic non-preemptive
leveling, typed quantities/rates, quantity-specific reviewed reports and named
scenarios. Root starts anchor the forecast; imported successor gaps are not
mandatory unless explicitly constrained. Float remains dependency-only.
Unreleased holds remain unresolved. Missing capacity/rates/evidence stays unknown.

Legacy component references default to context. Construction-output and
demolition-input are explicit unique lifecycle ownership; access and inspection
do not silently build/remove components. The existing facility visibility hook
applies date phases without changing scene bytes or source cloud. The authored
fit-out is restricted to the exact bundled doorway scene hash and uses fictional
tasks, quantities and rates; it is not field validation.

An accepted generic activity note cannot approve a quantity attached later.
Exact quantity identity, lifecycle role, unit, scope and reported amount are
bound into the original numeric observation; its source must also match. Latest
review of the latest numeric report for each quantity determines acceptance.
Full journal plus exact event-count prefix and UTC cursor are saved, so stepping
through same-timestamp events cannot reveal a later review. Replay import
recomputes the selected scenario and verifies its result digest.

Optional `work_schedule_ifc.py --planning` replays the full bound schedule and
adds a distinct PLANNED schedule beside the untouched BASELINE. Construction
outputs use IfcRelAssignsToProduct; demolition/context/access/inspection use
IfcRelAssignsToProcess. Planned dates use exclusive next-midnight finish for
exact elapsed days and never fill Actual/Completion fields. If resources delay
any task, standard IFC CPM fields are omitted for all planned tasks; explicit
dependency-only diagnostics remain in BrainSNN properties. Resource/quantity
detail remains in the replay with false export flags. Native readback verifies
all original entities and assignments before atomic non-overwriting publication.

Focused construction-planning CI exercises native readback and actual browser
forms on Chromium/WebKit, desktop/phone, alongside the existing complete World
Builder gate. Offline cache v103 and live byte verification include the new
modules. See the feature guide and test commands before claiming release or
production qualification; a code merge alone is not rollout proof.
