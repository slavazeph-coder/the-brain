# Native multi-camera validation — December 9, 2026

PR #399 supplies the native processing path and its qualification tooling. This record separates execution evidence from capability claims. The owner requested completion and merge; software is released after the final commit's repository checks pass.

## Executed locally

| Check | Evidence | Scope |
|---|---|---|
| Native CPU regressions | `python -m unittest discover -s tests/world -p 'native_*_test.py' -v`: 37 core tests; two optional Grace integration tests require its pinned source | Real codecs, native ArUco/PnP, LiDAR proximity, texture visibility, GLB export, evidence/report reproduction and transport/error paths; authored inputs |
| Browser evidence contracts | `node --test tests/world/multiview-evidence.test.mjs`: 7 passed | Triangulation, holdout, timing, missing observations, mask IoU and point colors |
| SAM 2.1 tiny | Real official checkpoint on CPU; two frames, nonempty masks in both; 18.70 seconds for the final measured run | Automatic proposals and native video propagation on an authored pan of the upstream truck photograph; no captured-video accuracy or throughput claim |
| RTMW medium | Official weights strictly loaded; 133 finite keypoints on each of two frames; 13.16 seconds for the measured run | Actual MMPose inference on an authored figure drawing; execution check, no human-pose accuracy claim |
| Actual Grace server protocol | Two integration tests passed against pinned, unmodified Grace Omni source | Real bootstrap/session/turn/end and failure cleanup; explicitly mocked local language-model response, no live Nemotron inference |
| Workflow syntax | Both native-related YAML files parse; dependency installation from binary wheels succeeds on Python 3.12 | Fixes a colon in an unquoted `run` value that had prevented GitHub from creating these workflows |

SAM smoke used `torch==2.5.1+cpu`, `SAM-2==1.0`, upstream commit `2b90b9f5ceec907a1c18123530e92e794ad901a4`, and checkpoint SHA-256 `7402e0d864fa82708a20fbd15bc84245c2f26dff0eb43a4b5b93452deb34be69`. Its final output receipt SHA-256 is `c363f5c225ca79b9d64c251460e5784da0cb7323fb75fe6d94e6fd15e615d31e`. The optional CUDA connected-component postprocessing extension was unavailable on CPU. No weights or source images are redistributed here.

The rerunnable `scripts/world_native_model_smoke.py` takes an operator-supplied reviewed image or an explicitly authored figure and local weights. Its separate SAM run also produced two nonempty masks; both model runs and their exact source/checkpoint/runtime hashes are in the [model execution record](evidence/native-model-smoke-2026-12-09.json). Use the [tested model environments](world-native-model-environments.md): SAM and RTMW need different compatible Torch stacks. The [Grace protocol record](evidence/native-grace-protocol-2026-12-09.json) pins the actual server revision and preserves its mocked-model boundary. These runs are component execution checks, not field benchmarks.

## Release fixes

- Both native workflows use a YAML block scalar for the binary-only pip install and discover every `native_*_test.py` suite.
- RTMW checks the constructed head and dataset metadata, then strictly loads checkpoint keys. It explicitly transfers device tensors to CPU and records resolved configuration and source digests.
- SAM records timestamps, bounded proposal settings and checkpoint identity, validates propagated object mappings/logits, and always releases predictor state after a propagation error.
- Texture fusion gates every contributing bilinear sample by depth and mask. Unknown texels remain transparent; malformed cameras, negative frame indices and soft masks are rejected.
- Array headers and decompressed budgets are inspected before expanding geometry. GLB export rejects zero-area faces, oversized PNGs, changed topology and inputs changed after fusion.
- Qualification re-decodes the source video, rebuilds spatial evidence from native receipts and reproduces the exact browser report. Rehashed edited reports and frames are rejected. Every camera and reference time has its own coverage requirements.
- Assembly calculates permitted sampled-frame count before stride, keeping eight-camera recordings within the browser's 24,000-observation limit. The regression runs the actual JavaScript reconstruction on a 180-frame input.
- Grace closes transient sessions on success and failure. Agent output stays a review draft. Nemotron responses must finish normally and cannot contain tool calls.

## Evidence still required for field claims

A passing software suite does not establish the following:

1. A matched, authorized recording bundle with at least three cameras, registered LiDAR, surveyed fit/holdout targets, intrinsics, clock offsets and independent mask/2D/3D/texture references. Existing public single-sensor samples are different scenes and cannot form this rig.
2. Relevant GPU qualification and throughput. Actual SAM 2.1 and RTMW learned inference ran on CPU; no NVIDIA GPU is exposed in this workspace.
3. Photorealistic novel-view quality. The implementation produces observed RGB-D atlases on supplied time-varying geometry; no learned deformation or measured perceptual quality is asserted.
4. A real configured Nemotron model endpoint and Grace's intended deployed runtime. Transport fixtures do not establish live model service behavior.

