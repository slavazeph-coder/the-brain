# Objects from registered image masks

A semantic instance is a proposed label and a set of rows from a specific metric cloud. Two objects with the same label can have different instance IDs. Each source row belongs to at most one instance. Unassigned rows stay in the original cloud.

## Run the local fusion operator

Supply the private reconstruction job directory, its prepared metric handoff JSON and a registered-frame mask manifest. The job contains its original preview PLY, reconstruction record, prepared camera images and `output/camera-frames.json`. Use an unused output filename.

```sh
python -m robotics.world_worker.semantic_instances \
  --job ./camera-job --cloud ./handoff.json --masks ./frame-masks.json \
  --out ./semantic-instances.json
```

The handoff contains the ordered metric XYZ/RGB points in the right-handed Y-up frame and the similarity transform from the original PLY. The operator verifies the points, colours, order and frame against the original before using its cameras. The resulting JSON can be opened alongside that exact handoff file in World Builder survey review.

## Mask exchange

`brainsnn.frame-masks.v1` records a `ledgerSha256`, a printable `producer` name and 2–64 registered `frames`. Each frame supplies its ledger `frameId`, exact `imageSha256`, original integer `width` and `height`, and an `instances` array. An instance contains a frame-local `id`, a `label`, and sorted nonoverlapping `runs`. A run is a zero-based start index and positive length into the full width × height raster, in row-major order. Runs may cross a row boundary. Supply an empty instances array for a frame without detections. Up to 32 masks per frame and 512 masks per job are supported. The [Molmo3 operator](world-molmo-frame-masks.md) can produce this format from a configured local model service.

## What the assignment means

1. Project each source row through the registered lens and pose to its prepared image. A 3 × 3 pixel z-buffer uses the complete source PLY as foreground evidence, even when the metric handoff was trimmed. Samples more than 3 cm behind a nearer return in the same cell are withheld, using the handoff's declared scale. Missing geometry can leave an occluder invisible to this test.
2. Match same-label masks in pairs of views with distinct raster hashes and camera centres at least 2 cm apart. Matches need at least three shared rows, an intersection-over-union of 0.35 or more, and a 0.10 margin over other candidates in each direction. Mask IDs stay local to each frame.
3. A candidate may contain one mask per frame. Conflicting linked masks from the same frame invalidate the candidate. Each published row needs support from at least two qualifying views. Overlapping masks or positive claims from incompatible instances withhold that row. A missing detection contributes no positive evidence. Objects with fewer than three supported rows are omitted.
4. The receipt binds the exact handoff file, ordered points, camera ledger, original PLY and mask file via SHA-256. It records the producer, contributing frames and masks, per-frame support counts, original point indices and the bounds of those observed points. Stable IDs follow the cloud, label and accepted membership.

Bounds cover the assigned samples. They can miss unobserved faces. Labels depend on the mask producer. The evidence supports manual review. Object accuracy, physical scale and robot collision geometry require separate checks.

## Generate masks and use the private worker

The CPU reference uses Torchvision Mask R-CNN with its COCO_V1 weights. In a dedicated Python environment install the CPU builds of `torch==2.9.1` and `torchvision==0.24.1` from the official PyTorch wheel index, plus NumPy and Pillow. Obtain the [published checkpoint](https://download.pytorch.org/models/maskrcnn_resnet50_fpn_coco-bf2d0c1e.pth). The adapter checks its full SHA-256 before loading. It runs inference on the worker machine. The labels come from the detector's training vocabulary.

```sh
python -m robotics.world_worker.instance_mask_detector \
  --job ./camera-job --weights ./maskrcnn_resnet50_fpn_coco-bf2d0c1e.pth \
  --max-frames 16 --out ./frame-masks.json
```

By default the operator samples registered views across the capture. Supply repeated `--frame-id` arguments to use specific ledger frames, for example when reserving a view for evaluation. For text-prompted masks, see the [local Molmo3 adapter](world-molmo-frame-masks.md).

A private-worker operator can add the `registered-semantic-room` entry from `robotics/world_worker/adapters.example.json`, set its absolute interpreter and checkpoint paths, and enable it after reviewing the model terms. In World Builder, open the worker's original reconstruction, set a reference distance and approve **Find objects across views**. Under **Your files and results**, choose **Review objects**. The worker publishes the exact cloud, masks and fused object records. The browser verifies the downloads and their bindings. Original photos remain in the private camera job. For your own captures, choose a matching original frame in the workbench to inspect its mask.

The built-in desk example uses four RGB-D views from TUM Freiburg1 desk with recorded camera poses. The fifth view is reserved for checking the result. The example is reproducible without a GPU. Field precision for an ordinary monocular phone walkthrough is still unqualified.

## Small and crowded object recovery

The optional dense object operator is documented in [world-dense-object-recovery.md](world-dense-object-recovery.md). Add `--small-objects --label chair` to the operator command for a targeted registered-semantic-room review, after independently qualifying model inference, budget and model license. This is disabled by default and retains a separate dense evidence receipt and unresolved-mask review requests. The existing fusion cap remains 32 masks per frame and 512 per job; no automatic geometry generation or dispatch.
