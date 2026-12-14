# Inspect missing coverage in an RGB object

Open **Object Studio** at `/world/objects.html`, choose **Desk · four photos**, then **Missing coverage → Show estimate**. The amber surface marks where a larger object could project inside the recorded masks. Toggle it off to see how little of the monitor was recovered by stereo. The estimate is for deciding where to gather more evidence. The studio keeps it out of object editing, the shelf, downloads and physics.

## Use a private capture

Complete a [local RGB reconstruction](world-photo-objects.md) with the `--masks` or `--weights` option and keep its entire output directory. In that Python environment, which includes NumPy, Pillow and SciPy, run the following from the repository root. Choose a new output filename.

```sh
python -m robotics.world_worker.object_envelope --job desk-review --out envelope.json
```

In Object Studio, open the original `desk-review/objects.json` and use **Load a matching mask envelope** to select `envelope.json`. A scene edit changes the object poses or appearance, so inspect the estimate on the original file. A run may withhold every candidate. Read the `rejected` list for the reason and try an additional viewpoint farther around the object.

The command checks the exact scene against its saved hash and repeats [mask fusion and mesh conversion](world-object-scene-capture.md) using the retained camera job. It checks that source bytes, poses, object membership and mesh data agree before adding an estimate. It performs no new segmentation. Each output is a `brainsnn.object-envelope.v1` sidecar bound to the original scene bytes by SHA-256. This binding detects input mismatches. It cannot authenticate who supplied a file.

## What qualifies a cell

1. Use the registered, integer-centred pinhole cameras supporting a matched mask. Require distinct images. At least one pair of rays from the median source position to the cameras must span an acute angle of 8° or more.
2. In each supporting camera, take the 2nd to 98th percentiles of source depths and pad each end by 3 cm. Intersect the resulting mask viewing volumes on a 3 cm grid.
3. Require all eight corners of a cell to lie within the depth interval in **every** supporting view. The entire projected pixel rectangle must be inside that object's mask and outside every competing mask. This conservative rectangle test can exclude valid boundary cells.
4. Keep only groups linked across cell faces with at least three distinct cells containing assigned source points. `anchorCount` counts those cells. Triangulate the exposed faces in the original studio's right-handed, Y-up world coordinates, including its common vertical shift.

The operator processes up to 12 registered views, 16 million pixels summed across mask frames and 24 source objects. Each intersection grid may contain up to 200,000 candidate cells. The combined preview uses at most 18,750 accepted cells, 150,000 vertices and 240,000 triangles.

Two silhouettes still allow many possible depths. The envelope can fill an opening, merge neighbouring surfaces or be much thicker than the real object. It has no inferred surface colour, mass or collision properties. A withheld area does not establish free space.

## Fifth-view diagnostic

The shipped four-photo desk example uses the [TUM Freiburg1 desk](../brainsnn-r3f-app/public/world/examples/semantic-room/README.md) RGB images, supplied calibration, up direction and a camera baseline. In this run, the two monitor masks had 10.16° of parallax. Three cells contained source points in the retained component of 6,148 cells. The desk mask pair had 4.78° of parallax and the book pair 6.79°, so both were withheld.

The test projects the original monitor triangles and the separate estimate into a fifth photograph excluded from fusion. It compares each silhouette with the [existing hand-traced outlines](../scripts/world-demo/benchmark/tum_desk_holdout.py) of all visible monitors and bases. The control shifts the estimated image 50 pixels to the right and clips it to the frame.

| Projection | Intersection over union |
| --- | ---: |
| RGB source mesh | 0.027 |
| Mask envelope | 0.532 |
| Shifted envelope | 0.427 |

The estimated surface covered 5,337 of 9,878 reference pixels. The high shifted score reflects the adjacent screens in the reference. These figures describe one silhouette from one scene. The comparison ignores occlusion by other objects and cannot establish correct depth, volume or complete shape. Fresh capture runs can differ.

```sh
python -m pytest -q -s tests/world/test_semantic_object_envelope.py
```
