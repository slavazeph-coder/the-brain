# Local photos or video to Object Studio

Use [SLAMer v2](world-slamer-v2.md) for camera registration and stereo, then choose geometry, local instance detection or saved masks. The same command writes `objects.json`. Open it through **Open a file** in [Object Studio](https://www.brainsnn.com/world/objects.html) to inspect each mesh. The named-object path starts every object fixed. Review its boundaries and inputs before trying a simulation.

## Run locally

Start in the repository root with Node 22.6 or newer, Python 3.12 and a new output directory for each run. The script uses the `python` interpreter on your path. The output directory retains private copies of source material. Keep it local.

```bash
python -m venv .venv-photo
. .venv-photo/bin/activate
python -m pip install -r robotics/world_worker/requirements-slamer.txt
node scripts/world-demo/photo-objects.mjs --help
```

For geometric proposals, supply consecutive, overlapping photos in filename order or a single video. These examples assume the first and last selected camera centres are 50 cm apart. Substitute your own measured displacement. The distance travelled along a curved path can be much longer.

```bash
node scripts/world-demo/photo-objects.mjs --photos my-photos --frames 8 \
  --baseline 0,7,0.50 --out photo-review
node scripts/world-demo/photo-objects.mjs --video walk.mp4 --frames 16 \
  --baseline 0,15,0.50 --gap 0.04 --out video-review
```

For local recognition, install the CPU builds and obtain the specific [Mask R-CNN checkpoint](https://download.pytorch.org/models/maskrcnn_resnet50_fpn_coco-bf2d0c1e.pth). The adapter checks SHA-256 before loading it. The CLI makes no network requests.

```bash
python -m pip install --index-url https://download.pytorch.org/whl/cpu torch==2.9.1 torchvision==0.24.1
node scripts/world-demo/photo-objects.mjs --photos my-photos --frames 8 \
  --baseline 0,7,0.50 --weights maskrcnn_resnet50_fpn_coco-bf2d0c1e.pth --out detected
```

| Choice | Effect |
| --- | --- |
| `--frames` | Select 3–60 evenly spaced frames, default 32. Geometry accepts JPEG, PNG and WebP photos at least 256 pixels per side. For masks or detection use 3–12 upright photos in capture order within the requested budget, or a video. The detector uses up to 16 registered views. |
| `--baseline I,J,M` | Give two zero-based indices **in the prepared sequence** and camera-centre separation in metres. Both must register. A known conversion for this exact SLAMer run can instead be supplied with `--metres-per-unit`. |
| `--intrinsics FX,FY,CX,CY` | Pinhole parameters of the prepared, resized raster. The fallback uses the longer image side as focal length and can distort depth. |
| `--up=X,Y,Z` | Unit vector pointing up in the first registered camera's right/down/forward coordinates. Default `0,-1,0` assumes a level camera. The script rotates into right-handed Y-up with its origin at that camera. |
| `--radius M` | Optional maximum range from that origin in metres. The full cloud still participates in the mask visibility check. |
| `--sparse` | Force tracked landmarks. The default prefers accepted stereo samples and falls back to landmarks when stereo abstains. |
| `--gap M` | Geometric path only. Control [colour and proximity grouping](world-object-decompose.md) with a gap from 0.005 to 2 m, default 0.08. Nearby objects may merge. Small gaps can fragment surfaces. |
| `--weights PTH` or `--masks JSON` | Run local Mask R-CNN at a score threshold of 0.75 or transfer previously saved [pixel masks](world-semantic-instances.md). Choose `--pitch M` for the target mesh cell edge, default 0.03 m. |

The mask path retains original image hashes and records the pose of each registered photograph. When the shorter side is 128–255 pixels and the longer side is at most 640 pixels, it doubles the image with bicubic resampling for tracking only. It maps calibration back to original pixel centres for the masks. This preserves the raster relationship without adding detail.

With `--masks`, supply a `brainsnn.frame-masks.v1` file. Each mask image must match a distinct registered original photo byte-for-byte and in dimensions. For video use the exact prepared JPEGs. Only the pixel runs and their labels are transferred. The old pose IDs and camera ledger are superseded by IDs from the new reconstruction. The original mask file digest is retained. The [existing fusion checks](world-semantic-instances.md) require evidence from separate views and reject ambiguous point membership. A mask failure stops the command, leaving diagnostics for inspection.

## Reproduce the four-photo check

The [Freiburg1 desk example](../brainsnn-r3f-app/public/world/examples/semantic-room/README.md) contains four RGB exposures for mapping, a fifth reserved exposure and a separate registered depth example. The command below uses only the four RGB files for reconstruction. The up direction and 0.5437664 m baseline are derived from the published camera poses, and the pinhole parameters account for 2× resizing. No depth samples or existing 3D object memberships are supplied.

```bash
desk=brainsnn-r3f-app/public/world/examples/semantic-room
mkdir desk-rgb
cp "$desk"/view-[0-3].jpg desk-rgb/
node scripts/world-demo/photo-objects.mjs --photos desk-rgb --out desk-review \
  --baseline 0,3,0.5437664 --intrinsics 517.3,516.5,318.6,255.3 \
  --up=-0.009900866,-0.8520857,-0.5233087 --radius 2.5 --masks "$desk/frame-masks.json"
```

Replace the last option with `--weights maskrcnn_resnet50_fpn_coco-bf2d0c1e.pth` and change the output directory to run fresh detection. In a local Python 3.12 CPU check, both paths produced byte-identical `objects.json` with SHA-256 `a86ad69704d0e3e33979b9c84ef54a7c826797b1d270094f58fc1317de562481`. Four cameras registered, one of three neighbouring stereo pairs passed, and 15,889 of 16,667 stereo samples fell inside the radius. The detector proposed a desk labelled “dining table” with 8,601 assigned points, a monitor labelled “tv” with 23, and a book with 47. The remaining 7,218 samples stayed unassigned. The chair did not pass cross-view association. A separately encoded MP4 from these same four images also returned the three labels.

**The monitor mesh is severely incomplete.** In the reserved photograph its projected triangles covered 265 of 9,878 traced monitor pixels. The union covered 9,931 pixels, giving intersection over union of 0.027. The same check on Python 3.13 and NumPy 2.5.4 gave 202 pixels and 0.020. Reconstruction and mesh details vary with numerical libraries. The [test](../tests/world/test_slamer_photo_objects.py) removes the studio translation, restores the first camera's reference heading, projects through the fifth camera and compares the union of the triangles against the [existing outline of the visible monitors](../scripts/world-demo/benchmark/tum_desk_holdout.py). This diagnostic includes the whole outlined monitor group and ignores occlusion by other objects. It does not score the book or desk. The two intermediate camera positions were within 11 mm of reference in this photo run, which illustrates why camera fit alone cannot establish object completeness. See the [independent RGB-D conversion](world-object-scene-capture.md) for the depth-assisted result.

```bash
python -m pip install pytest
python -m pytest -q -s tests/world/test_slamer_photo_objects.py
node --test tests/world/photo-objects.test.mjs
```

Retain the whole job. `report.json` records scale, alignment, source hashes, omitted points and the exact scene hash. `upright.ply` remains in the mapper's arbitrary units. The semantic branch also writes the metric handoff, fresh camera ledger, mask file, membership receipt and `semantic-scene.json` with conversion details. Colours contain captured lighting. Proxy contacts, material parameters, gravity, scale and unseen surfaces need independent review. This workflow cannot authorize robot motion.

The [TUM RGB-D SLAM benchmark](https://cvg.cit.tum.de/data/datasets/rgbd-dataset) by Jürgen Sturm, Nikolas Engelhard, Felix Endres, Wolfram Burgard and Daniel Cremers is licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). This check uses the repository's rectified JPEG adaptations, resized copies and a derived video.
