# Run a local warehouse keypoint detector

This optional adapter takes a fixed-camera clip and a **custom RF-DETR Keypoint Preview checkpoint**. It writes timestamped pixel observations for BrainSNN's **Industrial planning → Dock replay**. The repository supplies neither trained warehouse weights nor a claim of field accuracy. To try the workflow without a checkpoint, use the in-browser landmark tracker.

## Prepare the camera and model

1. Use an authorized, upright, lens-corrected recording from one stationary view. Trim to one continuous shot containing at most one forklift and one pallet. Remove audio and other streams. Use the trimmed file for both the camera setup and inference.
2. In **Dock replay**, open the local clip, enter the measured dock and bay dimensions, and mark surveyed controls at multiple heights. Enable the required objects and enter their dimensions. Select **Download detector setup**. The resulting `brainsnn-dock-detector.json` carries the view ID, pixel dimensions, camera controls, dock and ordered local model points. A previous observations file containing those same fields also works. Its frames and provenance are discarded. Optional `holdouts` carry independent check points.
3. Use one current, active-first keypoint checkpoint with exactly the labels `forklift` (15 points) and/or `pallet` (7 points). A checkpoint can include both even if only one is enabled. The default COCO person checkpoint and legacy background-first layouts are rejected. The detector must use the same landmark order as the model. Counts alone cannot verify point semantics.

For a new checkpoint, label authorized frames as COCO keypoint JSON, with class names as above, object boxes, landmarks, and visibility. Hold out a separate recording for evaluation. Split into `train`, `valid` and `test`, each with images and `_annotations.coco.json`. Include different poses, occlusions, loads and lighting. The point order is defined by [landmarkNames and modelPoints](../../brainsnn-r3f-app/public/world/dock-view.mjs). Right and left follow the driver facing the forks.

| Indices, starting at 1 | Forklift | Pallet |
| --- | --- | --- |
| 1–4 | Roof corners, rear right, front right, front left, rear left | Top corners in the same order |
| 5–8 | Wheel hubs in the same order | Base corners at 5–7, rear right, front right, rear left |
| 9–12 | Outer fork tips right then left, outer mast tops right then left | |
| 13–15 | Rear body corners right then left, rear grille centre | |

For custom geometry, edit the setup's metric model points to match the measured asset before inference. Disable horizontal flips unless the augmentation preserves the landmark semantics of both classes, including the asymmetric pallet base.

Install the training dependencies in a dedicated Python environment. The first training run may download the public initialization weights. Use the [RF-DETR training guide](https://rfdetr.roboflow.com/latest/learn/train/#keypoint-preview-custom-datasets) and [dataset reference](https://rfdetr.roboflow.com/latest/learn/train/dataset-formats/) for dataset validation and augmentation settings.

```sh
python -m pip install "rfdetr[train]==1.13.2"
```

```python
from pathlib import Path
from rfdetr import RFDETRKeypointPreview
from rfdetr.datasets._keypoint_schema import infer_coco_keypoint_schema

root = Path("labelled-dock")
schema = infer_coco_keypoint_schema(root / "train" / "_annotations.coco.json")
model = RFDETRKeypointPreview(
    num_classes=len(schema.class_names),
    num_keypoints_per_class=schema.num_keypoints_per_class,
)
model.train(
    dataset_file="roboflow", dataset_dir=str(root), class_names=schema.class_names,
    keypoint_oks_sigmas=schema.keypoint_oks_sigmas, batch_size=2,
    epochs=50, aug_config={}, output_dir="dock-training",
)
```

## Convert the clip

Use Python 3.11+, NumPy, FFmpeg 6+ with ffprobe and the same RF-DETR version used to train the checkpoint. Keep a record of the exact environment, clip, setup, checkpoint, and command. The [checkpoint loader](https://rfdetr.roboflow.com/latest/reference/kp_preview/#rfdetr.RFDETRKeypointPreview.from_checkpoint) and [prediction API](https://rfdetr.roboflow.com/latest/learn/run/keypoints/) are preview interfaces. Supply only trusted local model files. The adapter uses the loader's default restricted deserialization and makes no calls to a hosted detector.

```sh
python scripts/world-dock/detect.py \
  --video dock.mp4 --config brainsnn-dock-detector.json \
  --checkpoint dock-training/checkpoint_best_total.pth \
  --stride 3 --output observations.json
```

The adapter accepts MP4/MOV or WebM/Matroska up to 128 MiB, 18,000 source frames and five minutes. Each dimension must be 64–4,096 pixels and area at most 4,096 × 2,160. Every Nth frame is decoded as RGB for inference, using original presentation timestamps relative to the first frame. Choose a stride giving 2–1,200 samples and at most one second between samples for continuous speed estimates. Existing files are never overwritten.

Open `observations.json` in **Dock replay**. Each file includes the SHA-256 digests of the clip and checkpoint and contains no frame images. The detector uses an instance threshold of 0.5 and skips hidden, nonfinite, out-of-frame or low-confidence points (below 0.25). It requires four usable points. After the first accepted detection, a miss ends the object's track. Multiple same-class detections also stop that class. Review the clip for substitutions that never appeared simultaneously. For reacquisition, trim a new segment and review its identity separately.

Verify projections, control accuracy, missing samples, timing and independent ground truth before interpreting any operational metric. The adapter does not issue equipment commands.

## Test the adapter

```sh
python -B scripts/world-dock/test_detect.py -v
```

The tests exercise conversion with authored predictions, filtering, interruption handling, rejected schemas and timestamps. With FFmpeg and NumPy they also decode a generated MP4. With Node they pass synthetic predictions into the actual World analyzer. Learned inference and site accuracy still require the custom checkpoint and separate validation footage.
