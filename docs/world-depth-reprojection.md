# Comparing depth over a moving camera

Run this offline test on a World Builder video depth export and a synchronized, calibrated camera trajectory. It reads the existing optical-axis depth rasters. It does not infer poses. A camera ledger with only resampled frame ordinals or translation at an unknown scale lacks the information required by this evaluator.

```bash
python -m robotics.world_worker.depth_reprojection depth-sequence.json poses.json --out report.json
python -m pytest -q tests/world/test_depth_reprojection.py
```

The evaluator needs Python and NumPy. It reads bounded JSON inputs, and the optional output path must be new. Omit `--out` for stdout. Exit status 3 means one or more directions had insufficient support. Exit status 2 means invalid inputs or an I/O error.

## Attach poses to the exact frames

The sidecar is a JSON object with these fields.

| Field | Value |
| --- | --- |
| `schema` | `brainsnn.depth-poses.v1` |
| `sourceSha256` | The original video SHA-256 recorded in the depth export |
| `depthArtifactSha256` | SHA-256 of the exact depth JSON file bytes |
| `coordinateFrame` | `camera-x-right-y-down-z-forward` |
| `poseConvention` | `camera-to-world` |
| `translationUnits` | `m` |
| `poseSource` | A description of the device, trajectory calibration, synchronization and any interpolation |
| `frames` | An entry for each depth frame, in order |

Each entry contains the matching `index`, `timeSeconds` and a row-major `worldFromCamera` 4×4 proper rigid transform. Camera axes are right, down, forward. All poses must reference the same world. Bind the camera optical frame after any required tracker-body extrinsic transform. Record the pose at the same capture instant as the frame, even for edited clips with a different time origin. The identifier and timestamp match is a provenance check. It cannot independently establish synchronization, calibration or metric scale.

By default the evaluator uses the per-frame `camera` intrinsics from the depth export. For independently calibrated, undistorted rasters, add a top-level `intrinsicsSource` description and `rasterCamera` on **every** pose entry, with `width`, `height`, `fx`, `fy`, `cx` and `cy` on the integer-centred output grid. Resizing by factors sx and sy changes focal lengths by those factors and principal points to `(cx + .5) * sx - .5` and `(cy + .5) * sy - .5`. Unknown radial distortion needs rectification before evaluation.

An optional sensor comparison uses a separate `brainsnn.rgbd-reference.v1` artifact. Give it the same video source binding, metre units, optical-axis convention, frame timing and raster fields, and set `scale.basis` to `sensor-reported`. Convert device units to metres, map invalid depths to null and record registration, pixel sampling and timing provenance. Bind its exact bytes with its own pose sidecar. Keep sensor references distinct from learned workbench exports.

## Interpret the comparison

For each adjacent pair, lift valid pixels into the first camera, transform them through the supplied poses, and project them to the second camera. Use nearest pixel centres and keep the closest reprojected surface at each target pixel. Repeat with the cameras reversed. Each signed residual is projected Z minus target Z. The default agreement band is the greater of 5 cm and 2% of target depth. Change it with `--absolute-tolerance-m` and `--relative-tolerance`.

The report includes the viewing baseline, overlap, z-buffer collisions, missing-target coverage, both signs of disagreement, and median and 90th-percentile absolute residuals. Mutually sampled pixels all enter the residuals, including candidate occlusions. A closer target might be an occluder, moving object, or a pose, depth or calibration error. A direction needs at least 32 compared pixels and 5% of the target raster for summary metrics. Larger residuals or poor coverage warrant inspecting those frames.

Two directions reuse the same observations. A stationary camera, short baseline, nearly featureless plane or correlated model error can produce close agreement even with an incorrect scene scale. This test measures cross-view consistency under supplied poses and intrinsics. It cannot validate a survey, floor plan, surface completion or robot clearance.
