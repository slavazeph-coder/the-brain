# Trade coordination in the Workspace

Open **Renovation → Coordinate building trades**, or use
`/world/?open=trade-coordination`. This is a native World Builder tool with local
IFC intake, a shared 3D view, editable trade routes, geometric clash/clearance
checks, bounded reroute proposals and portable review exports.

The product reference is [Bret Jenny's Chaseway post](https://www.linkedin.com/posts/thebret_construction-aec-bim-activity-7532206544961118208-wEZk),
shared by the owner on December 2, 2026. Its shared-model coordination and review
handoff are useful here. The linked run required account access, so its automatic
design, delivery-time and regulatory-compliance claims were not independently
verified. No proprietary Chaseway code or service is used.

## Use the tool

1. Open the authored service-bay example, use the current rectangular workspace
   map, choose a completed metric model from the workspace, or open a local IFC,
   compiler `scene.json`, floor-map JSON or saved coordination review.
2. Add or select a route. Choose HVAC, water, drainage, power, lighting, gas, pool
   or fire protection. Enter its centreline points, width, height and required
   clearance in metres. Y is up. Lock routes that the planner must preserve.
3. Apply changes. The same check runs against the represented building obstacles,
   every other route, the review volume and non-adjacent parts of the route itself.
   Hard clashes and insufficient clearance are reported separately.
4. Select an unlocked route and choose **Propose a clear route**. The local worker
   searches a bounded rectilinear graph. Both endpoints stay fixed. Inspect the
   proposed design, then accept or reject it. Acceptance checks the exact current
   model and recomputes conflicts; an old proposal cannot change a newer design.
5. Record the jurisdiction, applicable code/standard editions, responsible reviewer
   and remaining decisions. Enter rates where you have them. Missing rates stay
   unpriced and a zero rate remains zero.
6. Export the design/replay JSON, coordination IFC, BCF issues, quantities/cost CSV
   and print-ready HTML report. The report can be printed to PDF in a browser.
   **Add to saved project** uses the existing workspace chooser.

The editor imports source geometry rather than reconstructing services from a
picture. Existing workspace capture, model compilation and map-editing tools are
the preparation path for images and PDFs. No image or model is sent to an
external service by this coordinator.

## Geometry and search contract

The complete model has schema `brainsnn.trade-coordination.v1`. It includes the
exact source digest, source kind and revision, declared scale, metre/Y-up bounds,
source obstacle IDs, routes, entered rates and review notes. Compiler input uses
the existing stable component graph and exact scene bytes. IFC uses the pinned
local reader and declared IFC length unit; represented elements without preview
geometry cause intake to fail. Compiled or IFC sources that retain unknown coverage are refused until a complete model slice is supplied. Unknown/no-go footprints in a workspace map block the full review height. IFC GlobalIds are retained as source metadata.

Source shapes are represented by world-axis-aligned bounds. Route segments use
their endpoint bounds expanded by half the width in X/Z and half the height in Y.
The caps and any diagonal segment therefore have conservative envelopes. This
can flag a false clash around a rotated shape or a represented wall opening. It
does not justify deleting or cutting the source building geometry.

Hard intersection requires positive overlap. Exact contact is not penetration.
The clearance test expands each route envelope by its entered margin; between
two services it uses the larger entered clearance. This is a conservative box
test, not an exact Euclidean surface-distance computation. The full route plus
clearance must also fit within the explicit review volume.

Limits are 512 source obstacles, 48 routes, 25 points per route, 384 total route
segments, a 2 MiB model and a 300 m extent on each axis. Search runs in a dedicated
browser worker with a 16,000-node budget. It first tests simple axis-order paths and single offset planes with a complete self-clash check,
then a graph containing the endpoints, boundary offsets and faces of up to 20
nearby blockers. Every candidate edge is tested against **all** represented
blockers. Failure means no proposal was found within the bounded search, not that
no constructible route exists.

Drainage auto-rerouting is disabled both at proposal and acceptance: a general
orthogonal detour cannot establish a continuous gravity fall. Drainage routes can
be entered manually and still participate in clash and clearance checks. No trade
receives hydraulic/electrical sizing, fittings, equipment selection or a design
approval from this geometry calculation.

## Source changes, review history and exports

The original source snapshot is immutable. Editing the parent workspace map makes
its active coordination review stale until the user reloads the new map. A
proposal binds to the complete normalized model, including rate and review edits.
Pending form changes must be applied or discarded before exports. Imported
sessions verify the complete model SHA-256, the replay's source identities and
its final design state. The latest 32 recorded design states are retained; a
truncation flag identifies a longer session. Compact session downloads are capped at 12 MiB, dropping older replay steps when needed so the exported file fits the 16 MiB reopen limit. Browser-local work is retained by
exporting the JSON or saving a project snapshot.

Replay shows actual saved changes and decisions. It does not synthesize an agent
conversation or claim to show construction timing. Supported browsers can record
the saved design sequence as video. Recording and source loads are cancellable,
and late callbacks cannot overwrite a newer source.

Every export recomputes the coordination check for the supplied model and rejects
stale/tampered findings or a mismatched digest. Exported geometry and review
results cannot claim `codeCompliance` beyond `not-assessed`.

| Export | Contents |
| --- | --- |
| `coordination-review.json` | Full current model, exact model/source digests, findings, review notes and saved design replay |
| `trade-coordination.ifc` | Independent IFC4 study with source obstacle proxies, typed duct/pipe/cable segment envelopes and trade systems |
| `trade-coordination.bcfzip` | BCF 2.1 open issues, matching IFC selections, source/model identities and camera viewpoints; available when there are issues |
| `coordination-quantities.csv` | Centreline lengths, bends, entered rates, currency, priced subtotals and unpriced rows |
| `coordination-report.html` | Self-contained printable report with source evidence, geometry findings and remaining design checks |

IFC and BCF use the same Y-up → Z-up conversion: `(x,y,z) → (x,-z,y)`.
Deterministic GlobalIds identify the new study elements. Original IFC elements
are not overwritten or misidentified as the new proxy solids. The new
`Pset_BrainSNN_TradeCoordination` retains exact model/source hashes and explicit
verification states. BCF references the **exported coordination IFC**, so keep
both files together.

Costs are arithmetic based on user-entered per-metre rates. The tool does not
infer supplier quotes, labour, fittings, equipment, tax, waste or project totals.
Clash-free geometry does not establish system performance, maintenance access,
penetration approval, fire coverage, regulatory compliance or installation
readiness. Those remain separate designer review decisions.

## Verification

```sh
node --test tests/world/trade-coordination.test.mjs tests/world/trade-coordination-export.test.mjs
python -m pytest tests/world/test_trade_coordination_interchange.py -q
cd brainsnn-r3f-app && npm run build && cd ..
WORLD_BROWSERS=chromium,webkit python tests/world/trade_coordination_browser_smoke.py
```

The native interchange suite reopens IFC4 with IfcOpenShell, applies EXPRESS
schema rules, tessellates every solid and compares independently transformed
bounds. BCF XML is validated against the unchanged official buildingSMART 2.1
XSDs committed with source/hash/license attribution under
`tests/world/fixtures/bcf-2.1`. Every selected BCF component must resolve to the
matching exported IFC element. These are software interoperability checks on
authored fixtures, not qualification of a building or installed MEP system.

## Related outstanding work

This release also corrects the prior mobile capture-label browser gate and the
registered-mesh presentation's transform, shadow-clipping and reset behavior.
The full registered-mesh path, multi-scan inputs, orthophoto preview, compression
and existing API orchestration remain documented in
[registered mesh workflow](world-registered-mesh.md).

Physical-room quality, automatic scan alignment, model-based de-lighting,
automatic semantic restyling, licensed engineering/code evaluation and native
destination application qualification are separate work. They require the
corresponding captures, models, hardware or application access; successful browser
and export tests do not supply those measurements or permissions.
