# Local multi-camera evidence
New workbench: /world/?open=multiview-lab. Independent implementation inspired by [Sentry4D](https://github.com/Sanjith0/Sentry4D-CV); the public repository did not declare a license at review time. No source code, recording, model weights, or private assets were imported.

## Implemented
- Two to eight explicitly calibrated undistorted pinhole cameras, right-handed Y-up metres, proper rotation matrix; rig and frame/source hashes.
- Explicit supplied correspondences: equipment, calibration targets, or consented landmark study (up to 133 landmarks and explicit skeleton edges). The native RTMW assembler can supply these records. Robust pair hypotheses, weighted multi-ray fitting, optional explicit floor intersection, reprojection rejection, independent held-out camera residuals, speed gates and unknown gaps.
- Local clips hashed before playback and checked against calibrated dimensions; muted, explicit offset convention videoTime = masterTime + offset. No live camera feeds, identity recognition, automatic tracking, remote upload, or authorization bypass. Revoking local authorization clears attached clips and retained report.
- GCC-PHAT FFT on 3–5 supplied mono PCM calibration windows, declared start times and acoustic path corrections. Report consistency, not independently demonstrated timing accuracy; no automatic offset application.
- Browser binary-mask IoU and depth-/view-angle-gated point colors using supplied samples. Native model execution and full UV atlas export use the separate local runner below.
- Source-bound JSON report and replay verification, deterministic authored fixture, actual browser and Node tests.

## Inputs
`brainsnn.multiview-evidence.v1` with scope, authorization (localOnly, authorizedRecording, consentedParticipants, identityTracking false), roomSha256, right-handed-y-up-local-m frame, cameras, timeToleranceS, reprojectionGatePx, maxSpeedMps, frames and optional skeleton. Camera records include id, sourceSha256, width/height, fx/fy/cx/cy, centreM, cameraToWorldRotation, offsetS, lens undistorted-pinhole. Each point contains a scoped id and observations with cameraId, videoTimeS, pixel, sigmaPx, frameSha256 and fit/holdout role. See the authored fixture generator for complete examples. Report digests do not authenticate source acquisition or actual calibration.
`brainsnn.audio-calibration.v1`: authorizedCalibration true, localOnly true, referenceCameraId, sensorCameraId, sampleRate, soundSpeedMps, maxLagS, events each with reference/sensorStartS, reference/sensorDistanceM, reference and sensor PCM arrays. Use separately recorded calibration sounds only.
`brainsnn.multiview-check.v1`: kind silhouette-iou with reference and candidate (width, height, frameSha256, mask), or surface-color with pointM, normal and views (camera, frameSha256, pixel, rgb, depthM).

## Native processing and qualification
The [native runner](world-native-multiview.md) adds actual SAM 2.1 automatic proposals/video propagation, strict RTMW 133-point inference, LiDAR-anchored fiducial calibration, observed moving UV texture/GLB sequences, Nemotron aggregate advisories, the Grace Omni owner-local session bridge, and a source-reproducing held-out evaluator. It runs outside the browser; weights, recordings and credentials stay in the operator environment. See the [validation record](world-native-multiview-validation.md) for executed tests and model runs.

Physical multi-camera accuracy, markerless calibration, full LiDAR reconstruction from raw scans, learned moving geometry, photorealistic novel-view quality, live Nemotron/Grace model integration, GPU throughput and deployed camera networks need their own retained execution evidence. The four-camera mathematical fixture and authored model smoke inputs are not comparable to measured real-footage benchmarks.

## Camera alignment recovery

In [Multi-camera evidence](https://www.brainsnn.com/world/multiview-lab.html#recovery), choose **Run camera shift example**. The map opens on the first correction. Scrub the samples or jump to a change. In the authored four-camera sequence, the third camera shifts 26 cm and turns approximately 3.28° at sample 5. It has too few landmarks at sample 8, disappears at 9, re-enters at 10, then returns to its original pose at 14. The other two fit cameras remain fixed. A fourth camera is reserved throughout for independent reprojection measurements. Choose **Try an unknown camera pose** to repeat the study with the third camera’s initial position and rotation withheld.

The new path was inspired by [René Vergara Fuentes' demonstration](https://www.linkedin.com/posts/rene-vergara_webai-boom-withoutvisual3d-ugcPost-7538289830515040257-D4td/). It operates on supplied synchronized correspondences. No vendor code or recording is required. A native third-party recording needs conversion to the documented BrainSNN observation contract. No proprietary recording format, clinical accuracy or camera-network connection is assumed.

### Review an existing study

1. Confirm authorization. Choose an evidence JSON file in **Recover camera alignment**, or choose **Check camera drift** after an existing fixed-rig reconstruction. Input may come from the native assembler. No raw video decoding or new model inference happens during recovery.
2. Choose two or more known, stationary `fit` cameras. Keep at least one additional `fit` camera to monitor. Each camera needs a distinct source hash and one consistent role. An independent witness uses the `holdout` role for every observation. With two fixed cameras and a witness only, use the original fixed-rig tool or include a fourth monitored camera. A three-camera study with three fit views can run but has no independent camera check.
3. The monitored view may have a reviewed initial pose. To solve one from scratch, set both `centreM` and `cameraToWorldRotation` to JSON `null` on that camera in the recovery input. Only the recovery reader accepts this extension. The first pose stays absent until multiple views supply a well-conditioned noncoplanar set of controls. A fixed reference or holdout always needs its own known pose. All lenses, undistorted image coordinates, metric reference poses and clock offsets must be supplied. The system does not guess them.
4. Review the per-frame status, estimated movement, reserved errors and holdout count. A missing or excluded view cannot contribute points to that frame. It can rejoin once its independent reference controls agree. Previously solved positions remain visible as hollow markers where appropriate. Never treat a last-known position as a fresh measurement. No corrected calibration is written back into the source.
5. **Download source and recovery report** recomputes the study before export. The bundle contains the input and landmark observations, so handle it with the same restrictions as the recording. Clear authorization to stop input and remove loaded results.

### Algorithm and limits

- Fixed peers reconstruct corresponding 3D points using the same angular baseline, weighted ray fitting, reprojection and speed gates as static replay. Floor assumptions cannot contribute controls. No monitored view can influence the targets used to fit itself or another camera. Check clock alignment, lens calibration and reference stability independently. A coherent shift of all the references can corrupt the coordinate frame.
- Supply increasing video timestamps for each camera, even across dropouts. Omit the observations for a missing frame. A stale timestamp or identical frame hash shared between cameras stops the recovery review. A hash alone cannot authenticate a source.
- The first time a control appears for a given camera, the sorted unseen IDs are assigned to a permanent two-to-one fit/check partition. Each frame needs at least six fit and three check landmarks with adequate spatial spread in the monitored view. Missing landmarks never move from check to fit. All cameras contributing to the fit must have supplied pixel uncertainty no greater than the reprojection gate. If a landmark is supplied by one camera twice, timestamps disagree or a camera switches roles, intake fails.
- An unknown pose uses a normalized direct linear transformation with positive depth at the control centroid, orthogonalization, then iterative rigid-pose refinement. Known poses start from their last accepted state. A six-parameter reprojection solve uses inverse-variance and Huber weights followed by inlier-only iterations. Rank-deficient solutions are refused. Each of the two partitions must retain at least 80% inliers and meet the minimum count. A correction must also improve the median errors of both sets by more than 20%, keep the reserved median at or below 75% of the gate and remain within 1 m and 20° of the initial pose. A larger move requires a new reviewed study. These are engineering thresholds.
- The check partition decides whether to use the correction. Its statistics cannot stand in for independent accuracy. Only holdout cameras measure reprojection independently of calibration and fusion. Neither statistic verifies a real spatial distance. Missing or rejected points stay unknown.
- The returned `brainsnn.multiview-recovery.v1` report retains the original camera records at the top level. Each frame contains the poses used for review, diagnostics, per-point evidence, and separate reference, witness, stable, recovered, missing and excluded states. The source hash binds the supplied JSON string. Stream reports bind the serialized replay JSON assembled from validated messages, excluding transport whitespace. Digests do not authenticate a device, operator or participant.
- Limits per study are 8 MiB, three to eight cameras, 600 frames, 300 seconds, 133 landmarks per frame and 24,000 total observations. Start a fresh study when a limit is reached. No verification of field accuracy, inference throughput or real camera latency is implied by this fixture.

### Streaming and replay API

Both file and streaming analysis use the same frame update. In the authorized lab, a local producer can supply a `ReadableStream<Uint8Array>` of UTF-8 newline-delimited JSON. First send the evidence header with no `frames` field. Then send one synchronized `{timeS,points}` object per line. The page's `reviewRecoveryFeed(stream, ['cam-a','cam-b'])` export from `multiview-lab.mjs` updates as observations arrive. Closing the stream finalizes the report. Stopping input, loading another source or revoking authorization cancels a pending reader and clears partial results. The same format works in a local .ndjson or .jsonl file.

For the kernel alone, use Node 22+ from the repository root or import the same module in a browser. The example uses generated inputs so it needs no clip, permission prompts or camera access.

```js
import {authoredRecovery, createRecoveryStream, verifyRecovery, recoverMultiview}
  from './brainsnn-r3f-app/public/world/multiview-recovery.mjs';

const {frames, ...header} = await authoredRecovery();
const references = ['cam-a', 'cam-b'];
const session = createRecoveryStream(header, references);
try {
  for (const frame of frames) {
    const result = session.push(frame);
    console.log(result.timeS, result.diagnostics[2].state);
  }
  const {sourceText, report} = await session.finish();
  await verifyRecovery(sourceText, report);
  const replay = await recoverMultiview(sourceText, references);
  console.log(replay.recovery, replay.metrics);
} finally {
  session.close();
}
```

### Verification

Run `node --test tests/world/multiview*.test.mjs` and `python tests/world/multiview_recovery_browser_smoke.py`. The browser check uses Playwright Chromium. The authored fixture has 16 frames of 18 targets, two pose corrections, one excluded view, one camera dropout and 288 of 288 held-out projections inside a 4 px gate. The first reserved median drops from roughly 53.42 px to floating-point noise on the exact synthetic data. A second contract injects 0.5 px bounded noise and a 64 px outlier. Further tests exercise unknown initial pose, unobservable planar geometry, shifted witnesses, lack of witnesses, conflicting landmarks, oversize motion, interruption and replay tampering. These are algorithm and browser checks on virtual cameras.

### Import mapped measurements from a tidy CSV

The operator-local converter imports one 2D keypoint per camera, synchronized group and landmark. It needs a reviewed export, or an independently prepared table with those fields. No specific vendor column spelling, native session format or direct Factorial compatibility has been verified. In particular, a CSV of 3D outputs alone cannot recover the original camera measurements.

Prepare a UTF-8 comma-separated file with an explicit header. The following two rows illustrate the layout only. A pose solve requires more views and points.

```csv
view,sample,clock_ms,joint,pixel_u,pixel_v,score
cam-a,100,4000,target-00,203.5,148.25,0.94
cam-b,100,4020,target-00,361.8,157.60,0.90
```

Create a local mapping JSON. Replace the rig object below with the full multiview evidence header without `frames`. Include the authorization, time tolerance, room hash, calibrated intrinsics, offsets and distinct camera source hashes. Supply the exact CSV SHA-256 from a trusted copy, for example with `shasum -a 256 observations.csv`. Supply realistic click uncertainty in pixels. Scores are a filter, never a substitute for calibrated uncertainty.

```json
{
  "schema": "brainsnn.multiview-csv.v1",
  "rig": {},
  "csvSha256": "REPLACE_WITH_REVIEWED_CSV_SHA256",
  "referenceCameraIds": ["cam-a", "cam-b"],
  "holdoutCameraId": "cam-d",
  "timeUnit": "ms",
  "minConfidence": 0.6,
  "sigmaPx": 1.5,
  "columns": {
    "cameraId": "view", "groupId": "sample", "videoTime": "clock_ms",
    "pointId": "joint", "pixelX": "pixel_u", "pixelY": "pixel_v",
    "confidence": "score"
  }
}
```

- Map exact unique column names. Explicitly list extra columns in an optional top-level `ignoreColumns` array. One record per line, LF or CRLF, with optional double-quoted fields and doubled quote escapes. Use raw undistorted camera pixels and confidence in [0,1]. IDs must follow the evidence identifier rules. There is no name matching, frame interpolation or person association.
- Time units are `s`, `ms` or `us`, applied to all mapped times. `groupId` is an existing cross-camera sample identifier. Within a group the optional `columns.masterTime` must be identical for all rows. Otherwise the median of the supplied fixed reference times minus their offsets defines that group's time. All rows must be inside the declared tolerance, including low-confidence rows. Camera timestamps must increase across groups.
- Omit `holdoutCameraId` only if no independent camera was reserved. At least one monitored camera remains necessary in addition to the fixed references. Use null pose fields only for monitored cameras. The mapping is limited to 128 KiB, the CSV and resulting evidence JSON to 8 MiB each, with up to 24,000 input rows and the normal recovery limits. Inputs stay local.

```sh
node scripts/world-demo/multiview-csv.mjs mapping.json observations.csv new-review-directory
node --test tests/world/multiview-csv.test.mjs
```

The converter runs fusion and independently replays the generated source before writing to a fresh directory. Open `evidence.json` under **Recover camera alignment** using the same references. Keep `report.json` with `receipt.json`, which records retained and dropped counts, source row numbers, and hashes. Treat the directory as incomplete unless the receipt exists. For this recovery-only extension, `measurementSource.basis` is `csv-observation-group`. Each `frameSha256` hashes the CSV and mapping digests with the camera, group, timestamp and row numbers. These are measurement-group hashes only. The converter never opens original video or certifies image content. Four local tests include a complete synthetic CSV conversion, unknown pose initialization, replay, filtering, conflicting clocks and malformed data.
