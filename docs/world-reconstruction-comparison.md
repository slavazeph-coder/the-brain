# World Builder reconstruction comparison

This local benchmark compares the same prepared phone frames through three arms:
`colmap`, `vggt`, and `vggt-ba`. It preserves source/frame hashes, records failed
arms, and keeps the one calibration distance separate from withheld readings.
It does not change the production World Builder reconstruction default.

For the optional MetricTrail research arm, follow [the same-frame phone trial](#same-frame-phone-trial-with-metrictrail).

For native Depth Anything 3 on those same inputs, follow [the DA3 comparison](#same-frame-depth-anything-3-comparison).

For the first-party CPU engine, source-frame overlays and withheld-camera scoring, see [BrainSNN SLAMer v2](world-slamer-v2.md).

Evaluate compatible outputs from other local tools with the [external camera review](#external-camera-review).

For fresh shared SIFT correspondences, view-graph screening and a CPU replay from
one frozen database, see the [DeepBA preparation experiment](world-deepba-experiment.md).
DeepBA inference remains unavailable; this does not add another engine to the three-arm test.

For frozen multi-capture plans, three rotated repetitions, retained failures and
an aggregate decision, use [repeated measured qualification](world-measured-qualification.md).
This harness is carried forward from closed, unmerged PR #239 onto current main.
The CPU video path retains main's consecutive-frame fold detector, and a
detected fold blocks the dimension/timing screen.

The measured geometric outcome is **triangulated landmark distance from each
arm's cameras**. Dense-preview appearance, final IFC/Rhino element dimensions,
opening completeness, robot-map quality and physical robot operation are not
automatically validated by this test. A dense point cloud can still contain
incorrect surfaces while its selected landmark distances pass.

## 1. Install on the test machine

Run from the repository root. Keep the benchmark in an isolated environment.
The example PyTorch wheel is for an RTX 4090 host with a compatible NVIDIA driver;
GB10 requires its own compatible CUDA/PyTorch environment and qualification.

```bash
python3.12 -m venv .venv-world-compare
. .venv-world-compare/bin/activate
python -m pip install --upgrade pip
python -m pip install torch==2.5.1 torchvision==0.20.1 \
  --index-url https://download.pytorch.org/whl/cu124
python -m pip install -r robotics/world_worker/requirements-comparison.txt
python -m pip install huggingface_hub einops safetensors
```

Install the reviewed VGGT source separately from the BrainSNN checkout:

```bash
git clone https://github.com/facebookresearch/vggt.git /absolute/path/to/vggt
git -C /absolute/path/to/vggt checkout a288dd0f14786c93483e45524328726ab7b1b4ce
```

The runner reads this clean source checkout directly. Do not modify its demo to
download different weights. Download the approved `facebook/VGGT-1B-Commercial`
checkpoint before running the test, after accepting the checkpoint's terms:

```bash
python - <<'PY'
from huggingface_hub import hf_hub_download
print(hf_hub_download(
    repo_id="facebook/VGGT-1B-Commercial",
    filename="model.safetensors",
    revision="ebb29a532abe92960eeb6903a5530f16990ef4ab",
    local_dir="/absolute/path/to/vggt-commercial",
))
PY
```

If the repository is gated, request access through its official model page and
authenticate the download using your existing Hugging Face login. Do not put an
access token in the capture, source files, logs or shell arguments.

Expected checkpoint: `model.safetensors`, 5,026,367,224 bytes,
SHA-256 `2b766b284359bc47ce26be107254621f685b758a0282082ff109f3ff02788b53`.
Execution verifies the exact source revision and weight bytes, and does not
download code, weights or images. Check the local files before allocating GPU
work:

```bash
python -m robotics.world_worker.reconstruction_comparison preflight \
  --vggt-source /absolute/path/to/vggt \
  --vggt-checkpoint /absolute/path/to/vggt-commercial/model.safetensors
```

This file check is not a CUDA execution qualification.

The original `facebook/VGGT-1B` checkpoint is noncommercial. VGGT-Omega currently
has a noncommercial research license, including restrictions on commercial use
of outputs. Neither is silently substituted for this commercial checkpoint.
The commercial checkpoint also has use restrictions; it is not an unrestricted
license for every robotics deployment.

## 2. Prepare one immutable case

Use a rights-cleared walkthrough with slow sideways motion, overlapping views,
visible floor/wall junctions and stationary detail. Start with 32 frames on the
4090. A second case with a plain wall and a third with glass/reflections make
failures visible. Do not choose only captures that reconstruct well.

```bash
python -m robotics.world_worker.reconstruction_comparison prepare \
  --video /absolute/path/to/room.mp4 \
  --frames 32 \
  --out /absolute/path/to/comparison/case-room
```

For a folder of overlapping photographs instead:

```bash
python -m robotics.world_worker.reconstruction_comparison prepare \
  --photos /absolute/path/to/photos \
  --frames 32 \
  --out /absolute/path/to/comparison/case-room
```

Preparation writes `capture.json`, exact prepared JPEGs in `frames/`, and the
local `annotate.html` worksheet. Video selection uses two-pass PyAV decoding,
uniform decoded-frame indices and actual stored PTS/time bases. Video display
rotation and photo EXIF orientation are applied once during preparation; mark
what the worksheet displays. All
three arms consume the same prepared frame set. Individual model resizing/cropping is recorded as a pixel transform so
annotations remain attached to the actual prepared images. Fewer registered
COLMAP cameras or unavailable landmarks are reported as missing evidence, not
as zero error. Use fresh output directories for new cases and runs.

## 3. Mark physical references before examining model results

Measure one calibration span and at least seven other identifiable distances
using a tape or laser. Keep the endpoints visible in multiple source frames.
Record the instrument, actual measurement date and reading uncertainty. An
assumed standard door size or an LLM estimate is not a physical reading.

```bash
python -m http.server 8000 --bind 127.0.0.1 \
  --directory /absolute/path/to/comparison/case-room
```

Open `http://127.0.0.1:8000/annotate.html` on that same computer. Add named
landmarks, select a frame, and click each physical feature in at least two
different views. Use at most 12 views per landmark. The worksheet uses
integer-centred pixels in the exact prepared raster, after the preparation
resize and, for photographs, EXIF orientation correction. One click cannot replace an
existing observation; remove that observation explicitly to correct it.

Fill the one calibration span and seven withheld spans, then download
`annotations.json` into the case directory. The worksheet starts with blank
readings. It never guesses metres, uncertainty, an instrument or a measurement
date. It can import a downloaded worksheet only for the same capture hash.

Keep these annotations fixed across all engines. Do not move endpoints or
remove a failed span after seeing the scores. The scorer triangulates the
same pixel observations separately using each arm's cameras, uses only the
calibration distance to set scale, and scores the withheld distances afterwards.
Self-reported readings remain self-reported; this is not independent survey
certification. Reference uncertainty is retained separately from the acceptance
thresholds.

## 4. Run the three arms and score

```bash
python -m robotics.world_worker.reconstruction_comparison run \
  --case /absolute/path/to/comparison/case-room \
  --out /absolute/path/to/comparison/run-room \
  --annotations /absolute/path/to/comparison/case-room/annotations.json \
  --engines colmap vggt vggt-ba \
  --vggt-source /absolute/path/to/vggt \
  --vggt-checkpoint /absolute/path/to/vggt-commercial/model.safetensors \
  --timeout 1800
```

`run --annotations` freezes the worksheet before starting any engine and writes
`comparison.json` and `comparison.md`, including scores. Without predeclared
annotations, the run can still report runtime and failures, but its proposed
dimension/timing promotion gate remains unavailable. To recompute the report
from the same frozen worksheet:

```bash
python -m robotics.world_worker.reconstruction_comparison score \
  --case /absolute/path/to/comparison/case-room \
  --run /absolute/path/to/comparison/run-room \
  --annotations /absolute/path/to/comparison/case-room/annotations.json
```

Keep the machine idle during the run and record the host/GPU configuration.
COLMAP runs on CPU in this benchmark; VGGT runs on CUDA. A speed comparison
therefore compares these complete configured implementations, not equal-hardware
algorithmic speed. Cold per-arm timing includes model loading and the requested
refinement. Shared preparation timing is reported separately. PyTorch allocated
and reserved GPU peaks describe this process, not all GPU use on the machine.
The operating system's file cache is not flushed between arms. Repeat runs in
fresh output directories with rotated `--engines` order before making a speed
claim; one fresh process is not a cold-boot hardware benchmark.

The `vggt-ba` arm uses VGGT's bundled native tracker with grid queries followed
by PyCOLMAP refinement. It does **not** reproduce the official paper/demo's
additional keypoint/matching recipe, so label it `BrainSNN native-track VGGT+BA`
when discussing results. This keeps inference local and avoids silently fetching
additional detector weights. The paper's 0.2-second H100 camera benchmark is
not a measured full-pipeline runtime for this test.

## 5. Read the outcome and retain failures

Read the generated JSON and Markdown comparison reports and each arm's logs.
Check source bindings and the number of available withheld spans before
interpreting a median error. Missing, low-parallax, behind-camera or excessive
reprojection-error landmarks remain unavailable. A score based on fewer
successful endpoints cannot silently outrank the full baseline.

The proposed promotion targets are at least 20% lower median withheld error,
no worse maximum error, no loss of validated opening completeness, and at
least twice the end-to-end speed. This camera-only test cannot establish
opening completeness or final BIM correctness, so a passing numeric comparison
is a candidate for the next controlled geometry review, not automatic permission
to replace the production engine. Require the same outcome across the three
predeclared captures, with failed captures retained.

Optional floor landmarks report the fitted plane's orientation relative to an
engine's arbitrary axes. Those axes are not independently measured gravity.
Low point-to-plane residual or low pixel reprojection error is an internal fit
metric and cannot replace withheld physical readings. An entered scale is not a
measured scale, and a simulated route is not physical robot validation.

## Offline harness check

The self-test exercises the benchmark contracts and scoring with explicitly
synthetic fixture cameras and readings. It does not execute VGGT, reproduce an
author benchmark or qualify a GPU.

```bash
python -m robotics.world_worker.reconstruction_comparison self-test \
  --out /absolute/path/to/comparison/self-test
```

First comparison effort is estimated at 3–5 engineer days including integration,
source annotation and review. The test needs no new GPU purchase if the 4090 is
available. Actual memory, elapsed time and energy cost must come from the run;
GB10 execution is a separate qualification.

## Same-frame Depth Anything 3 comparison

The optional `depth-anything-3` arm executes the pinned native backend on the
exact ordered prepared JPEGs consumed by COLMAP. It predicts joint depth and
camera poses, exports a coloured point cloud and retains camera/pixel provenance.
This is an additional comparison arm; the default remains `colmap vggt vggt-ba`.
A denser or smoother point cloud is not evidence of better dimensions.

Install the reviewed official source and the Apache-2.0 **Small** or **Base**
checkpoint using the [native DA3 runbook](world-depth-anything3.md). The runner
requires local files and verifies their pins; it never fetches a checkpoint or
substitutes another model during inference. The separate Large/Giant/Nested
checkpoint families are not selected by this interface.

Freeze **3–12 frames** for this paired test. The native DA3 memory budget is
12 views; a larger existing case remains unchanged and its DA3 arm fails visibly
instead of quietly selecting fewer images. Choose a resolution before examining
results. The default longest-side processing budget is 252 pixels; supported
values are multiples of 14 from 112 through 504. Model-specific resizing and
cropping are recorded in `preparedToCameraPixelCenter`, so annotations stay on
the original prepared JPEG pixels.

```bash
python -m robotics.world_worker.reconstruction_comparison prepare \
  --photos /absolute/path/to/overlapping-photos \
  --frames 12 --out /absolute/path/to/da3-comparison/case

python -m robotics.world_worker.reconstruction_comparison run \
  --case /absolute/path/to/da3-comparison/case \
  --out /absolute/path/to/da3-comparison/run-01 \
  --engines colmap depth-anything-3 \
  --da3-source /absolute/path/to/Depth-Anything-3 \
  --da3-model-dir /absolute/path/to/DA3-SMALL \
  --da3-model small --da3-device cpu --da3-process-res 252 \
  --annotations /absolute/path/to/da3-comparison/case/annotations.json \
  --timeout 1800
```

Create `annotations.json` with the existing worksheet before starting the run.
Omit `--annotations` for execution-only testing when there are no independent
readings; the resulting report explicitly leaves engine promotion unavailable.
Use `--video` instead of `--photos` during preparation for a walkthrough. The
same original PTS and display-orientation evidence reaches both arms.

`--da3-device cuda` selects an already provisioned GPU; it never silently falls
back to CPU. Small/Base, device and resolution are frozen in `run.json`.
Checkpoint/source identity, native inference execution and processed camera
rasters are retained under the DA3 arm. Cold timing includes checkpoint
verification, model loading, inference and export, while shared preparation is
recorded separately. CPU COLMAP versus CUDA DA3 is a comparison of those
configured implementations. Repeat in fresh output directories with reversed
engine order and keep failed attempts before quoting a speed difference.

The paired arm receives **no known camera poses, calibration distances or held-out
readings**. It estimates poses from the shared images. Raw Small/Base coordinates
remain arbitrary units; the same single calibration span sets scale only in the
landmark scorer. Held-out spans never fit cameras or scale. An optional
pose-conditioned DA3 run elsewhere is a different experiment and must not be
presented as the unconditioned arm in this comparison.

Even without annotations, completion checks camera rigidity, finite calibration,
frame hashes and invertible prepared-to-camera pixel transforms. Missing views
stay in pose-coverage and held-out scoring denominators. Existing video-turn
checks still flag contradictory or inconclusive camera motion. Empty outputs,
missing installations, checkpoint failures and deadline failures remain in the
report as failed arms.

The existing dimension/timing screen applies to DA3, but passing it still does
not automatically promote a production engine. Dense-surface accuracy,
whole-room coverage, IFC/BIM dimensions and physical robot use need their own
independent evidence. A successful model execution on authored images proves
that inference ran, not that the model reconstructed a real room accurately.

## External camera review

Run the external method separately on the exact `case-room/frames/` images. Export `brainsnn.comparison-cameras.v1` JSON with the `captureSha256` from `capture.json`, a `coordinateFrame` description, `metricVerified: false`, and the registered `frames`. Use one right-handed world frame with a 3 × 4 `cam_from_world` rigid transform for each registered camera. Bring over each `image` name and `imageSha256` from the prepared image row. Set `width`, `height` and `camera` to the model's actual raster and calibration. The `camera` object takes `model: "PINHOLE"` with `[fx, fy, cx, cy]` or `model: "SIMPLE_RADIAL"` with `[f, cx, cy, k]`, plus `pixelConvention: "integer-centres"` or `"colmap-half-pixel"`. If preprocessing resizes, crops, or otherwise remaps pixels, include the 3 × 3 `preparedToCameraPixelCenter` affine matrix from the original prepared integer pixel centres to the camera raster integer pixel centres. Leave missing cameras out of the rows. They stay visible in coverage and the scoring denominator.

```sh
python -m robotics.world_worker.comparison_candidate \
  --case case-room --annotations case-room/annotations.json \
  --cameras candidate-cameras.json --method 'Candidate name' \
  --source-revision "$CANDIDATE_COMMIT" --scale-basis arbitrary-units \
  --out candidate-review.json
```

Set `CANDIDATE_COMMIT` to the complete source commit or the SHA-256 of the source package. Pass `--scale-basis model-estimated --checkpoint-sha256 "$CHECKPOINT_SHA256"` in place of `--scale-basis arbitrary-units` only when the original model predicts metre-scale **camera translations**. Repeat `--checkpoint-sha256` for additional weight files. A metric depth head alone does not establish metric camera translation. The report shows native held-out errors before rescaling and then scores the same landmarks after applying the single reference span. It hashes the camera and annotation records, checks the retained JPEGs, and reports trajectory coverage and a turn check where supported. The source revision, checkpoint IDs, and inferred camera units are operator declarations. The review cannot attest that a given model used only the bound JPEGs, or that the readings preceded inference. This is an offline review of camera landmark distances and produces no mesh, BIM approval, survey claim or robot validation.

As of December 4, 2026, the [SLAM3R-V2 authors' repository](https://github.com/PKU-VCL-3DV/SLAM3R-V2) contained a README only, and the [U4DR paper](https://arxiv.org/abs/2612.01487) supplied no verified code or weights release. This intake supplies a way to score genuine later exports on the existing frozen capture. Keep clip-local U4DR poses in separate reviews until a globally registered export exists. Verify the released source and checkpoint terms before running either method.

## Executed DA3 comparison, 10 December 2026

The native Small model and the existing CPU COLMAP baseline were run in separate
fresh processes on **the same three frames** of the official pinned DA3
`robot_unitree.mp4` example. The prepared frames preserve source times
0.00, 1.72 and 3.46 seconds. The source video SHA-256 is
`99bc274f7613a665c6135085fe01691ebfaa9033101319071f37c550ab21d1ea`;
the shared capture digest is
`8f39fe00546a4a36dea6cf4e5d072d6469ebe03a8514e65b2c7349d93404b8f1`.

| Arm | Execution outcome | Fresh-process time | Retained geometry |
|---|---|---:|---|
| CPU COLMAP 4.2.1 | Failed to find a usable initial image pair; failure retained | 2.01 s until failure | No substituted output |
| DA3 Small, CPU, 252-pixel budget | Completed actual pinned-checkpoint inference | 12.35 s | 42,261 internally agreeing points; 3/3 predicted poses |

Shared preparation took 0.956 seconds and is additional to the process timings.
The DA3 process peaked at 984,317,952 bytes RSS. It predicted 105,840 depth pixels;
the reported points passed confidence and cross-view depth/round-trip screens.
Its two consecutive SIFT turn checks were **not checked**, because both pairs
were classified as planar or turning on the spot. This is retained in the report.

No independent reference dimensions or depth accompanied the clip. This run
establishes model execution and a preserved baseline failure; it establishes
neither accuracy superiority nor a speedup. The CLI returned exit 2 because one
requested arm failed, while retaining the completed DA3 artifacts. The result
is not a promotion of DA3 over COLMAP. Exact input/output hashes, source/model
pins, settings, environment and both outcomes are in the
[execution receipt](evidence/da3-paired-comparison-2026-12-10.json).

## Executed qualification, 25 October 2026

The new runner executed native CPU COLMAP on the retained ETH/Strecha Fountain
photographs: 11/11 registered images and 6,047 reconstructed points. Fresh-process
runtime was 18.7478 seconds, with 0.2137 seconds of shared preparation, and peak
engine-process RSS was 764,608,512 bytes. Internal mean reprojection error was
0.277105 pixels. Capture SHA-256:
`4dbacb97ef851ed9990a4fa3df6ebce85bbf3943fd03fce67aa9fc3481fab2ab`.

These are dataset photographs, not a phone walkthrough. No physical readings or
metric scale were supplied, and the images were not committed or cleared for
commercial demo footage. This run establishes that the new CPU harness executes
and retains actual camera output; it does not validate physical reconstruction
accuracy or VGGT performance.

The offline self-test passes all seven authored withheld spans and correctly
remains ineligible for physical-accuracy claims or production promotion. No
actual VGGT/CUDA inference has been executed in this environment.

Local verification passed 133 new comparison tests and the combined World
Builder/compiler suite: 661 tests, 95 subtests, with two real-capture opt-ins
skipped. Native PyCOLMAP bundle-adjustment tests use authored geometry; they do
not imply that the VGGT model or a physical scene was validated.

The local annotation helper passed headless Chromium checks at desktop and
390-pixel mobile widths: exact raster hash checks, two-frame marking, duplicate
observation rejection, import/export, wrong-capture rejection and stale-image
rejection. The authored UI fixture contains no independently measured scene.

Run the benchmark regression suites from the repository root:

```bash
python -m pytest tests/world/test_reconstruction_comparison.py \
  tests/world/test_comparison_measurements.py \
  tests/world/test_comparison_vggt.py -q
```

## Same-frame phone trial with MetricTrail

Use a genuine 25 to 30 second phone walk with visible parallax, a doorway and two walls. Measure one scale span and at least three different withheld distances, including the doorway width and a cross-room span. Seven withheld spans also cover the existing VGGT qualification protocol. Record instrument, uncertainty, and date. The October 10,925-point room example used a video assembled from dataset photographs and a user-entered 5.79 m span. Its fit residuals serve a different purpose. [Original capture provenance](../scripts/world-demo/REGENERATE.md).

Prepare 32 frames and open the existing worksheet as in section 3. Export the completed worksheet as `case-room/annotations.json` before running an engine.

```sh
python -m robotics.world_worker.reconstruction_comparison prepare \
  --video /data/room/phone.mp4 --frames 32 --out /data/room/case-room
python -m http.server 8000 --bind 127.0.0.1 --directory /data/room/case-room
```

Use the pinned VGGT source and checkpoint from section 1 and a separate ViPE environment with its reviewed source and three weight files. MetricTrail's DPVO weights are restricted to research and evaluation. Start on the RTX 4090. GB10 needs its own working ARM64 CUDA/PyTorch extension build. [Weight pins and ViPE setup](world-surface-and-metrictrail.md).

Save these local paths as `/data/room/metrictrail-install.json`, adapting each to your machine.

```json
{
  "source": "/data/vipe",
  "python": "/data/vipe/.venv/bin/python",
  "dpvo": "/data/models/dino_dpvo.pth",
  "dino": "/data/models/dinov3_vits16_pretrain_lvd1689m-08c60483.pth",
  "moge": "/data/models/moge-2-vitl.pt"
}
```

```sh
python -m robotics.world_worker.reconstruction_comparison run \
  --case /data/room/case-room --out /data/room/run-001 \
  --annotations /data/room/case-room/annotations.json \
  --engines colmap vggt metrictrail --evaluation-only \
  --vggt-source /data/vggt --vggt-checkpoint /data/vggt-commercial/model.safetensors \
  --metrictrail-install /data/room/metrictrail-install.json --timeout 1800
```

The three arms read the same hashed JPEGs. MetricTrail uses the pinned frame-directory stream, a full-image resize and strict multi-view fusion. It records each camera's pixel transform, source frame digest and OpenCV pose. The report computes pose gaps from original video presentation timestamps. A 32-frame run only tests this sampling regime. Full-rate tracking is a separate experiment.

- `comparison.md` and `comparison.json` give the raw learned-scale error separately from the one-anchor calibrated error. COLMAP and VGGT retain arbitrary native units. Missing spans, failed engines and unavailable timings stay visible.
- The MetricTrail geometry screen requires a completed VGGT baseline, a COLMAP baseline with a consistent film-order check, and complete held-out distances for every arm. To pass, MetricTrail must register at least 95% of selected frames with a maximum pose gap of one second, keep each held-out error within the larger of 5 cm or 2% of that span, and reduce calibrated median error by at least 25% versus the better baseline. The screen measures selected landmarks. The learned arms have no independent film-order check, and pose coverage alone cannot establish a connected, drift-free trajectory.
- The native handoff, `metrictrail/estimated-metric-cloud.json`, binds the original video, prepared capture receipt and fused PLY by SHA-256. It has at most 50,000 points and retains its learned scale. `metrictrail/engine-result.json` records fitted floor tilt and inlier fraction as internal fit diagnostics. Compile the handoff and its offline Nav2 map in fresh directories:

```sh
blender --background --python-exit-code 1 \
  --python robotics/scene_compiler/scene_compiler.py -- \
  --cloud /data/room/run-001/metrictrail/estimated-metric-cloud.json \
  --out /data/room/run-001/metrictrail/experimental-scene --allow-unverified
python -m robotics.scene_compiler.nav2_export \
  --scene /data/room/run-001/metrictrail/experimental-scene/scene.json \
  --cloud /data/room/run-001/metrictrail/estimated-metric-cloud.json \
  --out /data/room/run-001/metrictrail/experimental-nav2
```

The three hashes travel into `scene.json`, the IFC project's `Pset_BrainSNN`, USD's `/World` attributes, and the Nav2 map and field trial reports. The IFC and USD also identify the learned scale as unverified. The calibrated landmark calculation does not rescale the native cloud or its IFC. Measure the corresponding exported IFC element separately before quoting a BIM dimension. Operator-entered tape or laser readings do not establish independent survey accuracy.

On November 20 two CPU COLMAP runs on the same 32 frames from the pinned NVIDIA 27.3-second example registered 10 and 9 frames. Both triggered the existing fold detector. The second run's longest missing interval was 20.23 seconds. No independent spans accompanied the example. GPU inference and a physical route were unexecuted. [Original sample](https://github.com/nv-tlabs/vipe/blob/ead2e008bc055310121736a49ff306bba50d10dc/assets/examples/metrictrail_demo.mp4).

## Primary sources and scope

- [VGGT source and commercial-checkpoint distinction](https://github.com/facebookresearch/vggt)
- [VGGT paper, including camera benchmarks and bundle adjustment](https://arxiv.org/abs/2503.11651)
- [Commercial checkpoint and terms](https://huggingface.co/facebook/VGGT-1B-Commercial)
- [VGGT-Omega license](https://github.com/facebookresearch/vggt-omega/blob/main/LICENSE)
- [VGGT-Omega replacement benchmark checkpoint](https://github.com/facebookresearch/vggt-omega/blob/main/reproduction.md)
- [COLMAP camera models](https://colmap.github.io/cameras.html)
- [Existing BrainSNN camera/component evidence](world-camera-evidence.md)

Source/model pins are reviewed as of 25 October 2026. Author-reported benchmarks
remain distinct from results reproduced by this harness.
