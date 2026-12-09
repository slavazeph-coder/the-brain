# Touch field qualification and held-out reference studies

All scripts are offline, read-only with respect to robots, and write new evidence files only. No real hardware is qualified by running a synthetic fixture.

## 1. Bench truth
Export a Touch Lab capture. Obtain independently measured contact positions and force readings from calibrated instruments, and reference acquisition-to-display timestamps only if physically synchronized. Freeze thresholds before evaluation. Hash the normalized capture with `digest(normalizeCapture(capture))` in the Node module.

The truth JSON uses `brainsnn-touch-bench-truth/v1`: captureSha256, origin, robotId, frameId, clockId, referenceId, instrumentId, protocolId, rows [{seq,tMs,contacts:[{xyzM:[x,y,z],forceN}],latency:{clockId,referenceId,acquiredMs,displayedMs}}]. An empty contacts array is an independently observed no-contact frame. Omit latency if no synchronized reference exists. Include unloaded, isolated, simultaneous and boundary contacts and repeat measurements across loads; do not select only good frames. Targets JSON: centroidP95M, forceP95N, latencyP95Ms, minCoverage, minCountAccuracy, minTruthFrames. Establish reasonable targets based on sensor pitch, range and application before collecting truth. The tool rejects absent calibration checks, counts incomplete observations against coverage and does not pass missing latency.

`node scripts/world-touch/qualify.mjs bench capture.json truth.json targets.json report.json`

## 2. Mesh registration
Survey a rigid body-to-mesh transform and check it against independently measured noncollinear holdout points. The registration JSON uses `brainsnn-touch-registration/v1`: origin, robotId, profileId, captureSha256, meshSha256, referenceId, maxResidualM, pose {frameId,childFrameId,position:[x,y,z],orientation:[x,y,z,w]}, checkPoints [{id,bodyM:[x,y,z],meshM:[x,y,z]}]. Both frames are metric right-handed. Mesh SHA-256 and survey identity are declarations until independently checked. Outputs mapped taxel coordinates and residuals; no collision or safety guarantee. Dynamic articulated limbs need distinct calibrated frames and synchronized poses.

`node scripts/world-touch/qualify.mjs registration capture.json registration.json registration-report.json`

## 3. Dataset / learning
Use a fixed loading, speed and sampling protocol, with independently labeled specimens or sessions. Collect at least three independent groups per label across train, validation and test; increase repetitions substantially for real qualification. Do not label by sensor predictions. If studying slip, use independent relative-motion truth and dedicated shear/normal/temporal sensing; if studying texture, use a controlled scan trajectory and a tactile modality with sufficient spatial bandwidth. A force-only baseline does not establish either property.

Dataset manifest `brainsnn-touch-dataset/v1`: origin, protocolId, labelReferenceId, examples [{id,group,split,label,labelReference,capture,captureSha256,start,end}]. Capture paths are simple JSON filenames beside the manifest. Group by physical specimen/session (and robot if cross-robot generalization is the goal). Keep every group and raw capture in a single split. Freeze the manifest before testing. The script trains standardized nearest-centroid force features, chooses abstention threshold on validation only, and reports held-out coverage, overall accuracy and incorrect accepted predictions, counting invalid windows as abstentions. It does not train a general material/slip classifier or automatically promote a model. Real data must be collected and evaluated separately.

`node scripts/world-touch/qualify.mjs dataset manifest.json dataset-report.json`

## 4. Native simulator
The dedicated CI job installs the existing arena's pinned MuJoCo 3.2.3 and compatible NumPy. It executes the existing two-pad contact generator and verifies that unloaded, isolated-sensor and two-pad events flow into the actual browser-shared tactile core and reconstructable receipt. This is not hardware commissioning.
