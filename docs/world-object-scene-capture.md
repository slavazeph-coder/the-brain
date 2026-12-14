# Open a registered capture in Object Studio

In World Builder, open **Object Studio** at `/world/objects.html` and choose **Desk capture**. Pick the chair, choose **Isolate**, then turn the view to see which surfaces the cameras covered. All captured objects start fixed. Review their placement, support and box overlaps before switching on **Movable** for a physics trial.

The desk provides a local example of the same conversion available to a private worker operator. You need Python 3.10+, NumPy and Pillow. Run commands from the repository root. Each output path must be new.

## Convert a room

After [Find objects across views](world-semantic-instances.md), retain the worker's original files together. Run the following command in the repository root, substituting your own paths. Choose **Open a file** in Object Studio and select `room.objects.json`.

```sh
python -m robotics.world_worker.object_scene \
  --cloud results/arena-cloud.json --instances results/semantic-instances.json \
  --masks results/frame-masks.json --out room.objects.json
```

The choices depend on the available evidence.

| Inputs | Checks and result |
| --- | --- |
| `--cloud` plus `--instances` | Checks exact cloud bytes, ordered XYZ/RGB hash, metre units, Y-up frame, recomputed IDs, exclusive membership, bounds, view references and support counts. Exports one independently editable mesh per instance. |
| Also supply `--masks` | Checks exact mask bytes, producer, camera ledger digest and cited frame, image, mask and label identities against the instance receipt. |
| `--cloud`, `--masks` and `--job` | Replays visibility and association against the original private reconstruction folder, including its camera ledger, registered images and source cloud. Supplying `--instances` as well requires the saved fusion result to match the replay. |
| `--cloud` alone | Runs the scene compiler's geometric floor, wall and connected-component separation on an ordered metric handoff. Keeps unlabelled object clusters. Nearby pieces may merge and thin parts can disappear. |

A receipt alone cannot establish the truth of an object label or the integrity of the original camera job. This operator runs locally and never invokes a detector, remote service or physical device. Preserve the original cloud, camera records, masks, receipt and conversion JSON. An edited scene retains the source file hash and original object reference on each object. The original conversion JSON holds the additional capture summary.

## Inspect the geometry

- The converter derives a sparse grid per object and triangulates exposed faces of occupied cells. Shared corners average the captured RGB values of neighbouring observations. Lighting and shadows in those colours remain baked in. White tint, roughness 0.8, metalness 0, mass 1 kg, friction 0.55 and restitution 0.1 are editable starting values.
- `--pitch` requests an approximate cell edge in metres, from 0.005 to 1, default 0.05. The grid fits the observed bounds with a minimum thickness of 5 mm per axis. It coarsens to stay within the scene budget of 150,000 vertices and 240,000 triangles. Inspect the actual cell sizes and row counts under `capture.surfaces`. Sparse samples can leave holes, disconnected islands and shared edges between otherwise separate surfaces.
- The handoff must contain 1–50,000 XYZ/RGB rows spanning at most 100 m on each axis. Each mesh uses its box centre as the origin. All objects share the same vertical offset to clear the simulation floor. Subtract `capture.translationM` to recover the original coordinates before edits. No floor measurement is implied. Object centres must be within ±500 m per axis.
- By default only assigned samples produce meshes. `--context` includes all remaining rows as one additional fixed object, within the 160-object cap. Its collision box can cover the room. Remove it before trials. Mesh contacts use simplified boxes, and an unseen area remains unknown.

## Reproduce the desk result

The tests also require pytest and SciPy to load the existing benchmark annotations.

```sh
src=brainsnn-r3f-app/public/world/examples/semantic-room
python -m robotics.world_worker.object_scene \
  --cloud "$src/cloud.json" --instances "$src/instances.json" \
  --masks "$src/frame-masks.json" --out desk.objects.json
python -m pytest -q -s tests/world/test_semantic_object_scene.py
```

The [TUM RGB-D Freiburg1 desk example](../brainsnn-r3f-app/public/world/examples/semantic-room/README.md) contains 6,166 samples from four registered RGB-D views. The saved detector masks associate 1,982 rows with four proposals. The default export leaves 4,184 rows unassigned and translates all objects up 1.43802 m.

| Detector label | Source rows | RGB vertices | Triangles |
| --- | ---: | ---: | ---: |
| tv | 237 | 391 | 780 |
| chair | 102 | 128 | 256 |
| dining table | 1,638 | 2,522 | 5,272 |
| book | 5 | 24 | 40 |

The source is an office desk. The table label illustrates a category error, and only five samples support the book. All four meshes need review. The [TUM RGB-D SLAM benchmark](https://cvg.cit.tum.de/data/datasets/rgbd-dataset) by Jürgen Sturm, Nikolas Engelhard, Felix Endres, Wolfram Burgard and Daniel Cremers is licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The example converts registered, subsampled depth and colour into object meshes.

## Check an unseen camera angle

The test compares the shipped example with a fresh conversion. It then projects each selected object's triangles onto the fifth 320 × 240 photograph, which was held out of fusion. It compares their combined silhouette with the [existing hand-drawn outlines](../scripts/world-demo/benchmark/tum_desk_holdout.py). Intersection over union (IoU) is the area of agreement divided by the area covered by either silhouette. A negative control shifts each projected silhouette 50 pixels right and clips it to the frame.

| Visible reference | Mesh IoU | Shifted IoU |
| --- | ---: | ---: |
| Tan chair back | 0.784 | 0.000 |
| Monitors and bases grouped under tv | 0.490 | 0.395 |

The chair back aligns better than the monitor group. The nearby monitors make the shift a weak control. The projection includes every triangle of one object at a time and ignores occlusion by other objects. These scores measure two outlines on one photograph. The table and book remain unscored. This test provides no evidence of hidden shape quality, field accuracy, physical contacts or robot readiness.
