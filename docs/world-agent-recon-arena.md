# AgentReconArena bridge

The local bridge stages an input-only camera/photo workspace, checks the published
run-log accounting format, computes a separate geometric diagnostic, and packages
a validated static GLB with its supplied log. It performs these operations on
existing authorized local files. It does not fetch benchmark data, accept terms,
invoke a reconstruction model, or submit anything to the arena.

**No official AgentReconArena evaluation has been run.** Local software checks,
sampled geometry diagnostics and structural scene checks remain separate from
the benchmark's official scores and from dimensional inspection accuracy.

## Verified upstream identity and availability

Checked on **2026-12-10**. The machine-readable audit is
[`protocol.json`](../scripts/world-agent-recon-arena/protocol.json).

| Source | Verified observation |
| --- | --- |
| [Paper, arXiv 2612.15179v1](https://arxiv.org/abs/2612.15179v1) | *AgentReconArena: Benchmarking VLM Agents on 3D Reconstruction*, Haoxuan Li and colleagues, submitted December 9, 2026. |
| [Official project](https://agentreconarena.github.io/paper/) | Evaluation code and the arena are marked coming soon. No evaluation-code revision or code license was established. The website-template license is not a license for benchmark code or data. |
| [Official dataset card](https://huggingface.co/datasets/lihcxr/AgentReconArena) | The 20-scene input release is gated. The observed repository revision is `fae5cbbddfe37688e82ad461817d0168be2cb711`. Unauthenticated file access returned 401. No restricted files were downloaded. |
| [Dataset terms](https://huggingface.co/datasets/lihcxr/AgentReconArena#terms-of-use) | Use is limited to noncommercial research and benchmark evaluation, excludes training/tuning, restricts sharing and redistribution, and requires citation. [ScanNet++ terms](https://scannetpp.mlsg.cit.tum.de/scannetpp/static/scannetpp-terms-of-use.pdf) also apply. This tool cannot establish the operator's rights. |
| [Public submission guide](https://agentreconarena.github.io/submit/) | The documented outputs are `scene.blend` or `scene.glb`, grouped physical objects, and an `arena_vlm_log/v1` run log. Submission is marked coming soon. |

The source check is dated evidence, not an automatic assertion about a later
upstream release. Update the audit against the official sources before adopting
new schemas, evaluation code or licenses.

The [paper's metrics](https://arxiv.org/html/2612.15179v1#S3.SS3) separate geometry,
object matching, layout, visual fidelity and physical stability. Geometry uses
a strict 5 cm nearest-neighbor threshold on uniformly sampled surfaces, after
cropping both sides to the input-visible, laser-observed region. The other
aspects depend on annotated objects, learned image features and the specified
simulation. The overall result averages all five. A 5 cm scene-reconstruction
score cannot establish millimetre-scale dimensional accuracy.

## Reuse of existing BrainSNN machinery

The implementation is [`bridge.py`](../scripts/world-agent-recon-arena/bridge.py).
It reuses the strict JSON, canonical hashing and local-file routines in
`robotics/world_worker/reconstruction_comparison.py`, the nearest-neighbor
kernel in `benchmark_eth3d.py`, and the actual GLB triangle decoder in
`mesh_views.py` / `demo_replay.py`. It does not replace the existing
[reconstruction comparison](world-reconstruction-comparison.md) or its physical
reference checks. Reusing the ETH3D numerical kernel does not load ETH3D data or
turn this diagnostic into the ETH3D evaluation.

Run from the repository root with Python 3.12 and NumPy/Pillow. SciPy supports
larger point sets; without it, the diagnostic permits only a bounded NumPy
nearest-neighbor calculation. GLB packaging uses the existing
`trimesh==4.9.0` pin from `robotics/world_worker/requirements-demo.txt`.

```bash
python scripts/world-agent-recon-arena/bridge.py status
python -m pytest -q tests/world/test_agent_recon_arena.py
```

## 1. Stage a source-bound, input-only workspace

The public documentation currently describes two camera forms: the dataset card
uses camera-to-world `c2w`, while the submission guide describes world-to-camera
`R` and `t`. Both describe OpenCV camera axes, metres and a Z-up world. The local
bridge therefore consumes an **explicit normalized BrainSNN manifest**; it does
not guess the inaccessible release's full JSON layout or claim that this native
format is the upstream `cameras.json` format.

Prepare `source.json` beside the referenced local images. This example shows
the complete shape; substitute the actual calibration, pose, dimensions,
provenance and split. These numbers are an authored format illustration.

```json
{
  "schema": "brainsnn.agent-recon-source.v1",
  "sceneId": "scene_01",
  "dataset": {
    "name": "operator-supplied scene",
    "revision": "immutable source revision or capture identifier",
    "license": "actual applicable license or permission",
    "provenance": "actual capture and calibration provenance"
  },
  "coordinateFrame": {
    "units": "m",
    "worldUp": "+z",
    "cameraAxes": "opencv",
    "poseConvention": "camera-to-world"
  },
  "views": [
    {
      "id": "input-a",
      "split": "input",
      "image": "photos/input-a.png",
      "camera": {
        "model": "PINHOLE", "width": 640, "height": 480,
        "fx": 500, "fy": 500, "cx": 320, "cy": 240
      },
      "c2w": [[1,0,0,0], [0,1,0,0], [0,0,1,0], [0,0,0,1]]
    },
    {
      "id": "holdout-b",
      "split": "evaluation",
      "image": "photos/holdout-b.png",
      "camera": {
        "model": "PINHOLE", "width": 640, "height": 480,
        "fx": 500, "fy": 500, "cx": 320, "cy": 240
      },
      "c2w": [[1,0,0,1], [0,1,0,0], [0,0,1,0], [0,0,0,1]]
    }
  ]
}
```

For `OPENCV_FISHEYE`, also provide `k1`, `k2`, `k3`, `k4` in each camera. The
bridge preserves the stored raster and these coefficients; it does not silently
undistort or resize images. For `world-to-camera`, replace each `c2w` with the
3×3 `R` and length-three `t`; the conversion is `R.T` and `-R.T @ t`.

```bash
python scripts/world-agent-recon-arena/bridge.py stage \
  --manifest /absolute/work/private/source.json \
  --out /absolute/work/agent-input \
  --audit /absolute/work/private/split-audit.json
```

The output directory must be new. It contains only the selected input images,
normalized native `cameras.json`, and `input-manifest.json`. The split audit must
be outside this directory. The bridge verifies source and copied bytes, actual
raster dimensions, rigid poses, explicit units/axes, unique paths/IDs, and absence
of identical photo bytes across the two splits. It rejects path escapes and
symlinked source paths, including symlinked parent directories. Unlisted files
are never copied. A failed staging operation removes its own partial directory.
Image validation and receipts use the same bounded byte snapshots. Replacing
a photo between validation and copying cannot bind new pixels to old dimensions.

For hidden official evaluation views, the authorized source manifest can contain
only input views. Zero local holdouts means no local holdout evaluation was
established. File staging is not operating-system access control: run the
reconstructor in a sandbox that mounts only `agent-input`, with the source
manifest, split audit, reference scan and evaluation photos unavailable to it.
`inputUseAttested` and `dataRightsVerified` remain false.

## 2. Review supplied run logs without inventing cost

```bash
python scripts/world-agent-recon-arena/bridge.py log \
  --log /absolute/work/candidate/log.jsonl \
  --scene scene_01 \
  --out /absolute/work/log-review.json
```

The inspector implements the public guide's permitted cost-only log subset. It
validates a run header, chronological UTC timestamps with milliseconds,
nonnegative intervals, unique IDs when supplied, token categories, and optional
tool-to-call references. A non-agentic record must be the only activity after
its header and must retain its reported hardware and run seconds.

Successful model calls contribute tokens. Their intervals, all tool intervals,
and non-limit harness intervals contribute to the union of counted time;
overlaps count once. Failed/aborted calls and rate/usage-limit waits remain
visible in record counts but do not enter that guide-defined duration. The
report also retains the overall observed elapsed interval separately. Reasoning
tokens are already included in output tokens and are not added a second time.

Unknown provider counts stay `null`. Reported subtotals and missing-count counts
are retained, so partial usage cannot masquerade as a complete total. Price
stays `null` because this bridge has no dated provider-price evidence. Reported
hardware and run time are supplied-log evidence, not measurements made by the
inspector. The log's bytes and SHA-256 bind the review to its source.

The command reads only the log file the operator supplies. It does not inspect
ChatGPT sessions, collect hidden reasoning, manufacture transcripts, or certify
that the submitted log includes every request. `fullTraceVerified` stays false.

## 3. Compute an independently labeled geometry diagnostic

The local calculation is actual bidirectional nearest-neighbor precision,
recall and F-score at **strictly less than 0.05 m**. It uses metric points already
in the same coordinate frame, with one explicit boolean observable-region mask
per array. It performs no similarity fit, ICP, recentering or scale correction.

Place a geometry manifest at the work-directory root, with all paths relative
to that file. For example:

```json
{
  "schema": "brainsnn.agent-recon-geometry.v1",
  "sceneId": "scene_01",
  "units": "m",
  "alignment": "none",
  "coordinateFrame": "scene-01-z-up",
  "inputManifest": "agent-input/input-manifest.json",
  "inputSha256": "<inputSha256 from the staged input manifest>",
  "observableRegion": {
    "path": "evaluation/region.json",
    "sha256": "<SHA-256 of region.json file bytes>"
  },
  "reference": {
    "points": "evaluation/reference.npy",
    "observableMask": "evaluation/reference-mask.npy"
  },
  "candidate": {
    "points": "candidate/surface.npy",
    "observableMask": "candidate/observed-mask.npy"
  }
}
```

Each point file is a finite numeric `N×3` NPY array, with at most 200,000 points.
Each mask is an NPY boolean array of length `N`. Pickled and compressed arrays are
not accepted. `region.json` must retain the same `sceneId`, `inputSha256` and
`coordinateFrame`, with the producer's additional visibility provenance. Keep
that independent region fixed across candidates. The bridge checks the region's
digest and revalidates the staged images/cameras before scoring.

NPY headers are bounded before decoding, and arrays are loaded from the exact
byte snapshots whose digests appear in the report. They are not scored through
mutable memory maps. Source dependencies are checked again immediately before
atomic report publication.

```bash
python scripts/world-agent-recon-arena/bridge.py geometry \
  --manifest /absolute/work/geometry.json \
  --out /absolute/work/geometry-review.json
```

Both point sets are cropped. An empty observed reconstruction gets a zero
diagnostic score; an empty observed reference is unavailable and raises an
error. Distance percentiles, point counts and all consumed file hashes accompany
the result. `diagnosticWallSeconds` measures this local calculation;
`reconstructionWallSeconds` and `apiCostUsd` remain unknown.

This utility does not implement upstream surface sampling or infer the official
observable region. Mask correctness and sampling density remain unverified.
`localGeometry` is therefore separate from `officialScores`, whose geometry,
object matching, layout, visual fidelity, physical stability and overall entries
all remain `null`. Missing aspects never become zero scores or a partial overall
average. Object names and GLB grouping do not substitute for object matching;
pixel error does not substitute for learned appearance metrics; geometric
support does not substitute for the prescribed physical simulation.

## 4. Validate and package a local GLB submission

The supported native subset is a self-contained static triangle GLB, at most
50 MiB and 200,000 transformed triangles, using the existing mesh validator.
External/URI-based resources, required extensions, animation, skinning, sparse
accessors and unsupported node/geometry extensions are rejected. This is a
bounded local subset of possible upstream submissions.

Create a native bundle manifest beside the staged input directory and candidate
files. Each declared physical object is a mesh node or an empty parent whose
descendants contain its parts. Use actual GLB node indices:

```json
{
  "schema": "brainsnn.agent-recon-bundle.v1",
  "sceneId": "scene_01",
  "inputManifest": "agent-input/input-manifest.json",
  "inputSha256": "<inputSha256 from the staged input manifest>",
  "scene": "candidate/scene.glb",
  "log": "candidate/log.jsonl",
  "method": {
    "name": "actual method name",
    "revision": "<full lowercase Git commit or source SHA-256>"
  },
  "frameProvenance": "Actual method used to preserve the supplied metric camera/world frame.",
  "objects": [
    {"id": "room-structure", "rootNode": 0},
    {"id": "table", "rootNode": 1}
  ]
}
```

```bash
python scripts/world-agent-recon-arena/bridge.py bundle \
  --manifest /absolute/work/bundle.json \
  --out /absolute/work/submission.zip \
  --report /absolute/work/bundle-review.json
```

The bridge decodes actual triangles and checks one scene, an acyclic node tree,
named nonempty disjoint object groups, coverage of every mesh part, and explicit
materials. Multiple parts must have an empty parent. It validates the supplied
log for the same scene. Referenced `blobs/<sha256>.<ext>` images must match their
file-byte digests; path escapes and symlinks are rejected.
Blob images must also decode with a format matching their filename extension.
Their references come from the exact same log bytes used for the cost review.

The ZIP contains only `<sceneId>/scene.glb`, `log.jsonl`, and individually
referenced image blobs. There is no recursive directory copy. Logs can include
source-image blobs, so their data terms continue to apply. Hash verification
does not establish whether a supplied log contains only permitted input views.
The output must be new and outside the agent input directory. The report binds
the archive and every member to its bytes and retains the method revision.
JSON and ZIP outputs are prepared in temporary files and published atomically
without overwriting an existing destination.

Structural grouping establishes separate declared groups, not correct physical
object identity. This command does not establish Blender 5.2 import, the imported
world frame, lighting or Cycles rendering. `.blend` files are deliberately
rejected here because their dependencies and scene behavior require a native
Blender 5.2 audit. No ZIP is uploaded and no leaderboard eligibility is asserted.

## Qualification performed

The authored regressions cover split leakage, exact source bytes, bad and mixed
camera conventions, changing inputs, strict distance boundaries, both visibility
masks, empty evidence, unavailable official metrics, parallel-time unions,
unknown usage, token double-counting, static GLB decoding, overlapping/missing
object groups, bad graph structure, external resources, blob hash/path checks,
refused Blender claims and output overwrite protection.

These fixtures exercise actual numerical and packaging paths. They are created
by the tests, not recovered real scenes or official benchmark examples. No
ScanNet++/AgentReconArena data, pretrained weights or paid API calls are required.
A public point cloud without the corresponding posed inputs, held-out images,
observable-region evidence and annotations would not supply a scientifically
equivalent five-aspect evaluation, so no unrelated sample is presented as one.
