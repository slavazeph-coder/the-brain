# Synthetic views of a registered GLB

Render camera-Z depth, face normals and sparse simulated range returns from a static triangle GLB at supplied camera poses. Coordinates and depth use the GLB’s nominal metres. Keep the supplied pose and scale provenance with the results. A distance entered to scale a phone reconstruction remains operator-supplied.

From the repository root, use Python with NumPy and trimesh. The worker's CPU renderer dependencies are listed in [requirements-demo.txt](../../robotics/world_worker/requirements-demo.txt).

```sh
python scripts/world-mesh-sensors/render.py \
  --mesh scene.glb --cameras views.json --out mesh-sensors.json \
  --edge 256 --lidar-stride 8
python -m pytest -q tests/world/test_mesh_sensors.py
```

The GLB and views JSON can come from [the worker camera bridge](../world-mesh-cameras/). To review the result, open the matching GLB in World Builder and select its sensor sidecar. The GLB file hash must match even when two GLBs have similar geometry. The command creates one new file and refuses to overwrite an existing result.

## Input views

Use `brainsnn.mesh-camera-views.v1` JSON. Bind the SHA-256 of the exact input GLB and supply one rigid camera pose per rectified pinhole view. Homogeneous matrices are nested row-major arrays. The first three columns of the rotation give the world directions of camera right, down and forward. Intrinsics use integer pixel centres. The following is an authored pose for a virtual camera at the world origin looking toward negative world Z. Replace the digest and supply provenance for your own views.

```json
{
  "schema": "brainsnn.mesh-camera-views.v1",
  "sourceGlbSha256": "<64 lowercase hex digits>",
  "poseSource": "Authored camera at the world origin",
  "scaleBasis": "GLB asset coordinates in nominal metres",
  "coordinateFrame": "right-handed-y-up",
  "cameraAxes": "camera-x-right-y-down-z-forward",
  "poseConvention": "camera-to-world",
  "translationUnits": "m",
  "frames": [{
    "id": "view-1", "width": 320, "height": 240,
    "fx": 300, "fy": 300, "cx": 159.5, "cy": 119.5,
    "worldFromCamera": [[1,0,0,0],[0,-1,0,0],[0,0,-1,0],[0,0,0,1]]
  }]
}
```

An optional top-level boolean `syntheticFixture` preserves the producer’s declaration about source origin. The exporter copies it exactly when present. An absent declaration leaves source origin unspecified. Every rendered sensor sidecar independently carries `synthetic: true`.

Views may carry `rgb: {"path": ..., "sha256": ...}` and `depth: {"path": ..., "sha256": ..., "units": "m", "convention": "camera-z"}` descriptors for other operators. Paths are canonical, relative to the views file. The sensor renderer uses the GLB and cameras only. Its output does not attest the contents of associated external image files.

## Output fields and limits

| Output | Interpretation |
|---|---|
| `source`, `viewsSha256` | GLB filename, byte count and digest, plus SHA-256 over the unmodified views JSON bytes. |
| `worldFromCamera`, `width,height,fx,fy,cx,cy` | Original pose and rendered-raster calibration. Longest edge defaults to 256 with no upscaling. Each axis preserves pixel boundaries at its actual resize ratio via `(principal + .5) * ratio - .5`. |
| `hitMask`, `hitCount` | One unsigned byte per pixel, with 1 for a surface intersection and 0 for a miss. |
| `depthM` | Positive optical-axis Z in nominal GLB metres at each hit, zero at misses. The raster uses nearest triangles and a near plane of 0.000001 m. |
| `normalCamera` | Three signed unit-normal components per hit in camera coordinates, oriented toward the camera. All three components are zero for misses. |
| `lidar` | A sparse subset of camera rays beginning at pixel (0,0), sampled horizontally and vertically at the configured stride. Each hit row gives `u,v,x,y,z,rangeM` in camera space. Euclidean range includes off-axis distance. |

Packed rasters use row-major order, base64 over raw bytes, and SHA-256 of those bytes. Floating-point planes use little-endian IEEE 754 float32. Static double-sided triangles are treated as solid, including translucent materials. The renderer uses the active GLB scene and node transforms, accepts self-contained GLB files up to 50 MiB and 200,000 instanced triangles, and rejects animation, skinning, sparse accessors and unsupported geometry extensions. Input ledgers support up to 32 views and an 8192-pixel edge. Each sensor export supports up to 16 views, a 1024-pixel rendered edge, 524,288 total pixels, 4,096 grid rays per view, and a 16 MiB sidecar. Highly overlapping meshes can hit a per-view budget of 100 million candidate pixel tests.

Model holes, pose or scale errors affect every simulated channel. Rays cover only the specified field of view. Output contains no physical LiDAR measurement, beam dynamics, noise, timing or independent survey check. Sensor agreement on the same mesh is an internal consistency check.
