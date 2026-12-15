---
type: project
description: Parametric warehouse and delivery operations extend the existing Industrial planning workbench
---

# Operations simulation

Owner request: assess Sehoon Park's configurable pallet shuttle simulator, then
"Build all then merge". Source: https://lnkd.in/p/gRRTA6qi .

Extend `/world/industrial-planning.html` with `?mode=operations`, reachable as
`/world/?open=operations-simulator`. The existing factory-layout mode and its
input IDs remain available. Do not create another independent planning product.

The operations model and event simulator use metres/seconds, bounded parameter
templates, shared resources, repeatable demand and a fixed reporting window.
One trace drives equipment playback and results. Queueing, unfinished work and
buffer occupancy must be retained; frame rate cannot affect the experiment.

In-memory review bundles retain normalized inputs and exact simulation results.
Saved studies retain the engine version, inputs and result digests; reopening
reproduces the full experiment and verifies those digests. Ranked alternatives
retain these compact studies and load full playback only for the selected row.
The reviewed space binding checks a
conservative footprint against the original map; it does not infer operating
parameters from a scan or certify swept-volume clearances.

Measured service-time CSV imports retain source references and digests.
Completion observations are compared separately, including unmatched work.
An input labelled measured is an operator assertion; it does not automatically
make the model physically validated. Calibration evidence cannot also be used
as independent validation with the same source identity.

The local Grace panel prepares allowlisted comparisons. The existing stdio MCP
server exposes operations example, compare, propose and rank tools, using the
same engine. `scripts/world-operations.mjs` provides offline JSON CLI access.
These tools do not connect a remote voice provider or dispatch physical robots.

See `docs/world-operations.md` for implemented model assumptions and validation.

## Fixed-camera dock replay, December 14

The [dock workflow](../docs/world-dock-replay.md) lives in Industrial planning at
`?mode=dock` with workspace entry `/world/?open=dock-replay`. It uses separate
camera controls and asset landmarks. Imported and manually seeded tracks stay
distinct from simulated operations and delivery-bay decisions. Only an operator
review of site scale enables the registered World Replay export. The optional
offline detector requires a separately trained checkpoint.

## Warehouse picking

`/world/?open=warehouse-picking` opens a dedicated Industrial planning tab.
The browser, portable exercise and optional Odoo 20 inventory viewer share
the same graph planner, route review and barcode checks. The six-line example
goes from 200 m in listed order to 115 m, including packing. Closing North A–B
makes it 120 m. These are authored graph results. The Odoo add-on requires a
site mapping and real-instance checks. Scans remain local, with no stock writes,
native Barcode modification or physical dispatch. See
[warehouse setup and limits](../docs/world-warehouse.md).

## Warehouse, dock and Grace integration, December 15

PR #421 is integrated with the paid Grace work while retaining all four Industrial
planning modes: factory layout, operations, dock replay and warehouse picking.
Keyboard tab navigation covers all four; returning to the warehouse preserves
local scan progress. The World shell cache is `v115-warehouse-grace` and includes
both feature sets and the Grace project module.

The optional Odoo adapter remains read-only under the signed-in Inventory user's
record rules. Review added strict positive integer company/warehouse IDs and
rejects malformed parsed fleet telemetry by omitting equipment while retaining
valid inventory. Configured file read/JSON errors remain explicit setup errors.
The combined tree passes 97 focused World tests, seven adapter record-double
tests, default-heap TypeScript lint, warehouse packaging and the Three.js import
guard. The expanded four-mode browser smoke is a CI gate; no live Odoo instance,
physical scanner or inventory write was exercised locally.
