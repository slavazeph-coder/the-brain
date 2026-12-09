# BrainSNN Live spatial mapping — research preview

Open `/world/?open=live-spatial-map` or `/world/live-map.html`. This workbench runs on the device and makes no network requests for source data.

## Six workflows

1. **Incremental mapping**: start the authored scanner walk; play or step. Each accepted frame contributes original samples to a bounded voxel map. The CPU point-to-map ICP estimates a full relative 3D rigid pose using nearest-neighbour correspondence and a Horn/Jacobi rotation fit. Reject insufficient overlap, excessive residual, large translation or degenerate geometry. The initial scanner frame anchors the map. Revisit markers indicate return to a prior estimated location; they are not global pose-graph optimization.
2. **Phone-video reconstruction**: sample 12 decoded video frames locally for luminance, high-frequency detail and inter-frame change. These are capture heuristics, not geometry. Then open the existing World Builder capture pipeline, which supports COLMAP sparse/dense, revisit checks and private dense model adapters. Do not call the browser preflight live monocular SLAM. The new native CPU phone keyframe mapper provides actual incremental sparse monocular mapping as a separate local CLI (see below). LingBot-Map is opt-in and the checkpoint hash remains unqualified.
3. **Registered LiDAR**: import ASCII XYZ/RGB PLY with operator-declared units and up axis; retain every nth original point if necessary for the 30k preview. Use the existing survey/scene compiler for larger files, binary PLY, LAS/LAZ and E57. Import is not registration.
4. **Raw LiDAR + gyro**: load or append locally calibrated scan packets, with optional per-return offsets. The gyro is the mean angular velocity over the preceding inter-frame interval and assumed constant over the return interval. Apply the rotational deskew and gyro pose prior, then correct by ICP. The six-axis IMU mode also integrates calibrated accelerometer specific force with declared gravity and initial velocity, then corrects position and velocity using ICP. No translation deskew, IMU bias estimation, native scanner SDK, clock synchronization or factor graph is implemented here.
5. **Gaussian splat initialization**: export an ASCII PLY with standard 3DGS DC color, log scale, logit opacity and quaternion. This is untrained, isotropic initialization. Existing asset viewer handles optimized models. The new opt-in gsplat CUDA trainer below trains from a selected retained COLMAP reconstruction; no GPU qualification or photorealism claim is made.
6. **Textured mesh**: triangulate calibrated RGB-D optical-axis depths; discard triangles spanning over 12 cm depth difference; write an actual GLB with UVs and original RGB pixels as an embedded PNG. Single-frame preview only; use the existing `robotics.world_worker.mesh_pipeline` for source-bound multi-view TSDF and photographic texture baking.

## Input contracts

Scan sequence (local JSON or NDJSON, max 12 MiB, 600 frames):
```json
{"schema":"brainsnn.live-scans.v1","mode":"lidar-gyro","frames":[{"t":0,"gyroRadS":[0,0.12,0],"points":[[1,0,-2,120,130,140,-0.02]]}]}
```
Example abbreviated to one row; each actual packet needs 30–4000 returns. Rows can be XYZ, XYZRGB, or XYZRGB plus offset seconds in [-0.2,0]. XYZ is sensor-local metres; timestamps monotonic, gaps <=2 seconds. Gyro vector radians/second in the same axes, calibrated externally. Use mode lidar, lidar-gyro, lidar-imu, or rgbd. For lidar-imu, supply gravity (e.g. [0,-9.81,0] in the calibrated first sensor axes) and initialVelocity (e.g. [0,0,0] only if stationary) in the header. Each frame requires accelMps2, calibrated specific force averaged over the inter-frame interval, in sensor axes. Manual append includes gravity and initialVelocity in the first packet. This is a simple prediction/correction estimator, not a bias-estimating inertial filter. NDJSON has the schema/mode header on line one and a frame per subsequent line. Use the downloaded authored sequence for a complete input. Local packet append is manual; no hardware transport or server is enabled.

