# Build and review a registered mesh

BrainSNN already accepts phone video for reconstruction, supports separately checked scale and compiles maps, IFC and USD for downstream work. The tools here add a textured visual GLB and pose-aligned views. They use explicit camera registration, retain source hashes and report the basis for scale. Use the existing site-review and collision workflows for a robot deployment.

## Start from retained camera evidence

For a completed BrainSNN reconstruction, use the worker's job directory and its matching compiler handoff JSON. The bridge checks the exact point cloud and retained camera records, rectifies the retained photographs, and compiles the corresponding envelope mesh with Blender.

```sh
python scripts/world-mesh-cameras/from_ledger.py \
  --job /path/to/worker-job --handoff /path/to/arena-cloud.json \
  --out captured-mesh --count 32 --edge 4096
```

Use `captured-mesh/scene.glb` and `captured-mesh/views.json` as the bake inputs below. The bridge textures the compiler's geometry. Its surfaces are approximations from reconstructed geometry. To fuse a triangle surface from registered optical-axis depth and its paired RGB frames, use the [RGB-D fusion operator](../scripts/world-mesh-fusion/README.md), then use `fused.glb` and `camera-views.json` from that output. The pose sidecar must already match the images, geometry and scale.

## Bake and export aligned views

Install the optional CPU dependencies in an isolated Python 3.12 environment from the repository root. These commands run locally and require new output paths.

```sh
python -m pip install -r scripts/world-mesh-appearance/requirements.txt
python -m robotics.world_worker.mesh_appearance \
  --mesh captured-mesh/scene.glb --views captured-mesh/views.json \
  --out appearance --texture-edge 2048
python scripts/world-mesh-sensors/render.py \
  --mesh appearance/textured.glb --cameras appearance/mesh-camera-views.json \
  --out mesh-sensors.json --edge 160 --max-views 16
```

The GLB embeds cropped photographs with UV coordinates. Each textured triangle gets one visible source view. The operator evaluates up to 32 registered cameras, ranks them by remaining visible surface area and relative projection quality, and tries alternative cameras for triangles rejected during texel validation. The bake checks nearest-surface visibility at the embedded texel centres and leaves a rear face neutral when a foreground triangle occupies its projected interior. If a registered depth raster is supplied, the sampled triangle locations must agree with valid depth. Unsupported triangles stay grey. `appearance.json` records source image hashes and textured coverage. Texture edges can be set up to 4096 pixels. The bake does not enlarge source pixels. Camera rectification now supports a 4096-pixel edge in bounded stripes; it cannot restore detail discarded by upstream reconstruction. The receipt separates candidate coverage, actual texture coverage, recovered triangles and spatial bounds for untextured regions. These bounds describe the supplied mesh, not all real-room surfaces. This single-view projection can show seams and retain uneven lighting.

