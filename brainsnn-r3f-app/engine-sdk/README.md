# BrainSNN Spatial Engine 1.0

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
