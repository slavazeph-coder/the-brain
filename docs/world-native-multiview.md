# Native multi-camera 4D processing — operator-local runner

This extends the multi-view evidence workbench (#399) with operator-local native processing. Run only on authorized recorded material. Use one consenting study subject per view for RTMW; no biometric identification or cross-person re-identification. Keep raw material, weights, configs, tokens, and output evidence outside git. Software integration and real-world accuracy have separate verification records; see [validation status](world-native-multiview-validation.md).

## Runtime and model assets

The [tested model environments](world-native-model-environments.md) record successful CPU installation and actual SAM 2.1/RTMW execution. Use separate environments for their incompatible Torch/MMCV requirements; exchange the hashed file receipts between stages.

- Core CPU environment: Python 3.12, Node 22, and `python -m pip install --only-binary=:all: -r scripts/requirements-native-multiview.txt`. The pinned PyAV wheel includes its codec runtime. Run `python -m unittest discover -s tests/world -p 'native_*_test.py' -v`. These authored fixtures exercise actual native video encoding/decoding, OpenCV fiducial detection/PnP, cloud proximity, UV fusion, GLB export, source reproduction and agent transports. Model API stubs test failure handling; separate retained smoke records establish any actual learned-model execution.
- SAM 2.1: obtain the reviewed official [SAM2 implementation and checkpoint](https://github.com/facebookresearch/sam2). Install in a compatible Torch/CUDA environment following upstream; record the exact source revision, license, environment and checkpoint SHA-256. The runner calls the actual automatic image mask generator and video predictor (no fallback). The same checkpoint is required for both. Use variant `s` for the small model, `t`, `b+`, or `l` for other official SAM2.1 checkpoints.
- RTMW: reviewed [MMPose RTMW 133-keypoint config](https://github.com/open-mmlab/mmpose/blob/main/configs/wholebody_2d_keypoint/rtmpose/cocktail14/rtmw-x_8xb320-270e_cocktail14-384x288.py) and corresponding checkpoint; install compatible Torch, MMEngine, MMCV and MMPose following the pinned upstream release. Use the explicit RTMW config, not the default "wholebody" alias (RTMPose). Only trust operator-reviewed local configs and weights: these can execute code/deserialization. Verify model license and dataset/commercial rights separately. The runner refuses checkpoint digest mismatch. It records config and checkpoint digests but does not attest the entire transitive environment; retain pip freeze, package source commits and GPU logs for qualification.
- NVIDIA NIM: configure BRAIN_NATIVE_NEMOTRON_URL (HTTPS endpoint ending /v1/chat/completions), BRAIN_NATIVE_NEMOTRON_MODEL (Nemotron identifier), and BRAIN_NATIVE_NEMOTRON_TOKEN in the operator environment. NVIDIA [NIM chat API](https://docs.nvidia.com/nim/large-language-models/reference/api-reference). Only numeric aggregate metrics are transmitted, and only with explicit opt-in; no raw video, poses, user names, geometry, or commands. No automatic cloud fallback.
- Grace Omni: use the existing XioAISolutions/grace-omni owner-local runtime at 127.0.0.1. Configure its GRACE_LOCAL_MODEL and trusted local OpenAI-compatible backend (Nemotron may be that model). The BrainSNN bridge obtains its existing CSRF token, creates a local_text session, sends only aggregates, discards any proposed tasks and ends the session. No hosted voice, CONNECT task dispatch, production authentication or remote agent changes. Owner-local CSRF is not multi-tenant security.

## Staged workflow

Every operation takes an operator-authored local JSON manifest and a fresh output directory, e.g.:

```sh
python scripts/world_native_multiview.py decode decode.json output/cam-a
python scripts/world_native_multiview.py calibrate calibrate.json output/cal-a
python scripts/world_native_multiview.py sam sam.json output/sam-a
python scripts/world_native_multiview.py pose pose.json output/pose-a
python scripts/world_native_multiview.py assemble assemble.json output/assemble
python scripts/world_native_texture_sequence.py sequence.json output/textures
python scripts/world_native_multiview.py advisory nemotron.json output/nemotron
python scripts/world_native_grace.py grace.json output/grace-advisory.json
python scripts/world_native_multiview_qualify.py qualification.json output/qualification.json
```

Create the parent output directory first. Receipt is written last; no receipt means incomplete execution. Do not reuse output folders. All local paths in job files are relative to the operator's current working directory unless absolute. SHA-256 values are lower-case 64-character hex; compute from exact file bytes. All operations consuming recorded data require authorized_recording:true and no_identity_tracking:true; pose, assemble and real qualification additionally require consented_single_subject:true. These declarations are not independently verified consent. All recorded inputs and output folders remain local. Never pass an untrusted manifest, model config or checkpoint to this trusted operator CLI.

| Operation | Required job fields (plus authorization where applicable) | Result |
|---|---|---|
| decode | cameraId, video, videoSha256; optional stride (1–120), limit (2–300) | Real presentation timestamps via PyAV; frame SHA, exact encoded source SHA, dimensions, first PTS; JPEG frames. |
| calibrate | capture (decode receipt), frameIndex, lidar (registered metric PLY or Nx3 NPY), roomSha256, survey, surveySha256, intrinsics {fx,fy,cx,cy}, lens:"undistorted-pinhole", offsetS; optional gatePx, anchorToleranceM | Automatically detected ArUco fiducials, nearest actual registered cloud returns, robust PnP/refinement, independent held-out tag residuals and cameraModel-compatible right-handed pose. Require known intrinsics and reviewed clock offset; no markerless calibration. |
| sam | capture, checkpoint, checkpointSha256, optional variant, device, chunkFrames, maxObjects, pointsPerSide (4–32), pointsPerBatch (1–64) | Automatic per-chunk proposals, actual SAM2.1 propagation, local PNG masks, bounds, timestamps and content hashes. New arrivals between seed frames may be missed; IDs do not persist across chunks/views. |
| pose | capture, config, configSha256, checkpoint, checkpointSha256, optional device and reviewedBoxes (frame index -> xyxy box) | Actual MMPose init_model + inference_topdown with a verified RTMWHead, strict checkpoint compatibility and 133 2D landmarks per frame. Full-frame default assumes one subject; no identity or automatic multi-person matching. |
| assemble | roomSha256, views (3–8 records {calibration,calibrationSha256,pose,poseSha256}), holdoutCameraId; optional timeToleranceS, minScore | Browser-compatible brainsnn.multiview-evidence.v1 JSON. Uses real timestamps, scores, nearest reviewed offsets; held-out camera excluded from fitting. Downsamples explicitly to the existing observation budget. Unknown points remain unknown. |
| texture | geometry (NPZ with H×W×3 positions/normals in metric local coordinates), geometrySha256, roomSha256, timeS, views (2–8 records below), optional timeToleranceS, depthToleranceM | Linear-light multi-view colour atlas with angle/depth/mask gates, alpha=0 for unseen, view count and source hashes. |
| sequence | roomSha256, frames (2–120 strictly increasing texture jobs); each NPZ also has vertices[N,3], uv[N,2], triangles[M,3] | Time-indexed moving GLB assets with embedded observed RGBA textures and consistent UV topology. Requires supplied time-varying geometry and registered depth; no learned reconstruction/deformation, continuous photorealistic renderer or perceptual quality certification. |
| advisory | report, reportSha256, provider:"nemotron", allowAggregateAgentRequest:true | Authenticated NIM aggregate advisory, review required; no action or measurement mutation. |
| Grace | report, reportSha256, expectedModel, optional gracePort, allowAggregateAgentRequest:true | Actual owner-local Grace protocol, transient session, response draft only. |
| qualification | recordingKind:"real-authorized-multicamera", independentReference:true, recordingId, roomSha256, reference, referenceSha256, views, samCheckpointSha256, poseCheckpointSha256, evidence, evidenceSha256, holdoutCameraId, report, reportSha256, textures, thresholds | Re-decode source frames, rebuild evidence from native receipts, reproduce the exact JS report, then compare independent annotations. Numeric gates and review requirements remain distinct from source authenticity and model attestation. |

Calibration survey: {"frame":"right-handed-y-up-local-m","roomSha256":"...","markers":{"0":{"cornersM":[[x,y,z],[x,y,z],[x,y,z],[x,y,z]],"role":"fit"}}}. Match OpenCV DICT_4X4_50 tag corner ordering; minimum three non-coplanar fit tags and one disjoint holdout tag. All visible surveyed corners must have a LiDAR return inside the declared proximity threshold. LiDAR units and frame registration must be independently established. Holdout residual is computed on the independent tag only; do not tune fit with holdout.

Each texture view: {capture,calibration,calibrationSha256,frameIndex,frameSha256,depth,depthSha256,mask,maskSha256}. Depth is a registered float NPY of positive camera-z metres; mask is a same-frame binary grayscale PNG (0 or 255, typically a reviewed SAM mask). Every pixel contributing to bilinear RGB must pass the depth and mask gates, preventing color leakage across an occlusion edge. Geometry must be independently registered; do not substitute inferred depth without declaring its source. For time-varying GLB geometry, the dense texel maps and mesh UV topology must be generated from the same surface model. Unknown geometry uses NaNs in the dense map, never fabricated color. Each frame is independently fused; no temporal smoothing across unverified geometry. Array headers and expanded sizes are checked before allocation; exported GLBs preserve stable topology, embedded observed RGBA and zero alpha for unknown texels.

Open /world/?open=multiview-lab and import assemble/receipt.json using the existing local evidence import. Or execute the exact JS reconstruction via Node:
```sh
node --input-type=module -e 'import fs from "node:fs"; import {reconstruct} from "./brainsnn-r3f-app/public/world/multiview-evidence.mjs"; const report=await reconstruct(fs.readFileSync(process.argv[1],"utf8"));fs.writeFileSync(process.argv[2],JSON.stringify(report));' output/assemble/receipt.json output/report.json
```
Attach original authorized local clips in the existing browser workbench. The runner does not introduce a public GPU endpoint or automatically transfer raw videos to hosted services.

## Real qualification manifest

Qualification views: {video,capture:{file,sha256},sam:{file,sha256},pose:{file,sha256},calibration:{file,sha256}}. Supply `evidence`/`evidenceSha256` for the exact assembled JSON, `holdoutCameraId`, and `report`/`reportSha256` for its reconstructed report. Optional `timeToleranceS` must match assembly; assembly `minScore` must equal `thresholds.minPoseScore`. The evaluator re-decodes retained JPEGs using the pinned codec runtime, regenerates assembly from the supplied native receipts, and calls the browser module's `verifyReport`; changing a file and updating its SHA does not bypass this chain. Textures: array of {file,sha256} pointing to per-time texture receipts. Reference JSON schema brainsnn.native-heldout-reference.v1, recordingId, and:
- masks: {cameraId,index,frameSha256,objectId,mask,sha256}; independently annotated binary nonempty masks, object ID matched by a reviewer before scoring, not by best IoU.
- joints2d: {cameraId,index,joint,frameSha256,pixel:[x,y],personScalePx}; independent 2D landmarks and reference scale.
- timing: {cameraId,index,frameSha256,independentMasterTimeS}; independent synchronization events.
- joints3d: {timeS,jointId,pointM:[x,y,z]}; surveyed/independent metric ground truth, no reconstruction as its own reference.
- textures: {timeS,geometrySha256,holdoutCameraId,frameSha256,atlas,sha256}; independent RGBA reference atlas projected from a camera not used by the candidate. Transparent reference texels are excluded.
Predeclare thresholds in the manifest before evaluating; proposed initial values (not achieved results):
```json
{"minMaskIoU":0.75,"minPCK":0.85,"maxSyncMs":20,"minWorldCoverage":0.85,"maxWorldP95M":0.08,"minTextureCoverage":0.8,"maxTextureMAE":20,"maxCalibrationPx":3,"minPoseScore":0.4,"pckFraction":0.1}
```
At least three distinct source cameras; each declared camera needs at least five mask, pose and timing reference frames. Require at least 100 2D joints, six 3D reference joints at each of five times, and five held-out texture times. Mask, pose and timing gates apply per camera; 3D coverage and texture coverage apply per evaluated time. Missing results remain in the denominator. Run on multiple separately recorded scenes with frozen thresholds and retain real model weights/config digests, environment, raw-source checks, independent annotation protocol, metrics and failure cases. Avoid customer data, bystanders, and identity inference.

## Release boundary

Code/contract tests, native learned inference, GPU qualification, real multi-camera data qualification, independently calibrated LiDAR ground truth, novel-view quality and actual Grace/Nemotron runtime checks are distinct gates. Do not claim a numeric pass, photorealism, production integration, or physical/robot safety until actual retained qualification supports the claim. Merging this software does not activate a native worker or authenticate an operator's recording declarations. Model loading and agent requests remain explicit operator actions. Existing browser and World Builder gates stay required. No upstream code or weights redistributed.
