# Native Depth Anything 3 reconstruction

BrainSNN can execute pinned **Depth Anything 3 Small or Base** on 2–12 overlapping
photographs, or a bounded selection of frames from one walkthrough. The native
adapter predicts joint depth and cameras, filters points by confidence and
cross-view agreement, and exports a source-bound coloured point cloud. The
existing COLMAP path remains available. A [same-frame comparison](world-reconstruction-comparison.md#same-frame-depth-anything-3-comparison)
retains successful and failed runs instead of choosing a winner from appearance.

The implementation was checked with actual **Small inference on CPU** and a
private worker upload/job/download flow. Base, CUDA and GB10 execution need their
own target-host qualification. Merging the website does not install the model
or enable DA3 on a production processing worker.

## Open the recorded example

The example route is [World Builder with DA3 example](https://www.brainsnn.com/world/?da3Example=1).
In the existing **Capture** panel, open **Process capture · more 3D options** and
choose **Try the DA3 reconstruction example**.

This downloads two recorded artifacts from the published example and displays
their points, source camera viewpoints and filtering counts. It runs no model
in the browser and uploads no user capture. The displayed result has unmeasured
scale. The browser checks the PLY bytes against the report before attaching it;
the same check applies to a locally imported PLY/report pair. A renamed matching
PLY is acceptable; an unrelated cloud is not.

The public example is a visual subset, not a portable native job. Its retained
receipt refers to depth arrays and private camera rasters which are not included
in that subset. See the [example attribution and contents](../brainsnn-r3f-app/public/world/examples/depth-anything3/README.md).

## Reviewed source and model pins

The adapter requires a clean checkout of the [official source at
`3d835ec1a5802d64a8b8b15f817a1ab54809bfe4`](https://github.com/ByteDance-Seed/Depth-Anything-3/tree/3d835ec1a5802d64a8b8b15f817a1ab54809bfe4).
That source publishes an [Apache-2.0 license](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/3d835ec1a5802d64a8b8b15f817a1ab54809bfe4/LICENSE).
The [upstream model table](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/3d835ec1a5802d64a8b8b15f817a1ab54809bfe4/README.md#-model-cards)
lists Small and Base as Apache 2.0, with relative depth and pose estimation but no
metric-depth, Gaussian or sky-segmentation head. BrainSNN accepts only those two
pinned checkpoints in this adapter.

| Model | Pinned model revision | Weights bytes | Checkpoint license | Execution qualified here |
|---|---|---:|---|---|
| [DA3-SMALL](https://huggingface.co/depth-anything/DA3-SMALL/tree/e08cab65ca0ec38e7826075418411ab90cab4da3) | `e08cab65ca0ec38e7826075418411ab90cab4da3` | 137,248,940 | Apache-2.0 | CPU |
| [DA3-BASE](https://huggingface.co/depth-anything/DA3-BASE/tree/f4a6c9b3c95e41c82048423d3493a81ec3fa810e) | `f4a6c9b3c95e41c82048423d3493a81ec3fa810e` | 541,518,028 | Apache-2.0 | Not yet executed |

Both `config.json` and `model.safetensors` are verified by exact size and SHA-256
against constants in [`depth_anything3.py`](../robotics/world_worker/depth_anything3.py).
The code does not silently substitute Large, Giant, Nested, Metric or Gaussian
checkpoints. Their interfaces, capabilities and licenses are separate.

## Provision an isolated runtime

Run these examples from the BrainSNN repository root, replacing the absolute
installation paths with operator-owned locations. Provisioning is the networked
step; inference and qualification use local files with network access denied in
the model process.

The qualified CPU environment uses Python 3.12, PyTorch 2.5.1 and torchvision
0.20.1. Keep it separate from the API server environment and other model runtimes.

```bash
python3.12 -m venv /absolute/path/to/da3-venv
/absolute/path/to/da3-venv/bin/python -m pip install \
  torch==2.5.1 torchvision==0.20.1 \
  --index-url https://download.pytorch.org/whl/cpu
/absolute/path/to/da3-venv/bin/python -m pip install \
  -r robotics/world_worker/requirements-da3.txt

git clone https://github.com/ByteDance-Seed/Depth-Anything-3.git \
  /absolute/path/to/Depth-Anything-3
git -C /absolute/path/to/Depth-Anything-3 checkout \
  3d835ec1a5802d64a8b8b15f817a1ab54809bfe4
```

The adapter imports the checked-out source directly. An editable upstream
installation and its broad optional training/Gaussian dependency set are not
required. For video input, `ffmpeg` and `ffprobe` must also be on `PATH`.

Download the exact Small model once:

```bash
/absolute/path/to/da3-venv/bin/python - <<'PY'
from huggingface_hub import hf_hub_download
for filename in ('config.json', 'model.safetensors'):
    hf_hub_download(
        repo_id='depth-anything/DA3-SMALL',
        revision='e08cab65ca0ec38e7826075418411ab90cab4da3',
        filename=filename,
        local_dir='/absolute/path/to/DA3-SMALL',
    )
PY
```

For Base, use its repository and revision from the table and a separate model
directory; select `--model base` consistently. Small's execution receipt does
not qualify Base. For CUDA or GB10, first install device-compatible PyTorch
wheels in a separate environment and qualify that exact host. `--device cuda`
fails when CUDA is unavailable; it does not switch to CPU automatically.

### Check installed files before inference

```bash
/absolute/path/to/da3-venv/bin/python - <<'PY'
from pathlib import Path
from robotics.world_worker.depth_anything3 import preflight
print(preflight(
    Path('/absolute/path/to/Depth-Anything-3'),
    Path('/absolute/path/to/DA3-SMALL'),
    'small',
))
PY
```

Preflight checks source cleanliness and identity, model/config sizes and hashes.
It does not establish that inference runs on the selected device.

### Execute and verify the native path

Use a fresh destination. The qualifier takes the two original SOH photographs
from the pinned source checkout; it does not download photos or weights.

```bash
/absolute/path/to/da3-venv/bin/python scripts/world-depth-anything3/qualify.py \
  --source-dir /absolute/path/to/Depth-Anything-3 \
  --model-dir /absolute/path/to/DA3-SMALL \
  --model small --device cpu --process-res 252 \
  --out /absolute/path/to/qualification/da3-small-cpu-01
```

The qualifier records actual execution, source/model pins, adapter SHA-256,
dependency versions, observed autocast settings, timings and artifact hashes in
`execution.json`. It validates the complete private camera ledger against its
files. A successful run establishes execution and artifact interoperability;
it has no independently measured scene truth.

The default processing budget is 252 pixels on the longest side. Supported
resolutions are multiples of 14 from 112 through 504. The native view budget is
2–12; a larger supplied prepared set fails instead of being silently truncated.
The Python interface exposes a bounded preview budget, up to 200,000 points;
the default is 100,000. Original photographs are limited to 64 MiB each and
videos to 2 GiB. Prepared rasters have separate byte and pixel limits.

## Configure a private processing worker

The DA3 entries in [`adapters.example.json`](../robotics/world_worker/adapters.example.json)
and [`adapters.gb10.json`](../robotics/world_worker/adapters.gb10.json) are
**disabled by default**. On a qualified host, replace their interpreter, adapter,
source and model paths with the installed absolute paths. Keep the virtual
environment's `bin/python` path; resolving its symlink to the base interpreter
would select the wrong installed packages. Enable only the DA3 entry after its
local execution succeeds, then grant `depth-anything-3` to the intended private
tenant in the worker's existing engine allowlist.

The trusted command selects `small` or `base`, CPU or CUDA, and the processing
resolution. Uploaded inputs cannot choose executable paths, arbitrary checkpoints
or new commands. The existing worker requires authenticated uploads, job consent,
an explicit start and signed downloads. DA3 is not added to public visitor grants.
The browser lists it only when the connected worker reports it available.

The native adapter accepts either 2–12 image inputs or one video. Its video path
uses the existing bounded FFmpeg frame preparation; resampled frame indices are
not original source timestamps. Missing original PTS remain missing. For an
experiment that needs exact selected original PTS and the same input frames for
both methods, use the comparison harness below.

To qualify the actual private HTTP path, install the worker/test dependencies
in the test interpreter and point it at the separate native interpreter:

```bash
python -m pip install -r robotics/world_worker/requirements.txt \
  pytest==9.1.1 httpx==0.28.1 numpy==1.26.4 Pillow==13.0.0

WORLD_DA3_SOURCE=/absolute/path/to/Depth-Anything-3 \
WORLD_DA3_MODEL_DIR=/absolute/path/to/DA3-SMALL \
WORLD_DA3_PYTHON=/absolute/path/to/da3-venv/bin/python \
python -m pytest tests/world/test_da3_worker.py -q
```

This runs a numeric transport fixture and actual Small inference through HTTP
uploads, a native subprocess, artifact publication and all five signed downloads.
It verifies tenant isolation, exact bytes/hashes, the camera ledger and NPZ reads
with `allow_pickle=False`. Without source/model environment variables, the actual
model test skips explicitly; the transport fixture is not reported as inference.
The `WORLD_DA3_SOURCE` variable above configures the test, while the trusted
adapter command passes `--source-dir` directly.

## Native outputs and coordinate conventions

Each successful native job publishes five artifacts. `manifest.json` is the
worker publication manifest and is not a sixth downloadable result.

| Artifact | Contents and interpretation |
|---|---|
| `reconstruction.ply` | Coloured point preview after model-confidence and cross-view screens; right-handed Y-up, arbitrary scale. |
| `reconstruction.json` | Model/source pins, input hashes, preparation transforms, camera views, per-view counts, settings, timing scope and exact cloud/depth-array bindings. |
| `cameras.json` | `brainsnn.comparison-cameras.v1`; OpenCV world-to-camera poses, processed-raster pinhole calibration, prepared-image hashes and pixel transforms. |
| `camera-frames.json` | Existing source-bound camera ledger; maps the Y-up cloud world into OpenCV cameras and references retained private rasters and prepared frames. |
| `depth-predictions.npz` | Numeric `depth`, `confidence`, `rgb`, `extrinsics`, `intrinsics`, `sky` and `supporting_views` arrays. Read with `allow_pickle=False`. |

The private job also retains unchanged prepared input bytes and the processed
camera rasters under `da3-inputs/` and `da3-frames/`. Retain the complete job
directory when a downstream camera-ledger consumer needs those files. Downloading
the five public artifacts alone does not include those private raster files.

Depth is **camera optical-axis Z**, not Euclidean distance along a ray. Camera
coordinates use X right, Y down, Z forward. In `cameras.json` and the NPZ,
`extrinsics` are OpenCV world-to-camera transforms. To produce the viewer's
right-handed Y-up cloud, the adapter maps world points `[X, Y, Z]` to
`[X, -Y, -Z]`. The camera ledger applies the corresponding world-frame change;
its camera axes remain OpenCV. `camera_to_world_y_up` in the reconstruction
receipt additionally converts the camera basis for the existing viewer.

The upstream pixel preprocessing performs bounded resize, patch-grid rounding
and a common centre crop. The adapter records exact pixel-centre affine
transforms and checks returned RGB order/geometry against the prepared inputs.
It does not assume that processed pixels still use the original calibration.

Small and Base have **no sky head**. The all-false `sky` array is the explicit
absence of a predicted sky mask, not successful sky segmentation. They also
have no metric-depth or Gaussian head in this integration. No Gaussian splats,
textured mesh, measured scale or unseen-surface completion is produced here.

### Meaning of the filtering counts

For each view, the receipt records predicted pixels, eligible finite positive
depth pixels, points above the chosen confidence percentile, points with
cross-view support, and points retained in the bounded preview. The default
percentile is 40. Equal scores at the cutoff can retain more than 60% of eligible
points; confidence is a model score, not a calibrated probability.

A retained point needs support from at least one other displaced camera by
default, with at most 5% relative optical-axis depth discrepancy and one pixel
of round-trip reprojection discrepancy. Invalid, occluded, outside-raster or
low-confidence targets provide no support. Preview sampling occurs after those
checks and is recorded separately. Fewer than 30 consistent points fails the
job without substitute geometry.

These are checks of predictions against other predictions. Shared model errors
can pass them. Point count, pose count, confidence and internal agreement do not
establish independent depth accuracy, metric dimensions, collision clearance,
whole-room completeness or physical robot readiness.

## Compare with COLMAP on the same capture

Prepare once, annotate independent physical references before seeing model
results, and run the selected arms in fresh processes. A paired case uses 3–12
frames because the existing comparison preparation requires at least three.

```bash
/absolute/path/to/da3-venv/bin/python -m robotics.world_worker.reconstruction_comparison prepare \
  --video /absolute/path/to/walkthrough.mp4 --frames 12 \
  --out /absolute/path/to/comparison/case

/absolute/path/to/da3-venv/bin/python -m robotics.world_worker.reconstruction_comparison run \
  --case /absolute/path/to/comparison/case \
  --out /absolute/path/to/comparison/run-01 \
  --engines colmap depth-anything-3 \
  --da3-source /absolute/path/to/Depth-Anything-3 \
  --da3-model-dir /absolute/path/to/DA3-SMALL \
  --da3-model small --da3-device cpu --da3-process-res 252 \
  --annotations /absolute/path/to/comparison/case/annotations.json
```

Use the existing annotation worksheet to create `annotations.json`; omit that
argument for execution-only testing when no independent measurements exist.
The DA3 arm receives the shared JPEGs and provenance, not known camera poses,
calibration distances or held-out references. The same single calibration span
sets scale in the landmark scorer; held-out distances never fit poses or scale.
Raw Small/Base output remains arbitrary-scale. No known-camera conditioning path
is enabled by this adapter, even though upstream DA3 exposes that capability.

Keep failures and missing views in the report. Repeat trials with rotated engine
order before quoting timing differences. A successful run or a passing narrow
dimension/timing screen does not automatically replace the production engine.
See [comparison scope and acceptance](world-reconstruction-comparison.md) for
coverage, withheld readings, internal turn checks and remaining geometry review.

## Executed evidence for this implementation

The [final Small CPU receipt](evidence/da3-native-cpu-2026-12-10.json) records two
official SOH photographs, **2/2 predicted cameras**, **14,736 preview points**
from **70,560 predicted pixels**, and four PyTorch CPU threads. The measured
operation took **9.445 seconds**, including preparation, model execution,
filtering and artifact verification, but excluding CLI startup and receipt
serialization. Its **5.242-second model stage** includes checkpoint snapshot,
strict load, preprocessing and inference; imports, filtering and export are
outside that stage. The observed CPU autocast dtype was `torch.float16`.

The adapter SHA-256 recorded for that run is
`17a9d5b6d02b13cc02402b25d196f2c110da6f32cd243c7f47af8be99d7d1fde`.
The public recorded example preserves the resulting PLY and reconstruction
receipt bytes. These observations establish an executed Small CPU path, not a
physical accuracy result or production-worker deployment.

The separate [paired execution receipt](evidence/da3-paired-comparison-2026-12-10.json)
retains three fixed frames from the official robot clip. DA3 Small completed
with **42,261 points and 3/3 predicted poses**; CPU COLMAP failed to find an initial
image pair. The DA3 turn check remained unavailable because both pairs were
planar or turning on the spot. No independent reference measurements accompanied
the clip, so this establishes neither an accuracy advantage nor a speedup.

The private HTTP integration test additionally executed the real Small model and
downloaded all five artifacts through signed URLs. Browser checks exercise the
recorded example, its filtering report, camera controls and stale-load handling;
they do not run inference in the browser. The dedicated
[`world-depth-anything3.yml`](../.github/workflows/world-depth-anything3.yml)
workflow repeats pinned Small CPU execution and these contracts. Actual CUDA,
GB10, Base, measured-room, live private-worker and physical multi-camera
qualification remain separate evidence gates.
