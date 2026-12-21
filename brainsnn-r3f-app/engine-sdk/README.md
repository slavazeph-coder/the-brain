# BrainSNN Engine SDK 1.4.0

Prepare an editable World map, conservative robot route and traceable exports
from one versioned request. This kit contains the same implementation as the
BrainSNN workbench. The local runtime needs Node.js 22.6 or newer and no installed
dependencies, provider credential or network connection.

```sh
node example.mjs
node cli.mjs sample request.json
node cli.mjs run request.json result.json
node cli.mjs verify result.json request.json
node cli.mjs export result.json exported-result
```

Output paths must be new. The CLI refuses to overwrite existing files or reuse
an export directory. `verify` checks byte integrity and, when supplied, the
request binding. Hashes are not an authenticated signature or field validation.

```javascript
import { runSpatialEngine, sampleSpatialEngineRequest } from './index.mjs';
const receipt = runSpatialEngine(sampleSpatialEngineRequest());
console.log(receipt.status, receipt.artifacts);
```

The sample is authored geometry. Other accepted inputs are a BrainSNN World v1
or a bounded XYZ reconstruction plus registered camera poses. Reconstruction
proposals retain their scale and map-review requirements. Unsupported or blocked
exports are named in the manifest. Input is limited to 1 MiB, 10,000 points,
64 cameras and 128 World objects; output is limited to 4 MiB. Run the synchronous
function in a worker when using it inside a shared server or interactive app.

## Operations Crew

The kit also includes `runOperationsCrew`, `sampleOperationsCrewRequest`, and
`verifyOperationsCrewReceipt`. Six departments share the actual paired simulation
results and run thirty deterministic checks. The entered policy controls automatic
selection; no model API, ERP/MES write or hardware command is performed. Missing
held-out observations remain unavailable.

```sh
node cli.mjs sample-operations operations-request.json
node cli.mjs run operations-request.json operations-result.json
node cli.mjs verify operations-result.json operations-request.json
node cli.mjs export operations-result.json operations-artifacts
```

`runEngine(request)` and `verifyEngineReceipt(receipt, {request})` dispatch the
spatial, Operations Crew and site campaign families. The phone and site
rehearsal commands have separate local formats. Crew
requests allow at most three candidates, three seeds and 100 jobs per scenario.
The receipt contains computed findings, the policy decision, actual study and CSV
artifacts, and their hashes. Entered equipment costs are not supplier quotations.

Workbench: https://www.brainsnn.com/world/operations-crew.html

## Solve marked phone views and export an editable room

Mark the corners of a known rectangle on the floor, then label visible floor
corners and the bases and tops of features in overlapping frames. Save these
observations as a `brainsnn.phone-room.v1` JSON file. The example models a
linen room with a door, window and cart. Its 60 cm square sets the scale.

```sh
node cli.mjs sample-phone marks.json
node cli.mjs solve-phone marks.json room-bundle.json
node cli.mjs verify-phone room-bundle.json marks.json
node cli.mjs export-phone room-bundle.json room-files
```

Use UTF-8 inputs up to 1 MiB. The solver takes marked observations, so decode
your video separately in the browser. Keep the original clip and marks for
review. `verify-phone` recomputes the report from the bundled observations.
The optional second file checks the original marks against the bundle.
Browser projects can retain excluded or unmarked frames under `editor`.
The CLI validates their digest and structure separately. Only active marks
are included in the report and geometry exports.
Replay verifies the calculation only. It cannot authenticate the author,
recover missing pixels or establish that the reference size is correct.

`export-phone` repeats verification before creating a new directory. Inspect
the generated `room.py`, open it in Blender's Scripting workspace, run it to
create an editable scene, then save your Blender project. The CLI never
executes Python. Open `scene.json` in Object Studio or use the candidate
`world.json` in Site Rehearsal. The World needs scale and map review before
planning. The directory also contains `input.json` and `receipt.json` with
the original observations, camera poses, dimension sources and warnings.

```js
import { samplePhoneRoom, solvePhoneRoom, verifyPhoneRoom, comparePhoneRooms,
  exportPhoneRoomBlender, exportPhoneRoomScene } from './index.mjs';
const marks = samplePhoneRoom();
const room = solvePhoneRoom(marks);
verifyPhoneRoom(room, marks);
const script = exportPhoneRoomBlender(room);
const scene = exportPhoneRoomScene(room);
console.log(room.dimensions, room.checks, room.warnings, scene.objects.length);
const revised = solvePhoneRoom({ ...marks, thicknessM: 0.14 });
console.log(comparePhoneRooms(room, revised).filter(row => row.state === 'changed'));
```

