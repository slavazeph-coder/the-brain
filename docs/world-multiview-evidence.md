# Local multi-camera evidence
New workbench: /world/?open=multiview-lab. Independent implementation inspired by [Sentry4D](https://github.com/Sanjith0/Sentry4D-CV); the public repository did not declare a license at review time. No source code, recording, model weights, or private assets were imported.

## Implemented
- Two to eight explicitly calibrated undistorted pinhole cameras, right-handed Y-up metres, proper rotation matrix; rig and frame/source hashes.
- Explicit operator correspondences only: equipment, calibration targets, or consented landmark study (up to 133 landmarks and explicit skeleton edges). Robust pair hypotheses, weighted multi-ray fitting, optional explicit floor intersection, reprojection rejection, independent held-out camera residuals, speed gates and unknown gaps.
- Local clips hashed before playback and checked against calibrated dimensions; muted, explicit offset convention videoTime = masterTime + offset. No live camera feeds, identity recognition, automatic tracking, remote upload, or authorization bypass. Revoking local authorization clears attached clips and retained report.
- GCC-PHAT FFT on 3–5 supplied mono PCM calibration windows, declared start times and acoustic path corrections. Report consistency, not independently demonstrated timing accuracy; no automatic offset application.
- Exact binary-mask IoU and depth-/view-angle-gated point colors using supplied samples. No model execution or full texture atlas.
- Source-bound JSON report and replay verification, deterministic authored fixture, actual browser and Node tests.

## Inputs
`brainsnn.multiview-evidence.v1` with scope, authorization (localOnly, authorizedRecording, consentedParticipants, identityTracking false), roomSha256, right-handed-y-up-local-m frame, cameras, timeToleranceS, reprojectionGatePx, maxSpeedMps, frames and optional skeleton. Camera records include id, sourceSha256, width/height, fx/fy/cx/cy, centreM, cameraToWorldRotation, offsetS, lens undistorted-pinhole. Each point contains a scoped id and observations with cameraId, videoTimeS, pixel, sigmaPx, frameSha256 and fit/holdout role. See the authored fixture generator for complete examples. Report digests do not authenticate source acquisition or actual calibration.
`brainsnn.audio-calibration.v1`: authorizedCalibration true, localOnly true, referenceCameraId, sensorCameraId, sampleRate, soundSpeedMps, maxLagS, events each with reference/sensorStartS, reference/sensorDistanceM, reference and sensor PCM arrays. Use separately recorded calibration sounds only.
`brainsnn.multiview-check.v1`: kind silhouette-iou with reference and candidate (width, height, frameSha256, mask), or surface-color with pointM, normal and views (camera, frameSha256, pixel, rgb, depthM).

## Not implemented/qualified
Actual LiDAR room reconstruction and rig calibration from new video, SAM 2.1 extraction, RTMW inference, 52-joint or 133-point model execution, GLSL fused moving texture, photorealistic novel view synthesis, real footage playback fidelity, Nemotron/Grace report drafting, physical or closed-loop validation, and deployed camera networks. Existing BrainSNN reconstruction, pose and replay tools remain separate. The four-camera mathematical fixture is not comparable to Sentry4D's measured footage metrics. Require authorized recorded tests, model license review, independent timestamps/ground truth, consent and privacy review before field testing.
