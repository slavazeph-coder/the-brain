# RGB-D relative constraints and long-context capacity

Run the first-party CPU extractor on a local manifest and calibrated rectified,
registered RGB-D captures. No LoopMap weights or source code are used.

```sh
python scripts/world-spatial-refine/rgbd_constraints.py capture-manifest.json new-evidence-dir
node scripts/world-spatial-refine/run.mjs new-evidence-dir/graph.json review.json
node scripts/world-spatial-refine/long-context.mjs 2048 stress.json
```

Install compatible NumPy, Pillow and opencv-python-headless (the World Builder
CI uses its pinned dependency versions). Use a fresh output path. The extractor
uses actual ORB features, reciprocal ratio-tested Hamming matches, registered
sensor depth, proper rigid 3-D alignment and deterministic RANSAC. Each pair
has a separate match-level check subset. A predeclared disjoint set of view
pairs remains out of graph optimization. Failed pair measurements remain in
audit.json; a disconnected fit graph exports no candidate. No essential-matrix
translation is converted to metres, and initial pose estimates never enter
relative measurement fitting.

Manifest schema `brainsnn-rgbd-constraint-input/v1`:
- origin: authored or recorded; graphId, anchorId, scaleReference.
- rectifiedRegistered: true; depthUnitM: metres per unsigned 16-bit depth unit;
  maxSkewMs (0–50); ransacThresholdM (.005–.2). Camera: fx,fy,cx,cy in
  integer-centred, rectified pinhole pixel coordinates.
- frames: [{id,sessionId,rgbTimestampMs,depthTimestampMs,rgb:{file,sha256},
  depth:{file,sha256},initialPosition:[x,y,z],initialQuaternion:[x,y,z,w]}].
  RGB files are PNG/JPEG; depth is registered 16-bit PNG, with zero invalid.
  Paths are local, relative to the manifest. Initial poses must already share
  one common frame and scale; camera-to-common-frame convention. Per-frame
  camera can override the shared calibration.
- pairs: [{from,to,split:"fit" or "holdout"}], fixed before extraction.
  Keep distinct pairs and sufficient independent loops spanning all sessions.
  At least three accepted held-out pairs are needed for the existing review gate.

The checked-in tests execute real image matching on an authored translated
textured target and demonstrate known 3-D motion, hash rejection, fit/holdout
separation and disconnected-graph abstention. They do not qualify camera
accuracy in a physical scene. For an independent real-data evaluation, use
the original TUM RGB-D exposures and calibration in
`scripts/world-demo/benchmark/tum-fr3-track-reference.json`; verify their hashes,
retain unaltered RGB/depth and independently compare output trajectories with
the mocap reference. Do not pass the mocap pose into pair fitting or use it to
choose fit/holdout pairs. A valid initial reconstruction is still required.
Registered RGB-D is not ordinary RGB phone video: automatic monocular
relative scale, dense re-triangulation and learned camera refinement remain
separate work. Declared calibration, time alignment and file hashes are not
proof of hardware authenticity.

The 2048-node capacity script deliberately measures an authored graph, with
bounded passes and frozen constraints. It does not process 2048 photographs or
claim learned long-context performance. No map is promoted, geometry regenerated
or robot dispatched.
