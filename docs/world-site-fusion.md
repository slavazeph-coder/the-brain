# BrainSNN site fusion and native Gaussian packaging

## Product workflow

Open World Builder → Capture → **Fuse aerial and ground captures** (`/world/?open=site-fusion`), or **Live spatial mapping** (`/world/?open=live-spatial-map`). These are research previews. The authored building shows six independently framed captures: aerial, bridging, exterior, interior, phone and robot. Real captures must be registered or reconstructed upstream, converted to a local Y-up coordinate convention, and supplied with reviewed control correspondences.

Reference: heliguy's aerial-ground fusion demonstration at Bamburgh Lighthouse, 2026-12-06, using DJI Matrice 4E and XGRIDS Lixel K2. The vendor reports 35.6 million splats and 17 GB of raw data → 0.62 GB model. Those are vendor claims, not our results or a like-for-like compression benchmark.

1. Capture overlapping aerial nadir/oblique views, exterior and interior scans, and bridge images where the datasets share visible physical targets. Keep original images and calibration.
2. Use the existing BrainSNN COLMAP / dense reconstruction and registered scan import pipelines. Bring aerial RTK/GCP data into a surveyed local frame using a reviewed geospatial tool; the browser does not convert CRS/geoid heights or read proprietary DJI/XGRIDS formats.
3. Build the site package: `schema: brainsnn.site-capture.v1`, `siteId`, `voxelMeters` (0.02–1), `toleranceMeters` (0.005–0.5), and 2–12 `sources`. Each source has unique `id`, `kind` (aerial, bridge, exterior, interior, phone, robot), `scaleBasis` (metric or relative for phone/aerial photogrammetry), `points` (XYZRGB rows), and `controls` (unique id, role fit/check, local XYZ, site XYZ). Use at least four spatially distributed fit controls and two distinct held-out check controls per source. Controls must be measured/identified independently in the field; the software does not attest their independence.
4. Select the local package. The tool computes proper rigid or similarity transforms, rejects any fit/check residual above tolerance, fuses original samples in voxel cells, retains a source membership bitmask and hashes the package. It keeps the previous scene if a new package fails. Bounds: 240,000 total input points, 120,000 output voxels, 32 MiB package.
5. Inspect source visibility and height cutaway. Export the full fused XYZRGB PLY and alignment receipt. BSP1 is a compact preview with an exact 12-byte header and 17-byte records (float32 XYZ, RGB bytes, uint16 source membership). It is not trained splatting or a lossless encoding of original float64 positions. View-only clipping never changes the full export.
6. Inspect measurement evidence separately; only after independent scale/control checks and site review use the existing survey, BIM and robot planning tools. Visual splats are not clearance evidence.

The browser fixture contains 11,375 input rows and 7,318 retained voxels across six sources. Relative phone scale 2.3 is recovered on exact synthetic controls. BSP1 output is 124,418 bytes; the 2 m view cut contains 4,440 points. Wrong held-out control rejected. These are authored, exact geometry results, not physical accuracy or compression parity.

## Loop closure and raw timing review

Live spatial mapping accepts the original calibrated packet sequence or a raw log. Use the sample log download as the format template. The raw log schema is `brainsnn.raw-sensor-log.v1`, with `calibration`, ordered `imu` samples (t seconds in IMU clock, gyroRadS, accelMps2), and `scans` (t in LiDAR clock, local XYZ/RGB rows). Calibration: proper 3x3 row-major `imuToLidar`, first-frame gravity, stationary interval in LiDAR time ending at first scan, initialStationary=true, leverArmMeters <=2 cm, and at least 3 distinct fit + 2 distinct check clockPairs. The affine clock fit rejects held-out residuals, implausible drift and extrapolation. The stationary gyro and acceleration biases are estimated against declared gravity; high variance/gaps fail. Motion is interpolated and trapezoid-integrated across scan intervals. This is offline calibration of exported logs, not hardware clock control, continuous bias filtering or lever-arm compensation.

After a completed 9–80 frame replay, find checked revisit candidates. The background worker compares forward and reverse scan ICP, requires overlap >=75%, residual <=65 mm and cycle translation <=35 mm and rotation <=0.045 rad. The operator reviews physical correspondence before selecting constraints. The anchored robust 6-DOF relative-pose graph accepts only cost-decreasing updates and bounds correction; original map remains unchanged. Corrected preview/PLY/receipt are separate and source-bound. Geometry can still be ambiguous, especially repetitive structures. The authored 25-frame scan produced three candidates and one reviewed correction reduced graph cost from 1.8576e-5 to 2.5731e-7. On a separate deliberately drifted 12-node graph, the endpoint moved from 0.42 m offset to 0.00934 m, cost 0.207 → 0.00784. These are controlled optimization results, not field accuracy. Translation deskew, direct scanner/phone transport, continuous IMU bias estimation, and independently surveyed data remain qualification gaps.

## Large Gaussian assets

A private operator can jointly reconstruct registered aerial/ground imagery in the existing COLMAP workflow when adequate bridge views and shared geometry are present, then use `robotics.world_worker.gsplat_train` on its retained model. Multi-sensor camera pose/CRS import, dataset-specific calibration and actual joint training are not automatically performed by the site workbench.

For a trained binary little-endian standard Gaussian PLY with scalar float properties, pack it using:

```sh
python -m robotics.world_worker.gaussian_shards pack trained.ply /tmp/site-shards --tile 10
python -m robotics.world_worker.gaussian_shards extract /tmp/site-shards /tmp/cutaway.ply --max-y 2 --max-points 5000000
```

The packer bounds working chunks, accepts up to 100 million records / 32 GiB input / 1024 tiles, preserves all original float attributes including spherical harmonics in gzipped spatial shards, and hashes the source and each shard. Input order across tiles is not preserved. Uses temporary raw disk staging; provision enough disk for raw and compressed output. Extract checks hashes/counts and can select tiles or clip Gaussian centers by source Y coordinate. A Gaussian with center below the cut may extend above it. This is not learned compression, quantization, an optimized web LOD renderer or a guarantee of compression ratio. Train on the reviewed GPU first; benchmark identical source bytes and held-out images. Select smaller extracts to satisfy existing viewer limits.

## Reproduction and acceptance

```sh
node --test tests/world/live-map.test.mjs tests/world/site-fusion.test.mjs tests/world/live-pose-graph.test.mjs tests/world/sensor-preparation.test.mjs
python -m pytest -q tests/world/test_phone_vo.py tests/world/test_gsplat_train.py tests/world/test_gaussian_shards.py
```

Run desktop and mobile workbench flows, offline reload, original/corrected map separation, all source filters, cutaway and exact export reopen. For field validation, use independently surveyed landmarks, synchronized scanner/IMU logs and real phone footage; measure ATE/RPE, drift, tracking recovery, raw and retained counts, timings/peak memory, independent dimension error and held-out surface accuracy. For GPU, compare common images, calibration, hardware, training budget, PSNR/SSIM/LPIPS, render FPS, model bytes, GPU memory and held-out view quality. Report failed/partial captures. No parity or production claim until qualified.
