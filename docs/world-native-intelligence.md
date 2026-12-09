# Native Physical Intelligence · operator runtime

This is the next layer over the qualified #389 baseline. Open
/world/?open=native-intelligence in the review branch. The browser prepares
commands and checks selected exact request/result bytes. All native execution
is an explicit operator-local CLI command. Nothing sends browser files to a
server, controls a physical robot, or executes an LLM's arbitrary code.

## Catalog and evidence

    python -m robotics.physical_intelligence catalog
    python -m robotics.physical_intelligence verify /operator/job
    python -m robotics.physical_intelligence verify /operator/job --expected-receipt-sha256 DIGEST

Each completed job publishes a new directory containing exact request.json,
result.json, typed outputs and receipt.json with an inventory of output
SHA-256 hashes. A receipt hash is integrity evidence, not a signature or
attestation. Keep the independently trusted receipt hash. Failed jobs are
not published as complete. If a CityGML ingest fails, the explicitly
dedicated database can contain partial writes; inspect it and start a fresh
operator-owned database rather than auto-deleting anything.

## Gaussian training and novel camera views

Existing scripts/world-open4dgs/run_prepared_capture.py already invokes the
pinned upstream CUDA preparation/training/export pipeline. Reuse it with
authorized prepared multiview images, masks, actual calibration and the
separately licensed weights; see scripts/world-open4dgs/README.md.
The new native gsplat 1.5.3 adapter reads the exact numbered binary float32
Gaussian PLY frame and export_meta.json. It activates log scales and
opacity logits, uses wxyz quaternions and full SH through degree 3; there
is no silent DC-only or CPU fallback. Render explicit RDF pinhole cameras
in the original export coordinate frame:

    python -m robotics.physical_intelligence gaussian request.json --frames /operator/export/ply --out /operator/render

Request schema brainsnn.native-gaussian-views.v1 fields:
metadataSha256, coordinateFrame="export-native",
cameraAxes="camera-x-right-y-down-z-forward", scaleBasis,
registrationSha256, views=[{frameNumber, frameSha256, timeS, camera}].
Camera fields: width,height,fx,fy,cx,cy,worldFromCamera (rigid row-major 4x4).
timeS must equal frameNumber/fps. Optional referenceRgb (relative path under
the frame folder) and referenceRgbSha256 allow actual PSNR comparison with
an operator-designated same-size reference image; independence is not
inferred. Output RGB PNG, alpha PNG, expected optical Z NPY, renderer
timings, native runtime versions and coverage. Expected depth from
Gaussians is not measured depth. No cross-frame correspondence, arbitrary
view support or physical accuracy is inferred.

Qualify the actual CUDA renderer using the authored test:

    PYTHONPATH=.:tests/native_physical python tests/native_physical/qualify_runtime.py cuda --out /operator/cuda-qualification

Use the existing pinned gsplat/CUDA environment and authorized GB10 or other
NVIDIA host. The CLI checks CUDA and fails when missing. Actual GPU training,
trained dynamic scene quality, temporal consistency, independent novel-view
validation and GB10 timing are separate release gates. No remote GPU is
automatically provisioned.

## SmolVLM2 (Apache-2.0; model-card restrictions apply)

Pinned public model HuggingFaceTB/SmolVLM2-500M-Video-Instruct at revision
7b375e1b73b11138ff12fe22c8f2822d8fe03467. Install an isolated Python 3.12
environment with the CI CPU versions (torch 2.8.0, torchvision 0.23.0,
transformers 4.57.3, huggingface-hub 0.36.0, numpy 2.2.6, Pillow 12.0.0,
num2words 0.5.14). Choose corresponding operator CUDA wheels on the GB10.

    python -m robotics.physical_intelligence prepare-vlm --out /operator/smolvlm --accept-model-terms
    python -m robotics.physical_intelligence semantic request.json --image /operator/frame.png --model /operator/smolvlm --device cpu --out /operator/annotation

