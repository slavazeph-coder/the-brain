# Registered RGB-D surface fusion

This optional Linux worker builds a vertex-coloured surface from registered frames with per-pixel optical-axis depth. It accepts the existing `brainsnn.depth-sequence.v1` (model-estimated scale) and `brainsnn.rgbd-reference.v1` (sensor-reported scale) artifacts. It requires their exact hash-bound `brainsnn.depth-poses.v1` sidecar. Each frame must have an aligned RGB JPEG in `imageDataUrl`, camera intrinsics at that raster resolution and valid original timestamps. The sidecar additionally declares `"worldFrame":"right-handed-y-up"` for the supplied camera-to-world transforms. Supply the actual frame convention, after transforming the poses if necessary. Adding a label does not transform coordinates.

```sh
python -m pip install -r scripts/world-mesh-fusion/requirements.txt
OMP_NUM_THREADS=2 OPENBLAS_NUM_THREADS=1 timeout 120s python scripts/world-mesh-fusion/fuse_rgbd.py \
  --depth depth-sequence.json --poses depth-poses.json --out fused-room --voxel 0.04 --max-depth 8
```

The output comprises `fused.glb`, `camera-views.json`, `fusion.json` and the exact aligned frame images and masked float32 camera-Z depth arrays referenced by the views file. A declared boolean `syntheticFixture` follows the source sequence into the camera views and fusion receipt. An undeclared basis stays unspecified. The GLB includes geometric vertex normals and linear RGB vertex colours. Integration uses Open3D's scalable TSDF volume with a truncation band four voxels wide. Invalid depths are skipped. The receipt records the supplied scale basis, source and artifact hashes, per-frame usable depth counts, voxel and truncation sizes, triangle count and library version. The declared source video hash originates in the input receipt; this command does not inspect the original video.

The current input contract permits 2 to 32 frames at up to 160 pixels on either axis. Integration is limited to a conservative bound of 4,096 8³-voxel blocks and an output maximum of 200,000 triangles. The example shell command also enforces a two-minute elapsed-time limit. Increase voxel size or select a smaller region if the block limit is exceeded. GPU inference, live phone capture and full-resolution texture acquisition are separate steps. Per-frame JPEG and depth remain on the same sampled grid. Pose drift and depth bias can generate double walls or shifted surfaces. Results have no physical accuracy, coverage or collision certification. Use the navigation and BIM compiler for their own semantics and evidence.

Run the synthetic round-trip and rejection tests with the optional Open3D dependency installed:

```sh
OMP_NUM_THREADS=2 OPENBLAS_NUM_THREADS=1 python -m pytest -q tests/world/test_mesh_rgbd_fusion.py
```

## Reproduce the public Redwood check

Download Open3D's five-frame sample locally. Install FFmpeg for the lossless JPEG remux. The script checks SHA-256 `4f161ba04d81cbe628fc69dac20552749f1b255b0090fe51c766e5d02355937b` before reading files.

```sh
curl --fail --location --output SampleRedwoodRGBDImages.zip \
  https://github.com/isl-org/open3d_downloads/releases/download/20220301-data/SampleRedwoodRGBDImages.zip
OMP_NUM_THREADS=2 OPENBLAS_NUM_THREADS=1 python scripts/world-mesh-fusion/redwood_check.py \
  --archive SampleRedwoodRGBDImages.zip --out redwood-check
```

The source supplies five registered RGB/depth pairs, camera calibration and trajectory. The check samples the 640 × 480 grid at stride four, retaining the source pixel centres and scaling the intrinsics. The five-frame reconstruction used 4 cm voxels and produced 8,934 triangles. A texture pass using these registered images assigned photographs to 5,017 triangles covering 64.61% of the surface area. The remaining faces retain their unsupported status.

The four-frame reconstruction excludes the fifth frame entirely from fusion, then raycasts from its supplied camera. In the held-out sensor frame, 14,954 of 16,786 valid depth pixels hit the mesh. The 1,832 misses remain in the report. On hits, median absolute optical-axis depth error was 5.32 mm and the 95th percentile was 53.47 mm. The same sensor and trajectory underlie the comparison. No independent site dimensions were measured. Frames are matched by file order. The derived review video uses 10 fps for playback, with original sensor timing unknown.
