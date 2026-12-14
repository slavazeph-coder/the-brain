# Freiburg1 desk semantic example

The source is a real Kinect RGB-D recording from the TUM RGB-D SLAM benchmark by Jürgen Sturm, Nikolas Engelhard, Felix Endres, Wolfram Burgard and Daniel Cremers. The original images and our adapted images and point samples are provided under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). [Dataset](https://cvg.cit.tum.de/data/datasets/rgbd-dataset) · [Calibration and depth encoding](https://cvg.cit.tum.de/data/datasets/rgbd-dataset/file_formats)

We resized and rectified five colour exposures to 320 × 240, matched sensor depth within 20 ms, interpolated the published motion-capture poses, and converted into a local Y-up coordinate system. Four exposures supply both geometry and instance masks. The fifth is reserved for evaluation. The ordered JSON cloud contains 6,166 original depth samples selected at a 4-pixel stride and thinned with 33 mm voxels. The retained cloud represents the visible surfaces around a desk.

`views.json` binds the displayed photographs to the original source hashes, timestamps, pinhole camera intrinsics and world-to-camera transforms. Automated mask inference used the Torchvision Mask R-CNN COCO V1 weights at score 0.75. The four output labels are recorded exactly as returned. The monitor has 237 rows supported in four views, the chair has 102 in four views, “dining table” has 1,638 in two, and “book” has five in two. Another 4,184 rows remain unassigned. The dining-table category covers an office desk. The small book instance has limited support.

## Independent view check

We traced the visible monitor outlines and the tan chair back on the reserved photograph. The evaluator projects every accepted row into this view and compares rows whose optical depths agree with the held-out Kinect depth within 50 mm. These checks evaluate conditional point placement on one indoor scene. The other two labels, silhouette completeness, and whole-room accuracy are unscored.

| COCO label | Accepted rows | Depth-comparable rows | Inside the held-out outline | Inside after shifting 50 px right |
| --- | ---: | ---: | ---: | ---: |
| tv | 237 | 102 | 101 | 84 |
| chair | 102 | 98 | 94 | 0 |

Nearby screens make horizontal displacement a weak negative control for the monitor category. Missing sensor returns and occlusions limit coverage. Most monitor rows do not qualify for this depth comparison.

## Reproduce

From the repository root with Python 3.12, NumPy 2.3.5, Pillow 13.0.0 and SciPy 1.17.0, prepare the same registered camera evidence and replay the published masks. Use fresh output paths.

```sh
curl -fL https://cvg.cit.tum.de/rgbd/dataset/freiburg1/rgbd_dataset_freiburg1_desk.tgz -o desk.tgz
python scripts/world-demo/benchmark/tum_semantic_desk.py desk.tgz desk-job desk-example
example=brainsnn-r3f-app/public/world/examples/semantic-room
python -m robotics.world_worker.semantic_instances --job desk-job --cloud desk-example/cloud.json \
  --masks "$example/frame-masks.json" --out desk-example/instances.json
cp "$example/frame-masks.json" desk-example/
tar xzf desk.tgz
python scripts/world-demo/benchmark/tum_desk_holdout.py desk-job desk-example rgbd_dataset_freiburg1_desk
```

The generator checks the SHA-256 of the original archive. To repeat model inference, run `robotics.world_worker.instance_mask_detector` with the pinned local weights and use one `--frame-id` for each of the four `role: fusion` entries in `views.json`.

## Object Studio

The [Object Studio](../../objects.html) desk options are additional adaptations of the same CC BY 4.0 sources, with the fifth image excluded from reconstruction. The two local paths have different inputs. Neither establishes complete object geometry or measured physics.

- `objects.json` contains four individually editable meshes built from the supplied RGB-D cloud, four mask frames and the validated instance receipt.
- `rgb-objects.json` contains three partial meshes produced with SLAMer v2 using only the four RGB images for reconstruction, supplied camera calibration, baseline and up direction, a 2.5 m crop and the pinned local Mask R-CNN detector. `rgb-report.json` records the run settings and source hashes. Original monitor and book labels have little visible support. The chair lacked sufficient evidence in this run.
- `rgb-envelope.json` records the separate mask-intersection hypothesis for the RGB monitor in this specific scene. The estimated volume is excluded from physics and export. The other two mask pairs had insufficient angular separation.