Preparation is the only explicit model download, restricted to the pinned
public safetensors/tokenizer/processor files. Inference verifies local files
and uses local_files_only, trust_remote_code=False, use_safetensors=True,
a fixed bounded non-personal description prompt, explicit CPU/CUDA, no fallback.
The snapshot receipt records file digests; the operator must retain a trusted
copy. Request schema brainsnn.local-semantic-request.v1: graphSha256,
frameSha256, purpose="offline-non-safety-critical-annotation",
authorizedNonPersonalImage=true, capturedAtMs. Result includes actual generated
token count and latency and semantic-advice.json compatible with the browser
review contract when the operator separately supplies a matching fresh frame
context. Advice always uses a null sourceId rather than inventing object
identity; it remains an unverified model hypothesis. No person identification,
surveillance, high-stakes decision or robot control. Model execution is not
accuracy or sensor-acquisition validation. No actual GB10 access is implied.

    PYTHONPATH=.:tests/native_physical python tests/native_physical/qualify_runtime.py semantic --model /operator/smolvlm --device cuda --out /operator/vlm-gpu

## Native city graph and local Cesium

Pinned MIT pykci 8e913a2ee556c2fd1ebe4bc44020827f3337df62:
https://github.com/hcu-cml/pykci. Check out exactly that clean source tree in
an isolated Python environment. Install the CI's explicit dependencies and
run a dedicated empty local Neo4j 2025.10.1 database, no external APIs. This
adapter supports a bounded 64 MiB single UTF-8 CityGML 2.0 or 3.0 source,
not a citywide ingestion benchmark. DTDs, entities, external XLinks and
duplicate IDs are rejected; target CRS is explicit or source-declared.
No arbitrary Cypher, OSM enrichment, paid embeddings or GDS plugin is enabled.
Set BRAIN_CITY_NEO4J_URI=bolt://127.0.0.1:7687 and operator-owned
BRAIN_CITY_NEO4J_USER / BRAIN_CITY_NEO4J_PASSWORD in the local environment.
Do not point at a live/shared database. Native importer explicitly refuses
nonempty databases.

    python -m robotics.physical_intelligence city-import request.json --source /operator/city.gml --checkout /operator/pykci --out /operator/city-job

Request schema brainsnn.pykci-import.v1: sourceSha256, sourceType
(authoritative/crowdsourced/sensed), license, dedicatedEmptyDatabase=true,
targetCrs (null or EPSG:code). Actual ingest, source census, strict native
CityGML export plus loss report, and OGC 3D Tiles 1.1 GLB export are performed.
Exported tiles' local paths, header and SHA-256 are checked. Round-trip
lossless status and vertical datum validation are not automatically asserted.

Read-only fixed query:
brainsnn.city-query.v1 fields datasetId, type, operation=list/count,
minimumHeightM=null or threshold, limit (1–500). Optional near={crs,x,y,radiusM}
requires exact projected metre CRS and uses bbox centres. Unknown heights or
spatial coverage are distinct from exclusions. Use dedicated read-only database
credentials for subsequent queries; the driver uses read access mode, fixed
templates and timeouts, not arbitrary generated Cypher.

    python -m robotics.physical_intelligence city-query query.json --out /operator/query-job

Install CesiumJS locally (npm install --ignore-scripts cesium@1.133.0)
and view actual checked output without external basemaps, terrain or API keys:

    python -m robotics.physical_intelligence serve-city --tiles /operator/city-job/tileset --cesium /operator/node_modules/cesium/Build/Cesium

Visit the printed loopback URL. City source rights, OSM data licensing,
spatial index, large tile streaming, datum alignment and real-data benchmark
remain operator qualification requirements.

## Environmental inference

Independent NumPy ridge residual model; no Ai2 Vernier or restricted weights.
Train on authorized paired station observations and coarse forecasts with
local terrain/land-cover features (elevationM, urbanFraction,
vegetationFraction, waterFraction). Separate station IDs and all valid times
in training, calibration, and held-out test. Each row includes site, validAt
(canonical UTC), features array, coarse and observed arrays ordered
[temperatureC, dewPointC, windEastMps, windNorthMps].
Schema brainsnn.weather-residual-training.v1: provider, license
{name,attribution,useScope}, ridge, training, calibration, test.
Native solve fits residuals, reports baseline and corrected MAE/RMSE and
empirical held-out p10/p90 coverage. No auto-promotion. Authored fixture
results are not real forecasts.

    python -m robotics.physical_intelligence weather-train request.json --out /operator/train
    python -m robotics.physical_intelligence weather-predict request.json --model /operator/train/weather-model.json --out /operator/grid

