# BrainSNN SLAMer v2

Run BrainSNN's CPU mapper on a phone video or an ordered photo sequence. It estimates one connected camera trajectory and coloured 3D landmarks. A separate stereo pass adds surface samples where rectified views agree. Processing runs locally with OpenCV, SciPy, NumPy, Pillow and PyAV. It uses no SLAM3R code, model weights, paid API or GPU service.

## Run on a capture

From the repository root, use Python 3.12 and fresh output directories.

```bash
python -m venv .venv-slamer
. .venv-slamer/bin/activate
python -m pip install -r robotics/world_worker/requirements-slamer.txt
python -m robotics.world_worker.reconstruction_comparison prepare \
  --video walk.mov --frames 32 --out walk-case
python -m robotics.world_worker.reconstruction_comparison run \
  --case walk-case --out walk-run --engines slamer-v2
```

For a fixed calibrated lens, add `--slamer-intrinsics FX FY CX CY` to the run command. Supply values for the **prepared, display-oriented JPEG raster** after resize. The model assumes one undistorted pinhole camera for the sequence. Lens switching, changing digital zoom, stabilization crops and rolling shutter can violate that assumption. Without calibration the default focal length is the longer raster side. The resulting depth error can be substantial even when every camera registers.

In `walk-run/slamer-v2/`, `tracking.json` records selected frames, seed attempts, failures, adjustment and stereo acceptance. `cameras.json` records registered world-to-camera poses (OpenCV, X right/Y down/Z forward), image digests and pixel transforms. `points.ply` contains sparse landmarks. `dense.ply`, when present, contains left/right-consistent stereo samples. Each PLY has a 50,000-point budget and stays in the same arbitrary units as the cameras. A supported pair must agree with projected sparse landmarks. Untextured or occluded regions can remain empty.

Open World Builder's [Arrange a room scan](https://www.brainsnn.com/world/splat.html) viewer with `points.ply`. Under **Compare scan geometry and appearance**, load the matching `cameras.json`. Add `appearance.ply` to compare the original landmarks and fitted Gaussian ellipsoids at a fixed viewpoint. These Gaussians retain observed RGB colours, use local landmark covariances and a fixed opacity, and have no photometric training stage. They carry no collision qualification. To inspect projection, load a registered JPEG from `walk-case/frames` and switch between the photo, the projected colours and the overlay.

For an uncalibrated fixed lens, `--slamer-estimate-focal` requests an image-only estimate. It needs several non-planar view pairs with a well-constrained and repeatable focal estimate. When the checks fail, the receipt records an abstention. This option and operator-supplied intrinsics are mutually exclusive.

Private workers can enable the `slamer-v2` entry in `robotics/world_worker/adapters.example.json` after setting the local interpreter and script paths. Submit one video or 3 to 12 ordered photos through the existing capture-processing panel. Download and unzip `registered-frames.zip` from the finished job to get the exact JPEGs for the viewer. Local installation and job outputs require no external inference account.

## What the mapper does

SIFT correspondences, reciprocal descriptor checks, essential-matrix initialization, triangulation and robust 2D-to-3D pose estimation put accepted frames in one coordinate frame. Older frames can provide support when local tracking fails. Limited alternative seeds compete on registered coverage. Disconnected coordinate systems stay separate. A bounded bundle adjustment optimizes cameras and structure against observations while fixing the first seed pose and baseline length. The stereo sampler checks disparity in both directions and verifies agreement with the sparse map.

