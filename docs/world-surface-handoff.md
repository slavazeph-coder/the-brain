# Source-bound surface handoff

This operator CLI extends the existing depth reprojection workflow. It accepts the exact BrainSNN depth-sequence or RGB-D-reference JSON and matching depth-poses sidecar (source hash, artifact hash, timestamps, intrinsics and pose conventions are validated by depth_reprojection).

```bash
python -m robotics.world_worker.surface_handoff depth.json poses.json --out output/surface
```

Output: textured OBJ/MTL with per-frame aligned JPEGs (when present); per-frame NPZ arrays for optical-axis depth, world points, world normals, support mask and **derived** radial range; manifest with camera calibration, frame times, hashes and explicit limitations. The OBJ uses the pose-sidecar world frame, not an assumed gravity-aligned coordinate system. OBJ units are declared in the manifest. Import the OBJ into Blender with its MTL and textures kept together.

Points require support from another displaced camera. Triangles cannot cross a depth jump or missing/unsupported pixels. The exporter retains overlapping view patches rather than pretending to have fused or watertight geometry. The manifest refuses to claim metric accuracy, real LiDAR, collision qualification or 4K resolution. Empty support produces inspectable raster evidence, no OBJ and exit 3. This does not change API routes, customer uploads, or the hosted worker.

Remaining: independent measured-room benchmark; original-resolution camera ledger and texture atlas with visibility checks; actual global surface fusion and clean mesh/LOD with unknown masks; GLB/FBX/USDZ destination verification; separate conservative collision geometry with robot clearance validation. Integrate as an optional artifact stage in the existing Capture → World → Renovation/Robotics flow after those gates. No new external provider or model dependency.

Tests: `python -m pytest tests/world/test_surface_handoff.py -q`. The existing World Builder CI runs the regression alongside depth-sequence/reprojection tests.