RGB-D single frame: width, height (2–160), fx, fy, cx, cy, depthMeters (row-major, zero/null invalid), rgb (three bytes per pixel). Camera axes x right, y up, z backward; depth is positive optical Z. At least 30 valid pixels. The fixture is authored, not sensor evidence.

## Qualification

Run `node --test tests/world/live-map.test.mjs`. The revised synthetic fixture progressively reveals geometry. Final code-mode runs registered 25/25 scans in both gyro-only and six-axis IMU modes. Gyro-only: 688 to 987 retained map points, max position error 0.01197 m, mean 0.00260 m. Six-axis: 688 to 986 points, max 0.01185 m, mean 0.00261 m. Two revisit indicators in each. Earlier smoke also checked rejected nonlocal scans, PLY roundtrip, Gaussian fields and frame heuristics. RGB-D fixture produced 2,852 triangles and 53,652 GLB bytes. These are controlled synthetic results, not physical accuracy, latency, or production performance. The expanded Node tests and actual browser flow must run in CI. Do not publish claims of full SLAM, true LIO or trained splat parity.

For physical qualification use synchronized LiDAR/IMU logs from a calibrated device with independently measured trajectory and scale; compare ATE/RPE, drift and tracking loss, separately test cold-start, dynamic objects, clock offsets and scan distortions. Run a real monocular phone walkthrough against held-out views and independent tape/laser readings, test GPU model and 3DGS checkpoint with reviewed licenses, then compare capture-to-mesh coverage, rendering quality, latency and memory on the target hardware. Use the existing collision and robot-validation gates. No GPL code incorporated from LichtFeld Studio.

## Native phone keyframe mapper (CPU)

```sh
python -m robotics.world_worker.phone_vo /path/to/undistorted-phone.mp4 /tmp/phone-relative --fx 540 --fy 540 --cx 320 --cy 240 --stride 3 --max-frames 120
```

Supply the actual pinhole intrinsics for the decoded raster; the shown values are for the authored 640 x 480 example only. The native process uses ORB mutual ratio matches, essential-matrix RANSAC initialization, PnP RANSAC, landmark triangulation and reprojection/parallax admission. It prints incremental JSON records and saves sparse XYZ/RGB PLY plus the trajectory receipt. Initial baseline defines arbitrary units. Do not open this relative PLY in a metric survey tool unless independently registered and scaled. Review visually in the existing asset viewer. This is incremental visual odometry/mapping without bundle adjustment or global loop closure; use existing COLMAP/dense adapters for final reconstruction. A local OpenCV 4.13.0 test using a decoded 10-frame authored MP4 registered 9/10 frames after the initial anchor and output 1,587 points. Real phone footage is not qualified.

## Private GPU 3D Gaussian training

Install reviewed gsplat v1.5.3 and its trainer dependencies in an isolated CUDA environment; pre-cache any evaluation weights and keep the environment offline if required. Use the exact upstream checkout at `937e29912570c372bed6747a5c9bf85fed877bae` (Apache-2.0 code, dependencies require review). The wrapper does not install packages or download captures. Run:

```sh
python -m robotics.world_worker.gsplat_train --workspace /path/to/job/colmap-work --gsplat-checkout /path/to/gsplat --out /tmp/splat-training --steps 7000 --factor 4
```

The command stages only the selected model and its registered images, hashes staged inputs, runs the upstream training process with no viewer and every eighth image reserved for evaluation, checks the trained binary Gaussian PLY payload, and records output hash, point count and GPU details. Normalization is disabled to retain the source COLMAP coordinate convention (not independently metric). Training and holdout rendering require actual CUDA qualification. This is an operator-only local CLI, not a public hosted adapter. Inspect its log and held-out metrics before claiming quality. Open resulting PLY in the asset viewer; change the up axis if needed.

## Aerial and ground fusion

Open `/world/?open=site-fusion` or `/world/site-fusion.html` for the combined site workflow. See [world-site-fusion.md](world-site-fusion.md). The tool accepts preconverted registered or relative-scale point captures in a declared local frame, not raw DJI or XGRIDS proprietary files.