This is a bounded offline geometric implementation. The published SLAM3R-V2 uses a trained transformer, online mapping and hierarchical global correction. Long-video streaming and performance parity with the paper have not been evaluated. [Original paper](https://arxiv.org/abs/2612.05911)

## Evaluate a withheld view

Choose the frame names before inspecting the results. This command remaps using only the other images. Replace the example intrinsics with the prepared calibration for your capture.

```bash
python -m robotics.world_worker.slamer_holdout --case walk-case \
  --holdout frame_0008.jpg --holdout frame_0016.jpg --holdout frame_0024.jpg \
  --intrinsics 600 600 319.5 239.5 --out walk-heldout.json
```

Each usable reserved image has two disjoint sets of landmark matches. One set localizes its camera. The second measures reprojection error in pixels. The receipt retains refused images, coverage, counts and the fraction within 3 px. This checks sparse feature geometry in new images. It does not score dynamic 4D reconstruction or photorealism.

## Check a map before exporting it

Start with the prepared case above. A run without a worksheet still records tracking and reserved-view errors. It deliberately holds scaled exports. For a complete run supply a [predeclared measurement worksheet](world-doorway-trial.md) for this capture. Mark each endpoint in several **mapping** frames. Supply one calibration span, at least one different check span, and three non-collinear floor landmarks. Use Blender and the scene compiler dependencies for `--compile`.

```bash
python -m robotics.world_worker.slamer_checked --case walk-case --out walk-check \
  --annotations marks.json --compile
```

Optional `--intrinsics FX FY CX CY` uses the prepared raster. The default withholds the three quarter points (8, 16 and 24 of 32, zero based). To freeze other views, repeat `--holdout FRAME.jpg` exactly three times. Keep capture, settings and split fixed across attempts.

1. The local CPU runner compares a supplied or heuristic lens with a shared focal estimate. It checks forward/backward optical flow and feature matches at possible revisits. Weak registration or inconsistent motion triggers at most one pass with more SIFT features. These are fixed operations with no generated code execution.
2. It writes `run/slamer-v2/selection.json` before scoring reserved views. The selected map is reused without a refit. Three independent image scores are required, each with separate localization and scoring observations. The limits are 90% mapping registration or better, consistent tracked motion, no detected fold, no invalid scoring projections and worst per-view p90 at most 10 prepared pixels.
3. A single entered length sets scale. Every withheld span must triangulate with at most 3 cm error. Reading uncertainties and annotated floor RMS must be at most 3 cm. Require at least 20 floor samples with 20 cm minor-axis spread and tilt within 2° of the marked plane or declared up direction. If a valid dense cloud cannot align to a floor, retry the original sparse landmarks under the same limits. The compiler checks the selected PLY and transformed points by digest. A suspect file or an inaccurate withheld span cannot trigger a switch.
4. Open [Review a reconstruction](../brainsnn-r3f-app/public/world/slamer-review.html) from Phone to Room or the scan viewer. Load `walk-check/checked.json`, then the matching `walk-check/run/slamer-v2/tracks.jpg` if available. Frame pair numbers index the report's mapping list. Inspect the report for missing support, observed gaps below objects and inferred bases. A contact sheet can contain private camera imagery. Keep it local.

For an offline robot pointmap, add `--base base.json` to a fresh run. Copy `captureSha256` and `camerasSha256` from the first report and include a `base` object with `origin` in reconstruction units and orthogonal unit `forward` and `up` vectors in the same frame. A different camera ledger is refused. `pointmap.npz` stores forward/left/up estimates in metres, object IDs (zero means unassigned), projected pixels, point indices and per-frame offsets. Projections do not prove visibility or contact. Unseen space is unknown.

For doorway checks add `--compile --robot robot.json --opening entry --direction 1`. Example profile for a simulated cart is `{"id":"cart","radiusM":0.25,"heightM":1.0,"marginM":0.05}`. A missing reviewed opening triggers a separate proposal or recapture guidance under `doorway-review/`. A suggestion cannot authorize a crossing. Only after inspecting a supported opening and its wall, follow the [doorway review steps](../robotics/world_worker/doorway_proposal.py) and rerun with `--review review.json` in a fresh directory. The opening must match the selected cloud. Only a successful static crossing and refusals on both occupied and unknown controls produce `simulated-route.json`. No physics, Nav2 execution or robot command runs.

Exit 0 means the requested checks passed for review. Exit 1 holds the map or route. Exit 2 signals an input, engine or export error. An IFC can exist while the route is held. Neither the tilt check nor the span comparison establishes independent gravity, calibration or survey accuracy.

### Reproduce the checked runs

```bash
python -m robotics.world_worker.doorway_fixture render fixture
python -m robotics.world_worker.doorway_fixture checked fixture forward-check --take forward
python -m robotics.world_worker.doorway_fixture checked fixture reverse-check --take reverse
python scripts/world-demo/benchmark/iphone_slamer.py EM1-0005.r3d phone-check --checked
```

Run the commands separately. Both doorway runs below returned a route hold. The iPhone benchmark writes the score even for a held map. Use the [pinned iPhone archive](https://huggingface.co/datasets/CaryxAI/everyday-manipulation-3d-raw/resolve/a285cd1249fe9762085713a1c796ab68b1810ac2/clips/D1/EM1-0005.r3d) from CaryX AI, Everyday Manipulation 3D raw, CC BY 4.0. The loader verifies its digest and samples RGB only, using the clip lens metadata.

| Local replay, 32 frames | Registered | Scored | Worst scored p90 | Max check span error | Result |
| --- | --- | --- | --- | --- | --- |
| Authored doorway, forward | 29/29 | 3/3 | 0.93 px | 5.13 mm | Sparse fallback, sill unsupported |
| Authored doorway, reverse | 29/29 | 3/3 | 1.05 px | 2.86 mm | Insufficient wall support |
| iPhone 12 Pro tabletop | 23/29 | 1/3 | 136.38 px | No reference | Held before compilation |

The doorway uses a 1.72 m authored anchor. Both unreviewed IFC files contained seven walls, one slab and zero openings. Neither map supported a crossing. The iPhone retry registered 28/29 frames but had two adjacent conflicts and three revisit conflicts. More registrations did not resolve the failure. These are local runs, with no independently measured room or hardware trial.

## Compile a measured doorway

Follow the [two-walk field protocol](world-doorway-trial.md) to collect the two original phone videos, one calibration span, three reserved dimensions and marked endpoints. Use `doorway_trial run --slamer-v2` on the prepared cases, then its existing `compile` and `assess` commands. The compiler can use the bound dense PLY or the original sparse cloud. IFC and map outputs keep the operator's scale provenance. Missing opening or floor evidence can prevent a route. The route controls run in simulation.

For the reproducible authored counterpart:

```bash
python -m robotics.world_worker.doorway_fixture render doorway-fixture
python -m robotics.world_worker.doorway_fixture run doorway-fixture forward-trial \
  --take forward --engine slamer-v2 --slamer-intrinsics 370 370 319.5 215.5
```

The fixture uses the [existing doorway runtime](world-doorway-trial.md), including FFmpeg and Blender for scene export. An authored camera, opening or collision result does not establish physical clearance.

## Executed evidence

The [Freiburg3 score receipt](../scripts/world-demo/benchmark/slamer-fr3-results.json) contains inputs, artifact digests and full distributions. Reconstruction used six RGB exposures. Scoring anchored orientation at exposure 0 and fitted one global scale to the 6.36 cm optical motion-capture baseline between exposures 0 and 2. The last three camera positions and all six Kinect depth maps were reserved for scoring. Depth comparisons use each cloud's own occupied pixels. Kinect depth and surveyed building dimensions have different measurement uncertainties.

| Six-image CPU run | Registered cameras | Median reserved centre error | Median sparse optical-depth error | Worst sparse optical-depth error |
|---|---:|---:|---:|---:|
| SLAMer, published intrinsics | 6/6 | 1.01 cm | 4.33 cm | 1.91 m |
| SLAMer, heuristic intrinsics | 6/6 | 1.12 cm | 42.03 cm | 2.30 m |
| CPU COLMAP, fitted intrinsics | 6/6 | 1.07 cm | 12.42 cm | 1.99 m |

To reproduce, [extract the six pinned RGB exposures and depth maps](world-freiburg3-sparse-track.md), prepare the case and run the comparison above with `--slamer-intrinsics 535.4 539.2 320.1 247.6`. Then run `python scripts/world-demo/benchmark/tum_slamer.py fr3-input fr3-case fr3-run`. The image-only focal estimator declined these six frames. Registration coverage and internal reprojection error alone are insufficient for metric BIM.

| Further executed cases | Observations |
|---|---|
| Real iPhone 12 Pro, CaryX AI EM1-0005 | Full RGB map registered 32/32, with 1,212 sparse landmarks and 6,250 stereo samples. Holding out views 8, 16 and 24 before mapping left 23/29 training frames registered. Only view 8 could be scored. Its 60 disjoint scoring matches gave 1.82 px median and 136.31 px p90 projectable error. 35/60 were within 3 px. Two views refused localization. Scale remained arbitrary. |
| NVIDIA MetricTrail sample | 5/32 registered, 295 landmarks, stereo abstained. Earlier CPU COLMAP runs registered 9 and 10 on the [same 32 JPEGs](world-reconstruction-comparison.md). |
| Two authored doorway videos | Image-only focal estimation gave 373.02 px on each take (authored 370 px). Both registered 32/32. Maximum reserved-span error was 4.21 mm forward and 6.18 mm reverse after one authored scale anchor. Both compiled seven IFC walls and one slab. Neither discovered the opening, so both routes refused. |

The [iPhone receipt](../scripts/world-demo/benchmark/slamer-iphone-results.json) pins the archive, source JPEGs, sampling indices and resize transform. With the [CaryX AI source archive](https://huggingface.co/datasets/CaryxAI/everyday-manipulation-3d-raw/blob/a285cd1249fe9762085713a1c796ab68b1810ac2/clips/D1/EM1-0005.r3d) on disk, reproduce with `python scripts/world-demo/benchmark/iphone_slamer.py EM1-0005.r3d iphone-replay`. The recording is an egocentric tabletop task captured on a moving phone. Only its RGB and camera intrinsics were used. Building dimensions, native metric scale and a physical robot route have no independent qualification on this clip.

Three references informed the work: [comparison of splats and point clouds](https://lnkd.in/p/gn4kqA9r), [360-camera photogrammetry and splatting](https://lnkd.in/p/gaYFrmWr) and [Ego2Twin's withheld-view benchmark](https://lnkd.in/p/gBn2nvWN). The mapper consumes ordinary pinhole RGB frames. Panoramic projection, egocentric dynamic-agent benchmark scores and physical robot qualification are outside its tested scope.
