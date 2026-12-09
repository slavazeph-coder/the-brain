# Trade coordination in the Workspace

Open **Renovation → Coordinate building trades**, or use
`/world/?open=trade-coordination`. This is a native World Builder tool with local
IFC intake, a shared 3D view, editable trade routes, geometric clash/clearance
checks, sourced project requirements, bounded local or AI-assisted design
proposals and portable review exports.

The product reference is [Bret Jenny's Chaseway post](https://www.linkedin.com/posts/thebret_construction-aec-bim-activity-7532206544961118208-wEZk),
shared by the owner on December 2, 2026. Its shared-model coordination and review
handoff are useful here. The linked run required account access, so its automatic
design, delivery-time and regulatory-compliance claims were not independently
verified. No proprietary Chaseway code or service is used.

The later service-design reference is [Solvaix's original simulated restaurant
demonstration](https://x.com/Solvaix/status/2127846480975372671), also described in
[Daniel Rodríguez Miguel's LinkedIn post](https://www.linkedin.com/posts/drmiguel22_aiagents-bim-mepengineering-activity-7533832007210917889-XiEI).
The source describes seven trade designers sharing a model and three additional
reviewers, with findings about a freezer drain, sprinkler obstruction and hot-water
run length. It explicitly identifies the building as a simulation and retains
licensed engineering plus hydraulic/load calculations for a real job. This
implementation adopts explicit trade ownership, shared candidate geometry,
cross-trade requests and final review; it does not reproduce or independently
validate the source's model-performance or NYC/NFPA claims. The other supplied
short link, `https://lnkd.in/p/gK9_ZbJm`, exposed only a LinkedIn sign-in page during
research. Its author, project and feature claims remain unverified.

## Building-scale study

The same tool also runs a synthetic 8-storey study: five rule-based specialists and a reviewer, with clashes
resolved round by round and every count taken from the geometry. See [building-coordination.md](building-coordination.md).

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
7. In **Service design & review**, enter equipment ports, service connections and
   sourced project requirements, or open the authored restaurant example. Choose
   **Plan routes locally** or, with owner access and consent, **Run AI design team**.
   Preview the candidate and its findings before accepting or rejecting it. Save
   the service design review package to retain the equipment data and run receipts.

The editor imports source geometry rather than reconstructing services from a
picture. Existing workspace capture, model compilation and map-editing tools are
the preparation path for images and PDFs. Local planning, checks and exports do
not send the model to an AI provider. The optional AI team sends the normalized
building slice, entered service context, brief and earlier designer statements
only after explicit consent. Original photos, video and source IFC bytes are not
sent by this endpoint.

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
be entered manually and still participate in clash and clearance checks. The
service-design layer can also propose the straight path between explicitly
entered drainage ports, but only with a sourced fall requirement that every
segment satisfies; it does not search arbitrary drainage detours. No trade
receives hydraulic/electrical sizing, fittings, equipment selection or a design
approval from this geometry calculation.

## Entered service intent and project requirements

The companion `brainsnn.trade-design-context.v1` record binds to the building's
source SHA-256 and revision. It contains equipment, external connection ports,
service types, trade ownership, connection dimensions/rates, temperature zones
and project rules. Equipment can reference a known source obstacle. Ports must
belong to equipment, lie inside the review volume and remain outside any linked
equipment envelope. A connection joins two compatible ports of the same service.

The seven designer roles are kitchen exhaust, HVAC, gas, water, drainage, power
and fire protection. Kitchen exhaust is a separate design responsibility while
its geometric routes remain HVAC ducts. The existing lighting and pool routes
continue to participate in coordination, but they are not additional AI roles.

Rules require an evidence label and locator before evaluation. The optional
evidence digest records source identity; the application does not retrieve the
referenced document or certify its authority. The complete equipment/rule JSON
editor preserves all evidence fields. Missing evidence stays **not evaluated**.
These are supplied project requirements, not a built-in jurisdictional code
library. `codeCompliance` remains `not-assessed` even when every entered rule
passes.

Routine guided connection edits retain existing equipment kinds, evidence
digests/locators and additional rules that the compact form does not display.
Changing an evidence label deliberately requires a fresh reference instead of
retaining an obsolete digest under a new label. Use the complete JSON editor for
the full evidence record and requirements outside the guided fields.

| Rule | Deterministic check | Qualification |
| --- | --- | --- |
| `maximum-length` | Compare full 3D centreline length against the entered metre limit | Does not calculate hot-water delivery time, pressure loss or equipment capacity |
| `gravity-fall` | Require every segment to fall; each horizontal run must meet the entered minimum fall/run ratio | Rising or level segments fail; this is not drainage sizing, venting or hydraulic design |
| `freeze-exposure` | Intersect the route envelope with selected temperature zones and inspect the entered protection state | Recorded sub-zero exposure with no protection fails; intersected zones with missing temperature/evidence or incomplete protection remain not evaluated; a reviewed protection record is not proof of thermal performance |
| `protected-volume` | Check an entered volume around a port against source obstacles and non-excluded service envelopes | A clear box is not sprinkler discharge coverage or regulatory approval; a fixed beam cannot be removed by a route designer |

Connection checks also report missing routes and mismatched endpoints. Local
search treats entered protected volumes and unprotected cold/unknown zones as
additional blockers. An operation that conflicts with these constraints remains
unresolved and leaves the working model unchanged. No failed search may relax a
rule, invent protection evidence, change a rate or alter source geometry.

Context limits are 64 equipment records, 128 ports, 48 connections, 32 zones,
128 rules and 512 KiB. The geometry limits above still apply; the server's smaller
request and prompt budgets can require a smaller AI review slice.

## What the authored restaurant example establishes

The example is an explicitly authored 20 × 6 × 16 m review volume, not a measured
restaurant or a reconstruction of the Solvaix model. Its seven connections and
illustrative rules deliberately expose three semantic findings. The rule values
are example inputs, not quoted NYC or NFPA requirements.

| Initial finding | Local planner result | Remaining boundary |
| --- | --- | --- |
| Hot-water route is 11 m against an entered 8 m limit | Shortens the route to 7 m while preserving both ports and dimensions | Hydraulic performance and delivery time are not evaluated |
| Falling drain crosses a recorded −18 °C zone with no protection | Uses the direct falling path outside that zone; its fall/run ratio is approximately 0.0667 against the entered 0.02 minimum | Freeze protection is not invented; drainage sizing and field conditions remain unverified |
| A source beam intersects the entered sprinkler protected volume | Keeps the source beam, port and protected volume unchanged and reports the obstruction | Requires an explicit human design decision; moving the head and volume also requires a matching route-endpoint change and a new review |

The reproducible local result changes only the water and drainage routes. It has
zero geometric issues, ten passing project checks and one failed project check:
the sprinkler/beam obstruction. All seven routes remain unpriced. It records
zero provider calls and no independent AI reviewers. This demonstrates why a
geometrically clear model can still have an unresolved service requirement.
The [core fixture tests](../tests/world/trade-design.test.mjs) also prove that an
explicit human port/volume relocation can clear that example obstruction only
after the matching route endpoint is updated; the old receipt then fails the
new input hash. None of these results constitutes a real-building approval.

Local service planning runs in a terminable background worker in supported
browsers. Receipt replay uses the same background path, so applying or reopening
a recorded proposal does not run all of its route searches on the UI thread.
The worker returns a draft and never directly changes the displayed model.

## Actual AI designers and independent final review

The AI mode uses the configured server provider through
[`tradeReview.js`](../brainsnn-r3f-app/src/server/tradeReview.js). Each selected
role with at least one connection makes a separate provider call. Empty roles
are skipped without a fabricated transcript entry. The calls are sequential:
each designer receives the current working candidate, deterministic checks and
the actual earlier designer summaries, requests, questions and tool results.

Provider output is a bounded JSON request to the same local tools. A designer
may supply route points or request the bounded reroute operation for its own
unlocked connections. The original endpoints, direction, dimensions, clearances,
rates and locks are enforced by code. Equipment, ports, zones, rules, source
obstacles, unrelated routes and unselected trades remain immutable. Drainage
requires explicit falling points and a sourced fall rule; the general reroute
operation is rejected for drainage. Invalid references, extra approval fields,
malformed output and attempted ownership changes stop the run.

After the initial designers, the service can select **one** correction. It uses
a concrete request sent to an already-run trade, an existing geometry finding,
an unresolved tool operation or a failed rule that can be addressed by editing
an eligible route. Fixed-source obstructions and evidence-only gaps do not grant
permission to edit equipment or requirements. The correction can still remain
unresolved; there is no repeated negotiation loop.

Three final reviewer calls then inspect the same completed candidate:

- **Geometry** examines endpoints, locks, conservative clashes and clearances.
- **Systems** examines service compatibility, entered project rules and missing
  hydraulic/load information.
- **Evidence** examines provenance, scale uncertainty and unsupported claims.

Each reviewer receives the designer dialogue and deterministic checks, without
the other reviewers' opinions. No design mutation occurs after these reviews.
They are independent review roles using the configured provider/model, not a
claim that three different model families or licensed professionals reviewed
the building. Reviewer findings cannot replace calculated results.

The returned `brainsnn.trade-design-run.v1` receipt includes hashes for the base
model, context/input and candidate; every actual stage's inputs, outputs, tool
results, timestamps and call index; the candidate model; recomputed geometry and
semantic checks; and the three final critiques. The server and browser replay
the accepted tool operations and recompute the hashes/checks before using the
receipt. The UI retains the result as a draft until explicit acceptance.

Source, geometry, brief, role-selection and service-input edits invalidate the
current proposal. Pending form edits block running, accepting and exporting
until they are applied or discarded. A new source resets its service context;
older receipts for the same source can remain as history but cannot be accepted
against a different input hash. Cancelled or superseded worker/provider results
cannot replace newer inputs or the current model.

`execution.identityStatus: configured-provider-declaration` identifies an AI
receipt. The overall model field records server configuration; each stage can
also retain the provider-returned model version. These fields and imported human
decisions are declarations, not signed attestations. Replaying a JSON receipt
checks internal consistency and source binding; it cannot independently prove
which remote model executed it. Local mode instead records
`deterministic-local-execution`, null provider/model fields, zero paid calls and
no model-reviewer stages.

## Owner access, server setup and bounds

AI requests reuse `worldProcessing.ownerSession(req)`. Connect through the
existing World Builder owner session or the tool's **Owner connection** control.
Visitor sessions do not authorize provider calls. The trade endpoint authenticates
before parsing the body, requires explicit consent and recomputes the complete
design input digest before spending a provider call. Keep provider keys and
owner passcodes out of prompts, exports, source control and browser variables.

| Setting | Behavior |
| --- | --- |
| `GEMINI_API_KEY` | Existing server-only provider credential; an initialized provider is required |
| `WORLD_TRADE_REVIEW_ENABLED` | `0`, `false` or `off` disables AI trade review; otherwise availability also requires the provider and ready owner access |
| `WORLD_TRADE_REVIEW_MODEL` | First-choice model for all trade designer and reviewer calls |
| `WORLD_REVIEW_MODEL`, then `GEMINI_MODEL` | Fallback model settings when the trade-specific setting is absent |
| Built-in fallback | `gemini-3.5-flash`; a configured name is not proof the provider currently accepts it |
| `GEMINI_HOURLY_CEILING` | Shared process-wide provider-call ceiling; each actual call consumes it, and `0` stops paid calls; this is not a currency budget |
| Existing processing configuration | Owner readiness follows the existing passcode/worker setup in [processing operations](brainsnn-processing-setup.md); trade review creates no reconstruction or GPU job |

Use `GET /api/world/trade-review/status` to inspect `available`, provider/model
declarations, supported roles and limits. Availability describes configuration;
it does not make a probe call or establish model quality. An owner-authorized
`POST /api/world/trade-review/run` accepts exactly
`{model, context, brief, roles, inputSha256, consent:true}` with the existing
Bearer session token. A successful response is `{report}`. Both paths are
mounted before the general JSON parser and worker proxy.

| Limit | Default |
| --- | --- |
| Designers / revisions / final reviewers | Up to 7 / 1 / 3 |
| Actual provider calls | Up to 11; one nonempty selected trade uses 4 or 5 |
| Brief | 2,000 characters |
| Raw HTTP request | 512 KiB, uncompressed JSON |
| Initial normalized project payload | 64 KiB |
| Complete prompt including system instructions | 128 KiB per call |
| Model JSON output / complete returned report | 32 KiB per call / 512 KiB |
| Output-token request | 4,096 for a designer; 2,048 for a reviewer |
| Provider HTTP timeout | 30 seconds per call |
| Whole-run deadline | 180 seconds; factory overrides cannot exceed 240 seconds |
| Runs per owner session / process | 3 per hour / 10 per hour |
| Concurrent trade runs | 1 per process, with one active run per session |

Application retries and SDK transport retries are disabled. Every actual
invocation first consumes the shared provider ceiling. The existing project
review endpoint also explicitly disables SDK retries so its zero-application-retry
setting means one transport attempt per specialist call.

Cancellation aborts the transport and stops later roles. If a provider transport
ignores cancellation, its slot remains occupied until it settles. Whole-run
deadlines are checked both by a timer and by elapsed time before further paid
calls. Failed or cancelled runs do not refund their reserved quota. Raw provider
errors are replaced with bounded client messages; failed AI work is never
silently relabelled as a local result.

Run counters and active slots are process-local and reset on restart. These are
not shared limits across replicas. Constructor overrides support controlled
tests/integration; they are not additional environment-variable settings. The
local planner remains available without an AI credential or paid calls.

## Source changes, review history and exports

The original source snapshot is immutable. Editing the parent workspace map makes
its active coordination review stale until the user reloads the new map. A
proposal binds to the complete normalized model, including rate and review edits.
Pending form changes must be applied or discarded before exports. Imported
sessions verify the complete model SHA-256, the replay's source identities and
its final design state. The latest 32 recorded design states are retained; a
truncation flag identifies a longer session. Compact session downloads are capped at 12 MiB, dropping older replay steps when needed so the exported file fits the 16 MiB reopen limit. Browser-local work is retained by
exporting the JSON or saving a project snapshot.

Geometry-only sessions keep the `brainsnn.trade-session.v1` format. When service
design inputs are present, the combined download uses
`brainsnn.trade-session.v2` and includes `brainsnn.trade-design-state.v1` data.
Both session versions reopen through the same file input. A standalone
`brainsnn.trade-design-package.v1` JSON file also reopens there, restoring its
model, equipment/rule context and validated receipts.

Service history keeps the four most recent run receipts, including their
original inputs and pending/accepted/rejected decisions. `historyTruncated`
records when older receipts have been removed. The combined review/replay JSON
is capped at 12 MiB: older geometry replay steps can be dropped with their
truncation flag, and an oversized remainder is refused. **Add to saved project**
uses a single current geometry snapshot and has a 512 KiB limit while retaining
the service design state. A larger review must be downloaded as JSON; it is not
silently reduced to a misleading partial service receipt.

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
| `service-design-review.json` | Current model and source-bound equipment/rule data, original run inputs, replayable receipts and recorded acceptance/rejection decisions |
| `service-design-review.html` | Printable service requirements, deterministic findings, latest run and complete embedded review data |

IFC and BCF use the same Y-up → Z-up conversion: `(x,y,z) → (x,-z,y)`.
Deterministic GlobalIds identify the new study elements. Original IFC elements
are not overwritten or misidentified as the new proxy solids. The new
`Pset_BrainSNN_TradeCoordination` retains exact model/source hashes and explicit
verification states. BCF references the **exported coordination IFC**, so keep
both files together.

The service design package is capped at 8 MiB and revalidates its retained
receipts on import/export. It supplements the coordination IFC and BCF; those
interchange files do not turn provider dialogue or entered semantic rules into
a certified engineering model.

Costs are arithmetic based on user-entered per-metre rates. The tool does not
infer supplier quotes, labour, fittings, equipment, tax, waste or project totals.
Clash-free geometry does not establish system performance, maintenance access,
penetration approval, fire coverage, regulatory compliance or installation
readiness. Those remain separate designer review decisions.

## Verification

```sh
node --test tests/world/trade-coordination.test.mjs tests/world/trade-coordination-export.test.mjs tests/world/trade-design.test.mjs
python -m pytest tests/world/test_trade_coordination_interchange.py -q
cd brainsnn-r3f-app && npm run test:run && npm run build && cd ..
WORLD_BROWSERS=chromium,webkit python tests/world/trade_coordination_browser_smoke.py
WORLD_BROWSERS=chromium,webkit python tests/world/trade_design_browser_smoke.py
```

The native interchange suite reopens IFC4 with IfcOpenShell, applies EXPRESS
schema rules, tessellates every solid and compares independently transformed
bounds. BCF XML is validated against the unchanged official buildingSMART 2.1
XSDs committed with source/hash/license attribution under
`tests/world/fixtures/bcf-2.1`. Every selected BCF component must resolve to the
matching exported IFC element. These are software interoperability checks on
authored fixtures, not qualification of a building or installed MEP system.

The shared design tests exercise all four rule types, the exact restaurant
outcome above, ownership, locked routes, immutable evidence/rates, drainage fall
and receipt replay. The backend contract tests in
[`tradeReview.test.js`](../brainsnn-r3f-app/src/server/tradeReview.test.js) use
authored provider responses against the real HTTP service. They verify the
seven-designer/one-correction/three-reviewer order, identical final-review
inputs, exact call counting, consent/authentication, source hashes, malformed
outputs, quotas, deadlines, cancellation and error redaction. The service-design
browser fixture also labels its model transport as authored.

**No live provider execution or provider-quality result has been established by
these fixtures.** A real provider run requires a configured server, owner access
and consent, and must retain its actual receipt separately. Browser, schema and
software contract passes do not establish installation readiness or compliance.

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