Prediction schema brainsnn.weather-residual-prediction.v1:
modelSha256 (canonical model artifact bytes), issuedAt, validAt,
registrationSha256, grid {x0,z0,spacingM,columns,rows}, cells array of
{features,coarse} or null. The output environment-grid.json opens in the
4D replay workbench. Calibration residual ensemble members are empirical,
not guaranteed forecast confidence intervals. Invalid or missing cells
remain unknown. No operational weather or indoor-airflow validation; use
authorized actual station and model datasets for the held-out study.

## Offline closed-loop sensor studies

Use the existing static GLB mesh decoder and perspective-correct native
CPU rasterizer to render a new depth image after each simulated action.
Request schema brainsnn.closed-loop-study.v1: meshSha256, worldSha256
(SHA-256 of Python sorted compact JSON with final newline), world (review
flags, rectangular map), registrationBasis="operator-declared-common-local-metric-frame",
registrationSha256, start/goal [x,z], cameraHeightM, radiusM, steps, stepM.
Optional dynamicTracks=[{id,samples:[{timeS,centre:[x,y,z],size:[x,y,z]}]}],
stepSeconds, maxActorGapS together. Render prescribed actor boxes, stop
on missing actor intervals, unknown aperture, near surface or conservative
swept map/actor envelope. This goal-directed simulation is not a trained
policy, navigation recommendation, complete collision checker or safety
certification. Tracks are prescribed, not responsive simulated humans.

    python -m robotics.physical_intelligence closed-loop request.json --mesh /operator/reviewed.glb --out /operator/loop

The result retains every actual virtual camera pose, rendered depth digest
and decision. A second command binds an independently registered exact
Open4DGS frame to the simulated camera from each selected step:

    python -m robotics.physical_intelligence loop-gaussian request.json --frames /operator/export/ply --loop-report /operator/loop/result.json --out /operator/loop-neural

Request schema brainsnn.loop-gaussian-request.v1: loopReportSha256,
registrationSha256, metadataSha256, scaleBasis, frames=[{step,frameNumber,
frameSha256,timeS}]. This renders neural views at actual simulated poses;
the independent geometry policy, not Gaussian depth, drives the loop.
Full neural-sensor-in-the-loop learning, scene registration and native
Isaac/CARLA qualification remain outstanding.

## Grace authenticated review integration

Create a registry of exact operator-authorized native job receipts:
schema brainsnn.grace-registry.v1, receipts=[{id,path,sha256}] where path is
relative to a private operator jobs root, cityDatasetId (or null).
Set a random BRAIN_GRACE_LOCAL_TOKEN of at least 32 characters in the
authorized backend process, not browser storage or source code.

    python -m robotics.physical_intelligence serve-grace --root /operator/jobs --registry /operator/registry.json

An authenticated same-host backend can use GET /v1/catalog,
GET /v1/receipt/ID, POST /v1/city-query (one pinned dataset), and
POST /v1/proposal. Use Authorization: Bearer TOKEN, JSON Content-Type.
Proposal schema brainsnn.grace-proposal.v1: operation (catalog ID), evidenceIds
(registered receipt IDs), request (matching typed operation schema).
The API returns a source-bound proposal with pending-operator-review; no
endpoint invokes native execution. The operator reviews exact proposal
bytes, then separately:

    python -m robotics.physical_intelligence review-proposal proposal.json --expected-proposal-sha256 DIGEST --root /operator/jobs --registry /operator/registry.json --out /operator/review

The resulting approved-request.json is a handoff for an explicit local CLI
invocation. No automatic execution, live robot control or permission
escalation. No production Grace service connection, external tenant auth,
TLS deployment or cloud credentials are configured here. Keep the gateway
loopback-only, and put a separately reviewed authenticated service boundary
in front of any future production integration.

## Qualification and limitations

World native intelligence qualification runs actual NumPy training,
registered mesh rasterization/closed-loop steps, SHA-256 artifact checks,
authenticated local HTTP flow, the actual public pinned SmolVLM CPU model
on an authored non-personal fixture, pykci/Neo4j and Cesium on a dedicated
authored city fixture, and Chromium/WebKit review UI. CPU contract tests do
not qualify CUDA; explicit GPU tests above require operator access.
Top-level dependencies are pinned; transitive dependency lock and commercial
license review still required for distribution. Actual field weather,
city-scale load, 4D reconstruction and photorealistic/physical accuracy
remain separate tests.

XIO AI Solutions is a member of NVIDIA Inception (company-confirmed).
Membership is not NVIDIA certification, endorsement or third-party asset
redistribution permission.
