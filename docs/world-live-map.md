# BrainSNN Live spatial mapping — research preview

Open `/world/?open=live-spatial-map` or `/world/live-map.html`. This workbench runs on the device and makes no network requests for source data.

## Six workflows

1. **Incremental mapping**: start the authored scanner walk; play or step. Each accepted frame contributes original samples to a bounded voxel map. The CPU point-to-map ICP estimates a full relative 3D rigid pose using nearest-neighbour correspondence and a Horn/Jacobi rotation fit. Reject insufficient overlap, excessive residual, large translation or degenerate geometry. The initial scanner frame anchors the map. Revisit markers indicate return to a prior estimated location; they are not global pose-graph optimization.
2. **Phone-video reconstruction**: sample 12 decoded video frames locally for luminance, high-frequency detail and inter-frame change. These are capture heuristics, not geometry. Then open the existing World Builder capture pipeline, which supports COLMAP sparse/dense, revisit checks and private dense model adapters. Do not call the browser preflight live monocular SLAM. LingBot-Map is opt-in and the checkpoint hash remains unqualified.
3. **Registered LiDAR**: import ASCII XYZ/RGB PLY with operator-declared units and up axis; retain every nth original point if necessary for the 30k preview. Use the existing survey/scene compiler for larger files, binary PLY, LAS/LAZ and E57. Import is not registration.
4. **Raw LiDAR + gyro**: load or append locally calibrated scan packets, with optional per-return offsets. The gyro is the mean angular velocity over the preceding inter-frame interval and assumed constant over the return interval. Apply the rotational deskew and gyro pose prior, then correct by ICP. No translation deskew, accelerometer, bias calibration, native scanner SDK, clock synchronization or factor graph is implemented here.
5. **Gaussian splat initialization**: export an ASCII PLY with standard 3DGS DC color, log scale, logit opacity and quaternion. This is untrained, isotropic initialization. Existing asset viewer/training pipelines handle optimized models; no optimization or photorealism claim is made.
6. **Textured mesh**: triangulate calibrated RGB-D optical-axis depths; discard triangles spanning over 12 cm depth difference; write an actual GLB with UVs and original RGB pixels as an embedded PNG. Single-frame preview only; use the existing `robotics.world_worker.mesh_pipeline` for source-bound multi-view TSDF and photographic texture baking.

## Input contracts

Scan sequence (local JSON or NDJSON, max 12 MiB, 600 frames):
```json
{"schema":"brainsnn.live-scans.v1","mode":"lidar-gyro","frames":[{"t":0,"gyroRadS":[0,0.12,0],"points":[[1,0,-2,120,130,140,-0.02]]}]}
```
Example abbreviated to one row; each actual packet needs 30–4000 returns. Rows can be XYZ, XYZRGB, or XYZRGB plus offset seconds in [-0.2,0]. XYZ is sensor-local metres; timestamps monotonic, gaps <=2 seconds. Gyro vector radians/second in the same axes, calibrated externally. Use mode lidar, lidar-gyro, or rgbd. NDJSON has the schema/mode header on line one and a frame per subsequent line. Use the downloaded authored sequence for a complete input. Local packet append is manual; no hardware transport or server is enabled.

RGB-D single frame: width, height (2–160), fx, fy, cx, cy, depthMeters (row-major, zero/null invalid), rgb (three bytes per pixel). Camera axes x right, y up, z backward; depth is positive optical Z. At least 30 valid pixels. The fixture is authored, not sensor evidence.

## Qualification

Run `node --test tests/world/live-map.test.mjs`. The code-mode precommit smoke ran eight checks: 25/25 authored scan registrations; max relative position error 0.00187 m, mean 0.000391 m; nonlocal scan rejected; 906 retained map points; RGB-D output 2,852 triangles and 53,652 GLB bytes; registered PLY roundtrip, Gaussian fields and image heuristic checked. These are controlled synthetic results, not physical accuracy, latency, or production performance. The expanded Node tests and actual browser flow must run in CI. Do not publish claims of full SLAM, true LIO or trained splat parity.

For physical qualification use synchronized LiDAR/IMU logs from a calibrated device with independently measured trajectory and scale; compare ATE/RPE, drift and tracking loss, separately test cold-start, dynamic objects, clock offsets and scan distortions. Run a real monocular phone walkthrough against held-out views and independent tape/laser readings, test GPU model and 3DGS checkpoint with reviewed licenses, then compare capture-to-mesh coverage, rendering quality, latency and memory on the target hardware. Use the existing collision and robot-validation gates. No GPL code incorporated from LichtFeld Studio.
