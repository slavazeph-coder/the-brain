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