In [World Builder's asset viewer](https://www.brainsnn.com/world/splat.html), load `appearance/textured.glb`, then `mesh-sensors.json` under **Surface inspection**. Use the frame and layer controls to inspect depth, normals and sparse returns. The GLB's bytes must match the sensor file exactly. The generated rasters share the selected pinhole camera. Depth is optical-axis Z in metres, camera-facing geometric normals follow the camera axes, and the sparse returns are simulated samples from opaque mesh triangles. The set does not include hardware LiDAR readings or guarantee clearance.

GLB is the visual interchange output. The existing IFC, DXF and USD exports remain the paths for editable building geometry and simulator handoff. Inspect visual geometry and collision geometry separately. The workbench does not relay source images to a third-party service.

## Keep walls, flooring and objects selectable after photo projection

For a registered native camera job, use the same measured handoff with the room surface option.

```sh
python -m robotics.world_worker.mesh_pipeline \
  --job /path/to/worker-job --handoff /path/to/arena-cloud.json \
  --room-surfaces --out room-bundle
```

The compiler normally draws each source point as a tetrahedron. Those display markers can hide a wall from the photo projector. Passing `--room-surfaces` omits the markers from the Blender mesh while retaining the input evidence, component boxes, reviewed openings and unknown cells. The camera bridge and private `registered_mesh_job.py` accept the same flag. The worker operator chooses this mode instead of a depth-model argument. A depth-fused mesh has different topology and does not inherit component identity from a nearby wall.

When the compiler accepts the source scene, `capture/room-input.json` supplies the editable scene and its revision. Keep these three files from the same `appearance/` directory together for photo review.

- `textured.glb` contains photo groups and, when needed, neutral triangles.
- `owners.json` maps each GLB mesh and primitive to a list of original triangle IDs in draw order. Look up a local triangle with `parts[mesh].sourceFaces[localTriangle]`. Use the resulting row in both `componentByFace` and `sideByFace`. The worker checks the exported indices, winding, coordinates and complete one-to-one source coverage before publication.
- `appearance.json` records the original mesh hash, the textured mesh hash and `ownersSha256`. The private adapter also exposes these files as individual artifacts. Hashes detect mismatched bytes when checked against a trusted receipt. They do not verify that the underlying component assignment is correct.

In [Arrange a room scan](https://www.brainsnn.com/world/splat.html), open `textured.glb`. Under **Change finishes on a photo-textured room**, choose `owners.json` and `appearance.json`. Tap a surface or select it from the list. Preview up to 32 flat colour and roughness edits, undo an edit, restore the original or export the proposed GLB. Source-bound recording stays disabled until the original is restored.

Local wall sides are `+z` and `-z` before yaw. The floor uses its component ID and `top`. Explicit node extras can also carry an authored `componentId` and `face`. Unknown or unassigned triangles retain null IDs and null sides, even if they have photographic colour. Conversely, known untextured faces can be selected for design previews. A generic fused mesh may have no selectable faces at all. Do not apply a sidecar to a remeshed or re-exported asset.

### Exclude foreground pixels

Before running the standalone bake, a registered camera frame with an RGB image can include an optional `excludeMask` descriptor with `path` and `sha256`, following the same relative-file rules as `rgb`. Supply a single-channel 8-bit PNG in the exact rectified camera raster. White (255) excludes a pixel and black (0) keeps it eligible. Other values or dimensions fail validation. Masked downsampling uses the same nearest sample for RGB and mask to avoid blending excluded colour into adjacent pixels.

A triangle with no remaining supported texels can be retried against another camera. A partially supported triangle keeps neutral pixels where masked. If all cameras lack usable pixels the bake fails. This workflow requires prepared masks and does not fill unseen backgrounds. Outputs remain visual evidence and proposals. Survey accuracy, collision clearance and real robot operation require separate checks.

## Reference comparison

SpAItial documents a guided capture product with textured GLB and companion FBX, USDZ and OBJ conversions. It provides reconstructed cameras and pixel-to-world floorplans. The splat and textured mesh can have different camera registrations. This BrainSNN implementation requires visible registered evidence, uses a local GLB and displays where texture coverage is missing. It does not claim Echo-3 visual parity or independent metric accuracy. [SpAItial capture API](https://docs.spaitial.ai/api/capture-worlds) · [SpAItial export specifications](https://docs.spaitial.ai/api/exports)

## Portable visual exports

```sh
python -m robotics.world_worker.mesh_interchange --mesh appearance/textured.glb --out portable --formats obj
# Optional: a local Blender build with FBX and USDZ export/import support
python -m robotics.world_worker.mesh_interchange --mesh appearance/textured.glb --out portable-all --formats obj fbx usdz
```

OBJ includes MTL, UVs, normals and separate PNG textures. Optional FBX/USDZ conversions require local Blender and successful geometry re-import; USDZ must package textures. A failed format aborts the transaction rather than writing a placeholder. The manifest hashes the exact input and outputs. Independent third-party appearance validation remains required. Do not use these visual meshes as collision meshes. Camera selection prefers new visible source points when a ledger exceeds the view budget; sensor preview explicitly selects a subset when over 16 frames. Existing independent pose, scale and physical validation gates remain unchanged.

## Single-command local capture bundle

```sh
python -m robotics.world_worker.mesh_pipeline --job /path/to/worker-job --handoff /path/to/arena-cloud.json --out capture-bundle --formats obj --strict-coverage
# Or use an exact registered depth sequence and pose sidecar:
python -m robotics.world_worker.mesh_pipeline --depth depth.json --poses poses.json --out registered-bundle --formats obj fbx usdz
```

The pipeline publishes one atomic directory with original capture derivatives, the textured GLB, source-bound synthetic sensor views, selected portable formats and a hashed manifest. `quality.json` reports actual textured mesh coverage against the configurable target (default 80%). `--strict-coverage` exits 3 **after** publishing review evidence when the target is missed. This is not a room completeness or metrology certificate. Registered phone depth requires actual synchronized, source-bound poses; the older FPS-resampled COLMAP ledger lacks original timestamps and cannot be silently paired with independently sampled depth. A physical phone-walk benchmark and hosted worker integration remain separate release gates.

## Native registered phone-image depth fusion

For native jobs, opt in to inference on the **same retained, hashed camera images** used by the camera ledger, not independently sampled video frames:

```sh
python -m robotics.world_worker.mesh_pipeline --job /path/to/worker-job --handoff /path/to/arena-cloud.json --depth-model /models/depth-anything-v2-small.onnx --out depth-bundle --formats obj
```

Install the existing pinned ONNX runtime requirements (`robotics/world_worker/requirements-dense.txt`) and mesh operator dependencies. The model file is checked against the existing Depth Anything V2 Small checkpoint hash. The camera bridge binds the exact view ledger and handoff; depth is fitted to projected scaled reconstruction points using spatially held-out anchors and then filtered by agreement from another displaced registered camera before TSDF fusion. The depth grid remains at a 160-pixel longest edge. Fusion additionally preserves the exact higher-resolution registered photo and its intrinsics, binds the smaller depth raster by a known pixel-centre resize, and samples depth during high-resolution texture projection without inventing depth or photo detail. No missing source video PTS is invented. Projected anchors and pose estimates are not independent measurements, and shared model error is possible. If insufficient frames pass, the depth-fusion run fails rather than substituting synthetic geometry. Benchmark with measured rooms before promotion.

## Private hosted worker (opt-in)

The `registered-visual-mesh` example adapter can be provisioned on a private operator worker. Install mesh appearance, fusion and pinned dense requirements in an isolated compatible environment, install a real Blender executable, set the absolute paths in `robotics/world_worker/adapters.example.json`, and grant the engine only to intended private tenants. Enable only after testing the model checkpoint and full adapter on that worker. The existing Railway production profile does not enable this engine. The workspace discovers it through existing capabilities, requires the original same-worker reconstruction and measured scale, and asks for upload consent. The flat worker result includes the visual GLB, automatically checked synthetic sensor bundle, coverage receipt, and textured OBJ ZIP; it does not expose retained camera photographs or claim physical collision readiness. Browser results use the existing artifact hash and ownership checks. Native depth model provisioning and real-hardware timing remain release gates.

The dedicated native interchange CI job provisions the same pinned Blender 4.2.23 Python runtime used by the Railway scene compiler and requires real FBX and USDZ generation and geometry re-import on an authored textured fixture. It does not certify visual appearance in every external application.

### Railway private processing build profile

The optional Railway image build argument `WORLD_REGISTERED_MESH_BUILD=1` installs the isolated mesh runtime and downloads the pinned, hash-verified Depth Anything V2 Small checkpoint at build time. Build-time qualification executes the real model on an authored image. The normal worker profile stays unchanged. Runtime activation requires `WORLD_REGISTERED_MESH_ENABLED=1` and the qualification receipt; visitors never receive this grant. Add `registered-visual-mesh` only to explicit project tenant grants after staging acceptance. The worker is a separate deployment branch; merging website code does not deploy it. Run a real measured-room acceptance with an authorized project key before selling this engine. Do not claim the fixture model test proves real-room coverage, throughput, or accuracy.

### Customer API quickstart and metered acceptance

Use a named project API key with processing read/write and project read scopes. Set `WORLD_PROJECT_API_URL` and `WORLD_PROJECT_API_KEY` privately. Run `node examples/world-project-textured-mesh.mjs --preflight` for a read-only grant/owner/storage check. After completing the original reconstruction with the same key, run `node examples/world-project-textured-mesh.mjs --source-job JOB_ID --cloud measured.json --out private-run --consent`. Keep the directory private; the journal stores IDs, source hashes and stable idempotency keys, not secrets. Resume with the same arguments, never run multiple processes against one directory. The utility checks the source job, downloads and hashes each expected artifact, verifies shared visual mesh/sensor/coverage identity and records usage. It returns exit 3 when coverage is below target. Files larger than 64 MiB require authenticated streaming. Retain required outputs as durable project sources before the worker TTL. This is an acceptance utility, not billing authorization or independent metrology.

### Coordinate-bound orthographic preview

`python -m robotics.world_worker.mesh_floorplan --mesh appearance/textured.glb --out plan --edge 768` renders a top-down geometric preview with exact pixel-centre-to-world X/Z transforms and the inverse transform, PNG hash and source GLB hash. `--cut-y` optionally selects the highest observed mesh surface below an explicit mesh-frame Y coordinate. Unknown pixels are transparent; vertical faces are not thickened into floor pixels. It is not a textured photographic orthophoto, occupancy map, surveyed floor plan, or proof of navigability. Existing DXF/IFC and reviewed Nav2 exports remain separate. Add `--floorplan` to the local mesh pipeline; private hosted mesh results include the preview PNG and JSON.

### Lossless Meshopt delivery derivative

From `brainsnn-r3f-app` after `npm ci`, run `node scripts/compress-registered-glb.mjs --mesh /path/to/textured.glb --out /path/to/delivery`. The pinned Meshoptimizer codec compresses supported vertex/index buffer views with `EXT_meshopt_compression` (version 0), keeps untouched texture bytes, and verifies every decoded view byte-for-byte. No quantization or decimation is applied. If the entire derivative would not be smaller, the receipt reports `no-benefit` and no compressed GLB is published. Use an EXT_meshopt-compatible loader for the optional delivery file. The canonical uncompressed GLB remains the input to the existing viewer, measurement and sensor manifests; do not substitute the compressed derivative in their hash bindings. This CLI is local; hosted delivery is not automatically enabled.

### Registered multi-scan fusion

`python scripts/world-mesh-fusion/merge_scans.py --manifest registered-scans.json --out combined` fuses 2–8 distinct RGB-D captures (32 total registered frames) into one TSDF mesh and matching camera ledger. The manifest uses `schema: brainsnn.registered-multi-scan.v1`, `coordinateFrame: right-handed-y-up`, `units: m`, and `scans` entries containing `id`, relative `depth` and `poses` paths, `depthSha256`, `posesSha256`, rigid `worldFromScan` and `alignmentBasis`. It requires a connected graph of supported bidirectional depth agreement before fusing; the supplied alignment is never treated as automatic registration or independent accuracy. The resulting `fused.glb` and `camera-views.json` work with the existing appearance and sensor operators. This is a local operator workflow, not a hosted multi-scan endpoint or validated automatic scan alignment service.

### Baked texture orthographic view

The orthographic exporter now also renders `orthophoto-preview.png` when the canonical GLB contains supported opaque photo textures. It resolves the uppermost triangle per pixel, interpolates its UV coordinates, and samples the original embedded texture. The PNG shares the geometric preview's pixel/world transforms; its hash is included in the same receipt. Transparent pixels remain unknown and untextured surfaces are neutral. This is a projection of the baked mesh, not an independent aerial orthophoto or a guarantee of captured photographic coverage; baked grey texels remain grey. Use `--geometry-only` if a mesh has unsupported materials or exceeds the decoded texture budget. The private hosted adapter and API acceptance utility include/check the optional PNG.

A local combined capture bundle can now be made in one command: `python -m robotics.world_worker.mesh_pipeline --multi-scan registered-scans.json --out combined-bundle --floorplan --meshopt --formats obj fbx usdz`. Meshopt requires `npm ci` in `brainsnn-r3f-app`; it is a separate delivery derivative. The bundle retains the canonical GLB for all measurements and sensor outputs and binds the registered-scan overlap checks, orthographic images and optional compressed copy in its manifest.

### Visual presentation and sections

The shared visual GLB viewer now exposes day, sunset and night lighting previews, three non-destructive clay material presets and X/Y/Z section sliders. The renderer fits shadow bounds to the displayed mesh, uses dynamic Three.js directional and hemisphere lighting, and clips at a fraction of displayed asset bounds. These are display-only; source bytes, measurements, sensor manifests and geometry remain unchanged. Baked lighting cannot be removed by these presets, unlit materials may not respond, and clay is not semantic or generative interior restyling. Section previews do not cap or modify the mesh. Browser regression checks exercise lighting, section, material and reset while preserving topology.

Section planes and fitted light bounds follow display translations, scales and flips. Sections use material clipping in both the visible and shadow passes, so a hidden roof or wall does not leave a shadow over the retained geometry. Changing materials, resetting, clearing and opening another source restores the original clipping and shadow properties. The browser regression compares actual rendered pixels after translation and flipping, checks a clipped roof against the same authored floor without that roof, and verifies that clear/reimport restores the original presentation and topology. These authored fixtures test the viewer; they do not qualify physical capture quality.
