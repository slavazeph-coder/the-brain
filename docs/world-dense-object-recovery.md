# Dense object recovery and evidence review

An opt-in first-party extension inspired by the problem studied by Splagent
and RF-ODv2. Neither upstream project nor the restricted benchmark is
vendored. Existing world geometry and semantic fusion remain unchanged by default.

## Run

Use the existing pinned local Mask R-CNN COCO_V1 checkpoint and reviewed
dependencies from docs/world-semantic-instances.md. The dense operator checks
the checkpoint digest through the existing adapter.

```sh
python -m robotics.world_worker.dense_object_recovery --job CAMERA_JOB \
  --weights PINNED_CHECKPOINT --frame-id EXACT_LEDGER_FRAME_ID \
  --out dense-evidence.json --tile 512 --calls 32 --pixels 32000000
```

Repeat --frame-id (up to 16) and optionally --label to focus a class.
The first pass uses the full image; overlapping source-resolution crops use
a deterministic coverage/texture schedule. Both calls and input raster pixels
are bounded and recorded. Pixel count is not FLOPs. The pinned detector has
a finite per-call detection cap; scores are model outputs, not calibrated
probabilities. Reconciliation uses actual foreground-mask intersection and
retains crop-boundary uncertainty and cross-class disagreement. No cross-view
identity is inferred by tiling. Crop masks are encoded as row-major RLE in
their tight global box. Each result binds the exact retained camera frame
and image SHA-256. Import the report alongside its source image in Dense
Object Review. No automatic metric claims, asset fabrication or commands.

For existing 3D fusion, the opt-in semantic-room adapter can use the crop
detector. A selection that exceeds its 32 masks per frame or 512 masks per
job fails explicitly rather than silently losing objects; restrict the
vocabulary or split the review. Partial/conflicting masks remain visible
in the dense evidence, not positive 3D labels. The original semantic fuser
still requires shared visible source-cloud points from independently positioned
views. A detected object without reconstructed support remains unresolved.

The independent evaluator expects a frozen `brainsnn.dense-detection-truth.v1`
manifest with origin, classes and frames [{frameId,sceneId,split,width,height,
imageSha256,objects:[{id,label,box:[x,y,X,Y]}]}]. All boxes are half-open
source pixels. Provide exactly all test frame predictions, including
empty ones. No scene may cross splits. The evaluator reports macro class AP
with 101-point interpolation, precision, recall, size and crowd strata;
scores are **not** directly comparable to RF-ODv2.

```sh
python -m robotics.world_worker.dense_detection_eval truth.json dense-evidence.json evaluation.json
python -m scripts.world_dense_objects.authored_benchmark fixture-results.json
```

The authored benchmark deliberately contains 441 tiny colored markers, using a
toy fixed-resolution detector. It exercises actual raster cropping, coordinate
transforms, duplicate suppression and AP scoring; the full-frame and crop
cases use different reported budgets. No claim of production ML quality.
See docs/research/brainsnn-spatial-study.md for the independent real-world study.
