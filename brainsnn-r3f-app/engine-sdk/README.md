# BrainSNN Engine SDK 1.2.0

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

`runEngine(request)` and `verifyEngineReceipt(receipt, {request})` dispatch the two
documented schema families. The original spatial exports remain available. Crew
requests allow at most three candidates, three seeds and 100 jobs per scenario.
The receipt contains computed findings, the policy decision, actual study and CSV
artifacts, and their hashes. Entered equipment costs are not supplier quotations.

Workbench: https://www.brainsnn.com/world/operations-crew.html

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