For decoded RGBA images, use `detectPhoneTile(image)` for an isolated
high-contrast candidate and `snapPhonePoint(image, {u,v})` for nearby
corners. `trackPhonePoints(from, to, points)` accepts up to 196 taps on two
equal-sized images. Each image has integer `width` and `height` and a flat
`rgba` byte array. Review proposals before use. Reject rows with `ok: false`,
which preserve the previous pixel coordinates. Scores describe patch
correlation. Repeating patterns, motion blur and occlusion can break matches.
Pixel coordinates refer to the sampled image, with U right and V down.

The separate local stdio MCP tool `brain_phone_room` accepts
`{requestJson: JSON.stringify(marks)}` or `{}` for the authored example. Its
first text result contains the solved report. The tool makes no provider
calls and accepts no file paths. The invoking client receives the report,
so check its data policy before sharing private site measurements.

## Rehearse a site change offline

The site commands have a separate input and report format. Start with an
authored pump hall, then edit the scenario or generate one with
`rehearsalFromWorld(worldOrSpatialReceipt, goal)`.

```sh
node cli.mjs sample-site site.json
node cli.mjs rehearse site.json bundle.json
node cli.mjs verify-site bundle.json site.json
```

`rehearse` accepts a `brainsnn.site-rehearsal.v1` scenario up to 1 MiB in
UTF-8 and creates a JSON bundle with `input` and `report`. The report records
both routes, changes in distance, review requirements and any supplied process
or sensor evidence. `verify-site` reruns the bundled input and checks the full
report. Pass the original scenario as the second path to also check that the
input matches your copy. Successful replay cannot authenticate the author,
verify physical scale or approve a real action.

```javascript
import { sampleSiteRehearsal, runSiteRehearsal, verifySiteRehearsal } from './index.mjs';
const input = sampleSiteRehearsal();
input.additions.push({ id: 'temporary', kind: 'obstacle', x: 6, z: 7.5, w: 1, d: 2, h: 1 });
const report = runSiteRehearsal(input);
console.log(report.decision, report.deltaM, verifySiteRehearsal(report, input).valid);
```

You can add up to 16 temporary obstacles within the 128-object World limit.
For a reviewed rectangular floor, `siteAssets(report.world, input.attributes)`
returns an Object Studio scene and `exportSiteMJCF` produces static MuJoCo
XML. `segmentSitePoints` bounds operator-labelled XYZ points and reopens map
and scale review. `sweepSiteTilt` estimates rigid-box sliding and tipping
thresholds without modeling liquid motion. `analyzeProcessNetwork` checks
directed connectivity only. `analyzeSiteSensors` uses prerecorded samples.

The repository's separate local stdio MCP server exposes
`brain_site_rehearsal`. Call with `{}` for the sample or supply
`{requestJson: JSON.stringify(input)}` to run your scenario. The first text
result contains the same JSON bundle accepted by `verify-site`. The tool
echoes the input to its caller. Consider which client receives the data before
including private site details.

## Simulation lab

Run a reproducible campaign with a temporary obstruction. The same command
line verifies the complete calculation and writes a ranked dispatch CSV.

```sh
node cli.mjs sample-campaign dispatch.json
node cli.mjs run dispatch.json decision.json
node cli.mjs verify decision.json dispatch.json
node cli.mjs export decision.json comparison
```

```js
import { sampleSiteRehearsal, runSiteRehearsal, createSiteCampaign, runEngine,
  sampleSiteLoad, simulateSiteLoad, sampleSiteRobot, prepareSiteRobot,
  sampleSiteRobotTelemetry, compareSiteRobotTelemetry, createSiteCaptureStream,
  sampleSiteCapture, verifySiteCapture, exportSiteCaptureOBJ } from './index.mjs';
const site = sampleSiteRehearsal();
const report = runSiteRehearsal(site);
const request = createSiteCampaign(site, { trips: 36, targetMinutes: 50 });
console.log(runEngine(request).winner);
const load = { ...sampleSiteLoad(), speedMps: site.robot.speed };
console.log(simulateSiteLoad(report, load).flags);
const profile = sampleSiteRobot(report, site);
const plan = prepareSiteRobot(report, profile, site);
console.log(compareSiteRobotTelemetry(plan, sampleSiteRobotTelemetry(plan)));
const {frames, cellM, source} = sampleSiteCapture(report.world);
const stream = createSiteCaptureStream(report.world, {cellM, source});
for (const frame of frames) stream.push(frame);
const part = stream.checkpoint();
verifySiteCapture(part.report, part.world, part.sequence);
console.log(exportSiteCaptureOBJ(part.report).length);
```