The evaluator retains `modelExecutionVerified: false`, `realSourceIndependentlyAuthenticated: false`, `fieldSafetyCertified: false` and `reviewRequired: true`, even when numeric thresholds pass. This prevents an authored fixture or operator declaration from becoming a field certificate.

## Texture replay integrity update

The texture qualifier previously checked candidate hashes and scores without reproducing the atlas from its claimed RGB-D inputs. Its view-list check also accepted an empty list, and image hashes alone did not identify a frame's timestamp when static frames had identical bytes. These gaps are closed by `brainsnn.native-texture.v2` receipts and native replay before scoring.

Each v2 receipt retains geometry, calibration, capture, frame index, depth, mask and effective fusion parameters. Qualification binds the capture and calibration to the independently enumerated source cameras, checks source/holdout frame times, then regenerates exact atlas and view-count bytes and contribution metadata. Two to eight distinct cameras must each contribute visible texels. The sequence container remains v1 but identifies per-frame v2 receipts; older texture receipts cannot qualify without regeneration. Independent texture reference rows now require an explicit `frameIndex`.

Executed with the pinned core CPU dependencies: **50 native tests discovered, 48 passed, 2 optional Grace integration tests skipped** because this workspace did not supply the pinned Grace source checkout. This includes 20 qualification tests. New regressions cover an empty/single/duplicate/excess view list, a noncontributing camera, rehashed edits to the atlas/counts/geometry/depth/mask, calibration/capture substitution, wrong timestamps despite identical image hashes, legacy-v1 rejection, and a real two-frame GLB sequence whose nested receipts qualify through replay. The fixture uses authored calibration, geometry and annotations; actual codecs, native texture fusion and exact spatial/texture reproduction execute. No new field/model-service qualification is claimed.

## Post-merge website verification — December 10, 2026

PR #399 is retained in main `bbd006651ebdb0905b4615bd649390c128d31262`,
which also merges PR #401's appearance repair and reproducible native texture
qualification. All five push workflows on that revision succeeded, including
[the app release gate](https://github.com/slavazeph-coder/the-brain/actions/runs/48458508579).
The separate [deployment verification](https://github.com/slavazeph-coder/the-brain/actions/runs/48465391629)
matched the public assets to that exact revision and passed 18 of 18 live
browser checks. An independent fresh comparison matched nine selected live
assets, and the multi-view workbench was observed loaded inside the Workspace.

This closes website deployment verification for that revision. It does not
close the field-data, physical calibration, photorealistic novel-view or live
model-service gates above. The owner's new reference is assessed in
[Layer Explode fit](world-layer-explode-fit.md); generated image completion
cannot substitute for independent field observations.

## Follow-up qualifier corrections — December 10, 2026

The qualification CLI now parses and hashes one bounded snapshot of the exact
manifest bytes. It rechecks the original path after source/atlas replay and
before publishing the receipt. A manifest replaced during evaluation cannot
produce a receipt claiming that the newer file was evaluated. Whitespace and
UTF-8 bytes remain part of the input identity.

RTMW scores are retained as finite raw model responses. The pinned upstream
[RTMW head](https://github.com/open-mmlab/mmpose/blob/5408bc76f5b848cf925a0d1857899011d8c5b497/mmpose/models/heads/coord_cls_heads/rtmw_head.py)
decodes its linear outputs through
[SimCCLabel](https://github.com/open-mmlab/mmpose/blob/5408bc76f5b848cf925a0d1857899011d8c5b497/mmpose/codecs/simcc_label.py)
and `get_simcc_maximum` without softmax. These values are not constrained to
probabilities between zero and one. The qualifier's former range check could
reject a valid native receipt; it now accepts finite responses while retaining
the predeclared pose-score and spatial-coverage gates. No score is clipped or
normalized. NaN and positive/negative infinity are still rejected.

Five new regressions cover exact manifest identity, replacement during replay,
bounded reading, raw RTMW scores above one/negative scores, and nonfinite score
rejection. They exercise failure to publish changed-input receipts and failure
of low-score pose/world gates, rather than relaxing qualification thresholds.

The complete native CPU suite discovered 55 tests: **53 passed, 2 optional
Grace-source integration tests skipped**. The complete qualification file's
25 tests and all 7 multi-view JavaScript contracts passed. These checks do not
rerun learned-model inference or supply missing field/model-service evidence.

## Primary implementation references

- [Meta SAM 2.1 implementation and checkpoints](https://github.com/facebookresearch/sam2)
- [OpenMMLab RTMW config](https://github.com/open-mmlab/mmpose/blob/main/configs/wholebody_2d_keypoint/rtmpose/cocktail14/rtmw-x_8xb320-270e_cocktail14-384x288.py)
- [NVIDIA NIM chat-completions API](https://docs.nvidia.com/nim/large-language-models/reference/api-reference)
- [Grace Omni server protocol](https://github.com/XioAISolutions/grace-omni/blob/main/server.mjs)
- [glTF 2.0 specification](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html)
