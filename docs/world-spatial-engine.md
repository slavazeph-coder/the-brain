# BrainSNN Spatial Engine

BrainSNN Spatial Engine exposes one bounded operation through a shared
JavaScript module, a downloadable SDK, the World Projects API and a Python
client. The operation composes BrainSNN's existing reconstruction-to-map
proposal, route planning and export algorithms. A customer can run the same
calculation in a local process or submit it to a private project without opening
the studio.

The current operation takes an existing World map or a reconstruction's camera
poses and point sample. It produces a map, an eligible route, portable artifacts
and a receipt binding the inputs and output bytes. Raw-video reconstruction,
native RGB-D fusion and learned inference retain their existing worker-specific
interfaces and qualification requirements.

The project engine API also accepts the separate
[`operations-crew.request.v1` family](world-operations-crew.md), which performs
bounded operational comparisons and deterministic specialist checks. The
spatial request described here keeps its existing schema, behavior and receipt.
A third family, [Site Rehearsal dispatch campaigns](world-site-rehearsal.md#simulation-lab),
compares policies under repeatable delays. All three share the retained-source,
project-version and idempotency envelope. The request schema determines the
operation and result schema.

## Run locally

From a repository checkout with Node 22.6 or newer:

```sh
node examples/spatial-engine.mjs
node examples/spatial-engine.mjs --receipt > authored-engine-receipt.json
```

The example runs an explicitly authored floor and checks each artifact's byte
count and SHA-256. It requires no API key and makes no network request. Its
receipt does not establish that a physical site was captured or a robot was
tested.

The same interface is available in
[`spatial-engine.mjs`](../brainsnn-r3f-app/public/world/spatial-engine.mjs):

```js
import {
  runSpatialEngine,
  sampleSpatialEngineRequest,
  spatialEngineCapabilities,
} from '../brainsnn-r3f-app/public/world/spatial-engine.mjs';

const catalog = spatialEngineCapabilities();
const request = sampleSpatialEngineRequest();
const receipt = runSpatialEngine(request);
console.log(catalog.engine, receipt.status, receipt.artifacts);
```

The module is synchronous and deterministic for the same supported request and
engine version. A UI or shared HTTP service runs it in a dedicated worker so the
bounded computation does not occupy the main event loop. The downloadable
`/world/BrainSNN-Engine-SDK.zip` packages the engine and project client behind
`index.mjs`, together with its command-line entry point and example. The package
does not install or enable a third-party model.

## Input contract

Use schema `brainsnn.spatial-engine.request.v1` and operation
`reconstruct-plan-export`.

| Field | Meaning |
| --- | --- |
| `input.kind: "world"` | `input.world` is an existing World map with explicit provenance, `scaleReviewed` and `mapReviewed` flags. |
| `input.kind: "reconstruction"` | `points`, a `brainsnn.reconstruction.v1` record and optional map proposal options. Camera poses and points are already reconstructed. |
| `acquisition.source` | Source name, `input-json` or `external-capture`, and a lowercase SHA-256. |
| `acquisition.coordinateFrame` | `right-handed-y-up` or `colmap`, matching the supported input convention. |
| `acquisition.units` | World inputs use `m`; camera/cloud reconstruction proposals use `arbitrary`. |
| `acquisition.calibration` | A basis and description. Bases are `authored`, `sensor-reported`, `operator-supplied`, `model-estimated` or `unknown`. |
| `robot` | Width, depth and speed, with an optional margin and name. This describes a planning envelope. |
| `goal` | Optional `{x,z}` inside the World; otherwise run the existing coverage planner. |
| `exports` | Unique choices from `world`, `route`, `usd` and `proof`. |

For `input-json`, `acquisition.source.sha256` must equal
`spatialEngineHash(request.input)`. `spatialEngineCanonical(request.input)`
returns the exact UTF-8 JSON text to retain as its source. Do not append a newline
before hashing or uploading that text. Keys are recursively sorted and numbers
use JavaScript's JSON encoding; ordinary Python JSON encoding is not a substitute
for that canonicalization, particularly for floats.

An `external-capture` hash identifies a separately retained capture. The local
engine records that declaration without fetching the capture or asserting that
the supplied geometry was derived from it. Hosted execution additionally checks
that the hash belongs to a listed retained source in the same project. Neither
check authenticates the physical sensor or independently measures scale.

Reconstruction inputs support bounded points and calibrated camera conventions.
The proposal algorithm preserves unreviewed map and scale status. A caller's
World review flags remain declarations; they do not become a physical validation
receipt. Existing planning restrictions determine whether a route is produced.

## Results and integrity

For this spatial operation, the receipt identity is
`{id: "brainsnn-spatial-engine", version: "1.0.0"}`. Operations crew runs instead
return `brainsnn.operations-crew.receipt.v1` from `brainsnn-operations-crew`.
The Python client binds each prepared request to its expected receipt schema,
engine ID and version, and rejects a result from the other engine family.
`get_run` accepts only the supported exact receipt/engine combinations. The
hosted wrapper's `kind: "spatial-engine-run"` is retained for both families.

The result uses `brainsnn.spatial-engine.receipt.v1` and includes:

- `status`: `ready`, `review_required` or `route_blocked`.
- `inputSha256`, `requestSha256`, stage input/output hashes and `receiptId`.
- The normalized/proposed `world` and the available `route`.
- Artifacts with `name`, `mediaType`, exact UTF-8 `content`, `bytes` and `sha256`.
- An artifact manifest, its digest and explicit qualification fields.

`verifySpatialEngineReceipt(receipt, {request})` checks the receipt against the
submitted request and exported bytes. Export omissions are recorded in
`manifest.omittedExports`: an unreviewed reconstruction preserves World/proof
artifacts while leaving route/USD unavailable. The USD exporter also requires
the existing supported floor geometry.

`ready` means the software operation completed under the declared planning
inputs. `review_required` preserves a map that does not meet the planning gate.
`route_blocked` preserves a valid request for which the planner found no route.
An unavailable route is not replaced with a straight-line path. An export
receipt does not authorize a robot command or establish collision safety in the
physical world.

The USD artifact is a portable representation of the reviewed/static planning
geometry. A downstream simulator must still supply its own robot, contact,
sensor and dynamics configuration and pass its qualification checks.

## Hosted API

The route is mounted at `/api/world/v1/engine` inside the existing private World
Projects service. It uses the existing PostgreSQL-backed tenant, project and
usage records.

The machine-readable [OpenAPI 3.1 contract](../brainsnn-r3f-app/public/world/spatial-engine.openapi.json)
is served at `/world/spatial-engine.openapi.json` and includes the input,
receipt, artifact, capability and error schemas.

| Request | Access | Result |
| --- | --- | --- |
| `GET /engine/capabilities` | Public; no credential required | Engine catalog and execution limits. This is configuration discovery, not a field benchmark. |
| `POST /engine/runs` | Provisioned project key; `project:read` and `processing:write` | Execute a bounded operation and retain its result. |
| `GET /engine/runs/{run_id}` | Same tenant/project authority; `project:read` and `processing:read` | Read a retained run. |

The complete POST body has exactly four fields:

```json
{
  "project_id": "project_identifier",
  "expected_version": 2,
  "source_ids": ["retained_source_identifier"],
  "request": {
    "schema": "brainsnn.spatial-engine.request.v1",
    "operation": "reconstruct-plan-export"
  }
}
```

The abbreviated `request` above shows the envelope only. Supply the complete
input, acquisition and robot fields from the local contract or sample helper.
All sources must belong to the target project; the acquisition hash must match
at least one of them. Supply 1–12 unique retained source identifiers. Project and
source identifiers use `[a-z][a-z0-9_-]{7,63}`. Source upload remains part of the
World Projects API.

Use `Authorization: Bearer <provisioned-project-key>` and a stable
`Idempotency-Key` of 16–128 characters from `[A-Za-z0-9:_-]`. The API checks the
current project version and authority. A successful run is stored and its engine
usage counted once as `processing_jobs_started`. An identical retry returns the saved run; changing a body
while reusing its key is an error. A request that fails before a durable result
exists must not be described as a completed run.

Responses have the form `{kind: "spatial-engine-run", run, replayed?}`. The run contains its identifier
(`engrun_` followed by 24 hexadecimal characters), `project_id`,
`project_version`, `source_ids`, `created_at`, `source_revision` and the engine
receipt in `result`. The HTTP envelope is limited to 1 MiB, the engine receipt to
4 MiB and the full HTTP response to 5 MiB. Read the capability catalog for the
current geometry and structure limits.

These are bounded synchronous runs with retained results. This interface does
not claim to be a persistent GPU job queue or a fleet scheduler. Execution and
result access consume existing service quotas; an API usage count does not
create a customer invoice or paid model allowance.

### JavaScript project workflow

This example creates a clearly labelled software project, retains the exact
authored input and submits it to the engine. Creating a project and source also
requires `project:write`.

```js
import { createProjectsClient } from '../brainsnn-r3f-app/public/world/projects-client.mjs';
import {
  sampleSpatialEngineRequest, spatialEngineCanonical,
} from '../brainsnn-r3f-app/public/world/spatial-engine.mjs';

const client = createProjectsClient({
  baseUrl: process.env.WORLD_PROJECT_API_URL,
  apiKey: process.env.WORLD_PROJECT_API_KEY,
  maxResponseBytes: 5 * 1024 * 1024,
});
try {
  const catalog = await client.engineCapabilities(); // Sends no credential.
  const request = sampleSpatialEngineRequest();
  const created = await client.prepareMutation('createProject', [{
    title: 'Engine SDK — authored example',
    description: 'Software fixture only; no real capture or robot execution.',
  }]).run();
  const retained = await client.prepareMutation('addSource', [created.project.id, {
    expected_version: created.project.version,
    name: 'authored-engine-input.json',
    media_type: 'application/json',
    content_text: spatialEngineCanonical(request.input),
    sha256: request.acquisition.source.sha256,
  }]).run();
  const pending = client.prepareMutation('runEngine', [{
    project_id: retained.project.id,
    expected_version: retained.project.version,
    source_ids: [retained.resource.id],
    request,
  }]);
  const { run } = await pending.run();
  const saved = await client.getEngineRun(run.id);
  console.log(catalog.engine, saved.run.id, saved.run.result.status);
  // Keep pending for an explicit same-body/key retry if the response is lost.
} finally {
  client.clearApiKey();
}
```

Use the HTTPS World API base, such as
`https://www.brainsnn.com/api/world/v1`; loopback HTTP is supported for local
development. Keys belong in server-side configuration. The SDK does not retry
mutations automatically and does not follow redirects carrying a credential.

### Python client

Install the existing local SDK package:

```sh
python -m pip install ./sdk/python
```

The new `Engine` class uses the project API and `bsk_` keys. The existing `Brain`
class continues to use the separate robot simulation API and `bsnn_` keys.

```python
import json
import os
from brainsnn import Engine

# The complete request and its sources have already been retained through the
# World Projects API. Preserve the same acquisition source digest.
with open('engine-request.json', encoding='utf-8') as source:
    request = json.load(source)

with Engine(
    base_url=os.environ['WORLD_PROJECT_API_URL'],
    api_key=os.environ['WORLD_PROJECT_API_KEY'],
) as engine:
    catalog = engine.capabilities()
    prepared = engine.prepare_run(
        os.environ['WORLD_PROJECT_ID'],
        expected_version=int(os.environ['WORLD_PROJECT_VERSION']),
        source_ids=[os.environ['WORLD_SOURCE_ID']],
        request=request,
    )
    result = prepared.run()
    saved = engine.get_run(result['run']['id'])
    print(saved['run']['result']['status'])
```

`Engine.run(...)` submits once. `prepare_run(...)` freezes the serialized body
and key so `prepared.run()` can be retried explicitly without changes to the
original Python dictionary affecting it. `EngineError` retains the HTTP status,
error code, request ID and idempotency key. It redacts the configured key from
server diagnostics. The client enforces response bounds and refuses redirects;
leaving its context clears the stored credential.

## Existing acquisition physics tools

The catalog identifies two existing native capabilities as optional local
installations. Discovering them does not cause the JavaScript operation to run
Python or download a model.

### Source-bound bidirectional depth consistency

```sh
python -m robotics.world_worker.depth_reprojection depth-sequence.json poses.json --out new-report.json
```

This existing NumPy worker accepts optical-axis depth in metres and a sidecar
binding the exact source, depth-file bytes, frame times, calibrated intrinsics
and camera-to-world poses. It projects adjacent frames into each other with a
closest-surface z-buffer and reports both residual directions, coverage,
collisions and nearer-surface disagreements. The output always retains
`accuracyVerified: false`.

A direction needs at least 32 compared pixels covering at least 5% of the target
raster. Exit status 0 means every direction has enough support, 3 means partial
or insufficient support, and 2 means invalid input or an I/O failure. High
agreement under supplied poses does not prove physical scale. The worker
evaluates supplied calibration; it does not estimate missing poses.

See [depth reprojection](world-depth-reprojection.md) for the complete
`brainsnn.depth-sequence.v1`, `brainsnn.rgbd-reference.v1` and
`brainsnn.depth-poses.v1` contracts.

### Registered RGB-D reconstruction

The existing `scripts/world-mesh-fusion/fuse_rgbd.py` fuses registered depth with
source-bound camera views. The broader
`python -m robotics.world_worker.mesh_pipeline` command adds observed photo
texturing, portable visual exports and quality receipts. These tools require
their native dependencies and exact local capture manifests.

The [RGB-D relative-constraint extractor](world-rgbd-constraints.md) also runs
actual feature matching, sensor-depth alignment and deterministic RANSAC, with
separate fit and holdout pairs. It is a source of measured relative constraints
for an adequately calibrated capture. Neither native path is silently enabled
as a hosted engine operation in this release.

## Relationship to RAM 3 and Grace

The user's reference is Blur Labs' [Reconstruct Anything Model 3](https://blurlabs.ai/ram3/),
a physics-conditioned research preview for images, volumes and videos. Its
[Labs Beta](https://app.blurlabs.ai/) combines acquisition descriptions,
calibration and reconstruction in a conversational workflow. BrainSNN applies
the product pattern through its own explicit acquisition contract and executable
spatial stages.

No RAM 3 model, weights or vendor API are implemented here. The
[official open-model repository](https://github.com/BlurLabsAI/blurlabs) lists
RAM 2 under GPL-3.0-only and RAM 1 under BSD-3-Clause. GPL commercial use requires
meeting its terms; Blur also offers alternative commercial licensing. Labs
Beta's [research agreement](https://app.blurlabs.ai/legal/terms) does not grant
resale or a production integration, so a vendor deployment needs separately
established access and terms. This release makes no RAM 3 benchmark claim.

[Grace's delegated project review](world-grace-autonomy.md) remains the existing
paid review service. The spatial operation runs its bounded numerical stages
without a paid model call. Grace review receipts and engine execution receipts
retain their distinct authorities. The engine does not fabricate evidence,
promote an unreviewed reconstruction, record a human approval or dispatch a
physical robot.

## Qualification and release evidence

Core tests exercise shared-algorithm outputs, acquisition and transform checks,
source hashes, deterministic receipts, actual artifact byte hashes and blocked
planning. HTTP tests cover tenant/project ownership, permissions, retained source
binding, stale versions, idempotency, durable result reads and usage accounting.
The Python client tests use real loopback HTTP connections to exercise public
discovery, exact body/key retry, redirects, bounds and identity mismatches.

Passing those tests qualifies the implemented software contract. Accuracy on a
new phone, sensor, building, material or robot still requires the corresponding
recorded acquisition and independent physical evaluation.