For a continuing feed, archive each checkpoint before starting a new window.
On `capture_window_full`, save `stream.checkpoint()` and retry that frame.
Invalid or stale frames are rejected without advancing the window. A checkpoint
carries the unreviewed floor and guard areas forward. Retain an independent
source copy if you need to establish what was originally observed.

`await createSiteStereoSequence(rig, frames)` accepts 1–8 decoded side-by-side
RGBA frames with integer `timeMs` and a `Uint8ClampedArray` or `Uint8Array`
named `rgba`. Use per-eye width, height, fx, fy, cxLeft, cxRight, cy,
baselineMeters and a fixed 16-number row-major cameraToWorld for the left
optical frame. Feed the resulting estimated sequence into
`reconstructSiteCapture(world, sequence)`. See the [operating guide](https://github.com/slavazeph-coder/the-brain/blob/main/docs/world-site-rehearsal.md)
for capture limits, map review, engineering assumptions and recording formats.
Load checks and recording adapters are simulations. They do not authorize motion.

## Hosted project API

The bundle also exports `createProjectsClient`, `createIdempotencyKey` and
`ProjectsApiError`. The existing project client offers `engineCapabilities()`,
`runEngine(body)`, `getEngineRun(id)` and `prepareMutation('runEngine', [body])`.

```javascript
import { createProjectsClient } from './index.mjs';
const client = createProjectsClient({
  baseUrl: 'https://www.brainsnn.com/api/world/v1',
  apiKey: process.env.BRAINSNN_PROJECT_KEY,
  maxResponseBytes: 5 * 1024 * 1024
});
console.log(await client.engineCapabilities());
```

Only capabilities are public. Runs require an operator-provisioned project key,
the current project version and retained source IDs whose digest matches the
acquisition. Every run uses a stable idempotency key, rechecks authority, retains
its receipt and counts one processing job. This is synchronous bounded CPU work;
the existing processing API handles separately provisioned capture workers.

For a funded project, `prepareSiteCampaignProject(client, projectId, request)`
prepares a two-step upload and run. Call `await intent.run()` on the returned
intent to retain the input and use one processing job. Retry that same intent
after a dropped response to reuse both request keys. Link the retained
`.site-campaign.json` source on a proposed revision to provide planning context
to an existing paid Grace delegation. Field confirmation remains separate.

Full request/response and source-retention examples:
https://github.com/slavazeph-coder/the-brain/blob/main/docs/world-spatial-engine.md

Workbench: https://www.brainsnn.com/world/engine.html

## Native tools and product scope

Calibrated RGB-D reprojection and registered mesh fusion are separate existing
Python tools in the source repository. They require their documented dependencies
and source files; this JavaScript kit does not execute those tools. RAM 3 is a
separate Blur Labs research preview and is not included. No physical robot is
commanded, and no model-provider request or payment is made by the local runtime.
Grace delegation and paid model allowances remain in the saved Projects service.

## Distribution

This is a versioned integration kit from the BrainSNN repository. It does not
introduce a new open-source license for BrainSNN. Component notices are retained
in the bundle. Commercial/private deployment terms are arranged with XIO through
the API access form: https://www.brainsnn.com/world/api.html#waitlist

## Phone measurements and fleet history

```js
import { evaluatePhoneEstimate, createFleetIndex, fleetExample } from './index.mjs';
const estimate = evaluatePhoneEstimate({source:'phone-readings', lengthsM:[1,1.004]});
const index = createFleetIndex(fleetExample());
const monday = index.query({layout:'before', compareLayout:'after', weekday:1, startHour:9, endHour:10});
console.log(estimate.distanceM, monday.summary.waitingS, monday.comparison.distanceM);
```

Use `evaluatePhoneSpan(capture)` to require a two-pass sensor file. A successful
check measures repeatability. The result remains an unverified estimate. For
fleet imports, pass one floor in metres using the shape of `fleetExample()`.
Hour filters use the site's time zone. Compare observed times and work volumes
before using the travel totals to assess a layout.

The local stdio MCP tools `brain_phone_span` and `brain_fleet_history` take a
`requestJson` string (16 KiB and 1 MiB respectively). Only the fleet tool here
allows omission to open an authored example. Pass the same query as `options`
for a fleet summary without the heatmap cells. Neither tool changes a project,
approves measurements or issues commands.
