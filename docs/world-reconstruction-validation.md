# World reconstruction validation — 19 October 2026

CPU sparse reconstruction and dense MapAnything GPU reconstruction have executed
on real photographs. GPU qualification covers one, three and eleven photographs,
plus a photograph-sequence MP4, on an idle GB10.
Neither result qualifies a metric collision map, robot policy, or public GPU service.

## Executed CPU reconstruction

Environment: macOS ARM64, Python 3.13.12, PyCOLMAP 4.2.1, NumPy 2.5.4,
Pillow 12.1.0. Dependencies are pinned in
`robotics/world_worker/requirements-colmap.txt`; worker dependencies remain separate.

Inputs: the eleven `Fountain/images/0000.png`–`0010.png` photographs in the
[ETH Strecha Fountain archive](https://cvg-data.inf.ethz.ch/local-feature-evaluation-schoenberger2017/Strecha-Fountain.zip),
also used by the [official PyCOLMAP example](https://github.com/colmap/pycolmap/blob/master/example.py).
Archive SHA256: `e2bd4f87caec2f7d354e3e09b06c397b4194ed1cb09da029bcbe680dab9c972d`.
The archive's redistribution/commercial-use terms have not been established here;
the capture and resulting scene are private validation inputs, not distributed
product samples. COLMAP itself is BSD licensed; its
[license explicitly distinguishes dependency licenses](https://github.com/colmap/colmap/blob/main/LICENSE).

| Actual local run | Views accepted / registered | Points | Mean reprojection error | Elapsed |
|---|---:|---:|---:|---:|
| Eleven original photographs | 11 / 11 | 6,041 | 0.276 px | 11.269 s |
| MP4 made from those photographs | 11 / 11 | 6,225 | 0.432 px | 9.995 s |

The MP4 is a 5.5-second photograph sequence, **not a physical iPhone walkthrough**.
It exercises real video decoding, frame selection and COLMAP; six near-duplicate
frames were removed. Capture quality, phone optics, rolling shutter, long videos
and indoor low-texture scenes remain unqualified. Reprojection error measures
image consistency, not metric accuracy or obstacle completeness.

Local receipts are under `/tmp/brainsnn-world-validation/` (temporary, not shipped):

| Receipt | SHA256 |
|---|---|
| `output/sparse-preview.ply` | `dca641d087c68c735e075a57b4e409e4a51904522fed81be81536fbf8d7ad437` |
| `output/reconstruction.json` | `6db544c4f6fbb222b10aa92175c7320814722d166d29e77414b4bcbb4bd349e2` |
| `video-deduplicated/output/reconstruction.json` | `24e36b570e1eeac46fbcbde0835723dceeebfb6ae824b1b144fa1b6ea3a4327c` |

The PLY also loaded in the first-party browser viewer: 6,041 finite points, no
skipped values. Sparse outliers remain visible; the viewer does not silently
trim them to imply a cleaner reconstruction.

Repeat the complete authenticated upload/start/process/ticket/download tests with:

```sh
WORLD_COLMAP_TEST_CAPTURE=/path/to/Fountain/images \
  /path/to/colmap-venv/bin/python -m pytest tests/world/test_worker.py -q
```

Those tests use the installed native PyCOLMAP runtime and actual photographs for
both photo and video jobs. They never download a dataset or substitute a mocked
reconstruction. Without the dataset/runtime, those checks explicitly skip.
The complete run passed **46 tests in 24.34 seconds**, including both real HTTP
reconstruction jobs, the no-overlap failure case, concurrent storage reservations,
and queue recovery after cancelled/deleted jobs or filesystem errors. One Starlette/AnyIO
deprecation warning remains; it did not affect execution.

## Walkthrough revisit checks

The CPU walkthrough worker already matches every pair in short captures and uses
nearby frames plus evenly spaced keyframes in longer captures. With more than 60
retained frames, an incomplete or suspect original mapping can now try up to 96
previously untried pairs in a separate database. A new pair reaches the trial's
bundle adjustment only when COLMAP's geometrically verified matches close a
feature track through two earlier and two later frames, with at least 24 such
tracks spread across all four images. The original solve and trial share the
mapper's time budget. The worker adopts a trial only if it improves usable camera
registration and passes both the consecutive-turn and cross-visit checks.

The worker tests the resulting geometry in both directions. It triangulates the
tracks within each visit using the estimated cameras, excludes tracks with weak
parallax or large local reprojection error, and projects them into the other visit.
A window is marked conflicting when most tested track transfers disagree by more
than eight pixels or fail to project. See `capture.revisits` in `reconstruction.json`
and `revisits` in `capture-report.json` for the window counts, source frame names,
and reprojection errors. The check makes no use of endpoint distance. A capture
without sufficient repeated visual evidence remains unchecked for revisits.
It can still provide useful open-path geometry. The result gives image-space
evidence using the reconstructed cameras. Measured room dimensions and physical
device captures remain necessary to evaluate metric accuracy.

In a 74-second rendered walkthrough, adding the matching pairs registered all
74 views, compared with 22 in the largest original model from the same extracted
features and base matches. The trial failed the consecutive-turn check, and
neither solution had enough reconstructed parallax to check a revisit. The
selection logic was replayed against both actual PyCOLMAP solutions and retained
the partial original, including its original database and model bytes. This is
an example where more registered views did not yield usable geometry. The
matching screen admitted 95 out of 96 proposed pairs. The input can be reproduced
with `python scripts/world-demo/benchmark/render_revisit_walk.py /tmp/revisit-example`.

Run the focused regression with the pinned CPU environment:

```sh
python -m pytest -q tests/world/test_colmap_revisits.py
```

## Dense GPU adapter and bounded execution

`robotics/world_worker/mapanything_apache.py` calls the official
[`MapAnything.from_pretrained` and `infer` API](https://github.com/facebookresearch/map-anything/blob/3d10cf7a3016fc0f9bb13a071ee66c47b10be0d9/README.md).
The [Apache checkpoint](https://huggingface.co/facebook/map-anything-apache/tree/00f9c245bbcb60522d1ed7f9e9d88462c6e3f38a)
is distinct from `facebook/map-anything`, which is CC-BY-NC. The upstream source
and selected checkpoint both declare Apache-2.0; third-party dependencies still
require their own review.

| Required pin | Value |
|---|---|
| MapAnything source | `3d10cf7a3016fc0f9bb13a071ee66c47b10be0d9` |
| DINOv2 source (architecture only) | `7764ea0f912e53c92e82eb78a2a1631e92725fc8` |
| Apache checkpoint revision | `00f9c245bbcb60522d1ed7f9e9d88462c6e3f38a` |
| `model.safetensors` | 4,914,062,480 bytes; SHA256 `fa06c0fdccefc5048e072c85935d5789b1e36b307f3859033c17f9dcb9fd5201` |
| `config.json` | SHA256 `65701d09d99ed37a21d295f0d138978b3d584ab3bccdbcb4a2853da212b676c5` |
| Encoder dependency | `uniception==0.1.7` |

Operator setup must provision clean pinned source checkouts, install MapAnything
and its reviewed dependencies in a separate CUDA environment, and download the
exact Apache snapshot into a local directory before enabling the engine. Set
`WORLD_MAPANYTHING_SOURCE_DIR`, `WORLD_DINOV2_SOURCE_DIR` and
`WORLD_MAPANYTHING_MODEL_DIR`. `model.safetensors` and `config.json` must be regular
files; use a local-directory snapshot rather than cache symlinks.

The adapter verifies source revisions and model hashes, requires CUDA, uses at
most twelve views at 518-pixel longest side, and runs memory-efficient inference
with minibatches of one. Hugging Face is offline; the hidden Torch Hub DINO code
fetch is redirected to the pinned local checkout with no separate pretrained
weights. Python network connections are denied. Missing files, changed source,
invalid outputs, or unavailable CUDA fail the job without a successful manifest.

CPU tests cover output shapes, mask/nonfinite filtering, bounded sampling,
RGB conversion, source pin rejection and network denial. World points are
rotated once from OpenCV to a right-handed Y-up frame; predicted camera poses are
not applied twice. A model's predicted metric scale remains `metric_verified:false`.
Output is a dense point-cloud preview, not Gaussian splats or a collision mesh.
The bounded execution below validates model loading, output generation, peak GPU
memory and latency for its specific inputs. General numerical quality, twelve-view
operation, physical walkthrough video and production concurrency remain release
gates. The example engine remains disabled.

## Isolated GPU staging, without inference

At **2026-10-19 14:18:52 UTC**, the source pins and complete 4,914,062,480-byte
Apache checkpoint above were SHA-verified in `/workspace/brainsnn-world-builder`.
`staging-receipt.json` records both clean source checkouts, byte counts and hashes;
`staging.log` records the completed download (orchestrator PID 349837).
No applicable remote `AGENTS.md` was present in the staging directory or its
ancestors. No production service or shared environment was changed.

The isolated `.venv` uses Python 3.12.3 and reads the existing Torch 2.13.0+cu130
and torchvision 0.28.0+cu130 packages through a separate path entry. Supplemental
dependencies, including UniCeption 0.1.7 and OpenCV 4.10.0.84, were installed only
under that new environment. `requirements-resolved.txt` and
`dependency-install.json` record their exact versions and artifact SHA256 hashes;
no Torch, CUDA, NVIDIA, Triton or vLLM package was installed or changed.

At **14:20:48 UTC**, CPU-only validation rechecked the full model/source pins and
imported the real MapAnything API successfully with Python network access blocked.
`import-validation.json` records the worker source hashes, dependency paths and
`cuda_initialized:false`, `model_loaded:false`, `inference_executed:false`.
This proves local installation and imports, not GPU compatibility or reconstruction
quality. The subsequent bounded GPU qualification is recorded below.

## Executed GPU qualification

Adapter commit: `715ce8b14e2e278ba656e62d562e6f643f94c8d0`. The isolated environment
executed the exact pinned Apache model on NVIDIA GB10, with Torch 2.13.0+cu130,
two CPU threads, a 20 GiB Torch allocation cap and a 180-second deadline.
Inputs were Fountain photographs `0000.png` for one view and `0000.png`–`0002.png`
for three views. No synthetic depth or replacement output was used.

| Actual GPU run | Colored preview points | Predicted cameras | Adapter elapsed | Peak allocated / reserved |
|---|---:|---:|---:|---:|
| One photograph | 72,125 | 1 | 15.556 s | 5.03 / 5.28 GiB |
| Three photographs | 86,593 | 3 | 16.800 s | 5.17 / 5.51 GiB |
| Eleven photographs | 98,735 | 11 | 18.379 s | 5.72 / 6.08 GiB |
| Photograph-sequence MP4 | 98,345 | 11 | 17.273 s | 5.84 / 6.24 GiB |

Adapter elapsed includes checkpoint/source validation, preprocessing, model load,
inference and export; the model's evidence file separately times loading through
export. These are single cold-process trials, not throughput benchmarks.

A watchdog checked vLLM health, active/waiting work, host memory minus free CMA,
cgroup headroom and OOM counters before model loading and during execution. It
could terminate only its own process group. The first admission at 14:25 UTC
correctly declined to start when one production request was active. A later
25-second idle interval permitted the one-view run; the three-view run then
passed a fresh admission check. During the successful runs, all 19 and 21 samples
reported health 200, no active/waiting production work and unchanged OOM counters.
Minimum host headroom was 61.28 and 61.06 GiB. The watchdog's stop thresholds
were 35 GiB host headroom, 24 GiB cgroup headroom, new production work, failed
health, changed OOM counters or the deadline. No production service was stopped,
restarted or reconfigured.

Both child processes exited successfully. At **14:29:51 UTC**, vLLM remained
healthy with its original engine process, GPU utilization was 0%, temperature
45°C, host headroom 69.72 GiB, and all OOM counters remained zero. This shows
coexistence during the measured idle intervals, not an assurance about concurrent
production traffic.

| Artifact | SHA256 |
|---|---|
| One-view `dense-preview.ply` | `fa89c4c15e078803ac9393e0f3cd023a7bbc8862e4ed2e04ddfbd7eb296ed5b0` |
| One-view `reconstruction.json` | `7cd5e8be5b52fcc5cd0fdaf64001a785c25e382339abda790e2a2b49823e1928` |
| Three-view `dense-preview.ply` | `71e88803e5fae6176b25c5b55edbdc3750c2f601f3d3343431823d5c51494df4` |
| Three-view `reconstruction.json` | `494ae3c65df7158e66e766c06c2430d3f65686d0fe01d2b78395da54cbb6253d` |
| Eleven-view `dense-preview.ply` | `d066c601e0c8ba4b336c85399b614a45867d94d434213468fcc21974b7236a74` |
| Eleven-view `reconstruction.json` | `f78499be88c3226fe152119e56a38c1c63fa3783638c305ac63013de2a888262` |
| Video `dense-preview.ply` | `117be0d5809fec08ceda1ef00a78c49639c0a698809508d071ba56d714ce7e20` |
| Video `reconstruction.json` | `980ceb835d12b0225032c6bd99b55bf80c4137e1c998d27c50993320f659c9e9` |

Remote receipts are under `/workspace/brainsnn-world-builder/qualification/`,
in `1-view-20261019T142658Z` and `3-view-20261019T142807Z`: `watchdog.json`,
`gpu-result.json`, and `output/reconstruction.json`. Copies under
`/tmp/brainsnn-world-validation/gpu-qualification/` were verified against their
byte counts and SHA256 hashes. Inputs, outputs and screenshots remain private
validation artifacts outside the repository because dataset redistribution
rights have not been established.

The actual dense artifacts also passed the first-party PLY parser and browser
viewer: 72,125 and 86,593 finite points, with no dropped values. The three-view
scene visibly reconstructs the fountain and wall. Chrome desktop and an iPhone
15-sized WebKit viewport rendered nonempty scenes, accepted camera controls,
reported no WebGL/page errors, and made no upload or cross-origin requests.
The UI retained point-cloud and unverified-scale labels. Screenshots and browser
receipts are local ignored files under `output/playwright/world/`; this verifies
rendering, not real-device Safari or geometric accuracy.

The larger trials used the same pinned adapter, model, allocation cap and watchdog.
The eleven-photo run was **15:05:11.606–15:05:31.773 UTC**; the video run was
**15:05:54.848–15:06:14.010 UTC**. Their 22 and 21 watchdog samples all reported
healthy idle vLLM and unchanged OOM counters. Minimum host headroom was 60.30 and
59.15 GiB respectively. The 5.5-second MP4 was decoded at 2.182 sample frames per
second with a twelve-frame cap; one near-duplicate was removed, leaving eleven
views. This validates the actual video decode-to-GPU path for this fixture, not
physical camera motion or a longer walkthrough.

The larger receipts are `11-view-20261019T150511Z` and
`video-20261019T150554Z` in the same remote/local qualification directories.
`input-sha256.json` binds the exact eleven original photographs and MP4 by byte
count and SHA256; its hash is
`b2e22e75f0fdffe5510ff6f759eb4ff34ff62cb2c5cb6432529b8d0b5ce9feaa`.
Every copied PLY, reconstruction JSON and manifest matched its GPU receipt.
At **15:07:41 UTC**, post-run health was 200, active/waiting requests were zero,
GPU utilization was 0%, temperature 40°C, all OOM counters were zero, and the
only GPU process remained the original vLLM engine. No reconstruction process
or public listener was left running.

Independent browser checks found all 98,735 photo and 98,345 video points finite,
matched every source hash, and validated finite intrinsics and rotations for all
eleven camera poses in each output. The actual video PLY loaded over local HTTP
in Chromium and a phone-sized WebKit viewport, with working navigation, no WebGL
or page errors and no uploads. The default screenshots show fragmented surfaces,
gaps and outliers: this is evidence for artifact loading and navigation, not
geometric quality. Ignored receipts and screenshots are under
`output/playwright/world/video-20261019T150554Z-*`; both run IDs also have
`-geometry-receipt.json` and `-source-camera-receipt.json` records.

Predicted metric scale remains unverified, and point clouds are not watertight
meshes or reviewed collision geometry. This qualification does not cover longer
videos, twelve views, low-texture interiors, geometric accuracy,
robot execution or a public worker endpoint. Separate frame-bound semantic
observations are qualified below; they do not validate 3D semantic geometry.

## Executed local visual observations

The observation adapter called the existing local vLLM service; it did not start
another model process or use a cloud fallback. The served alias `qwen3.8:27b`
corresponds to
[`nvidia/Qwen3.8-27B-NVFP4`, revision `482ca0f3832238542f8f5295dde86b5f22711d80`](https://huggingface.co/nvidia/Qwen3.8-27B-NVFP4/tree/482ca0f3832238542f8f5295dde86b5f22711d80).
Its pinned [checkpoint license](https://huggingface.co/nvidia/Qwen3.8-27B-NVFP4/blob/482ca0f3832238542f8f5295dde86b5f22711d80/LICENSE)
declares Apache-2.0; that file's SHA256 is
`bbedc3fda3305820b977265f01b8619d87570a6739de3a5582c3464840f1e57a`.
The installed model configuration matched the pinned upstream configuration
SHA256 `71fa01bb64de20971045cd82a82c0ebb25a54e1b0a3f09ef23cf5479e9c54df8`.
The adapter verifies the response's served alias; the weight revision is
operator-configured provenance, not a per-response weight attestation.

Frozen adapter SHA256:
`6cb6601d9cf18c571b9351b60082746217fef42c20ee1eb17439ed292a729237`.
Prompt `world-visible-observations-v3` SHA256:
`facafd757f471ef9ce459a9641c587b056551af2e412e71256d638fa22bfcfc1`.
Generation and independent validation require at most six selected observations,
80-character labels and 180-character uncertainty explanations. The response
budget is 1,024 tokens, with a 60-second HTTP deadline and a separate 90-second
qualification watchdog. Generated boxes are rejected: these are frame-bound
labels, not qualified object localization. Empty or partial selections are not
evidence that other objects are absent.

| Final v3 run | UTC interval, 19 October 2026 | Frames / selected observations | Total elapsed |
|---|---|---:|---:|
| Fountain photograph `0000.png` | 14:55:42.551–14:55:50.653 | 1 / 1 | 8.097 s |
| Fountain photograph-sequence MP4 | 14:54:12.194–14:54:38.451 | 4 / 4 | 26.255 s |

The video remains a 5.5-second photograph sequence, not a physical phone
walkthrough. Its source SHA256 is
`7ecfa2755fc69f4a52668cfe457f00af0053bb512596dc7a8929660766cb7f5e`.
The four decoded 512×384 frames retain actual PTS `8192`, `32768`, `57344`,
`81920`, each with time base `1/16384`: 0.5, 2, 3.5 and 5 seconds. PyAV 19.0.1
was installed only in the isolated environment; the run reused Pillow 13.0.0.
Frame PNG hashes bind the exact remote decoder/resizer outputs; independent
re-encoding with different builds need not produce identical PNG bytes.

| Final artifact | SHA256 |
|---|---|
| Photo `observations.json` | `02506a6799d6895275f6b6b4692b334f6a62db3c4ed71893dd37af707e9bfcd2` |
| Photo `observation-frames.json` | `00ed96ed19aa9ce0d62b046f27f7c11bc291bc5a6388d2ef9903a2ca2f31ab1c` |
| Video `observations.json` | `d17cd0a3a4552f854a4974e22e6160c8cd7f9f79c2df877a0024ee06cb872d69` |
| Video `observation-frames.json` | `0d41bfe2bc94bc4399c78d051e9d586efe3a5e37598e40c23d6c3c11039e53e5` |

Receipts and actual PNG/JSON artifacts are under the private remote
`vlm-qualification/image-20261019T145542Z` and
`vlm-qualification/video-20261019T145412Z` directories beneath the staging root.
Local copies under `/tmp/brainsnn-world-validation/vlm-qualification/` passed
byte-count and SHA256 checks. The watchdog admitted only an idle, healthy service,
then allowed one total active/waiting request for its own call. All 10 photo and
28 video samples retained health 200, unchanged OOM counters and at least
69.55 GiB host headroom. At 14:57:15 UTC the original vLLM engine was idle and
healthy, GPU utilization was 0%, and no OOM events had occurred.

Earlier attempts are preserved as failures: unconstrained JSON had unsupported
fields, a longer video response reached the 60-second deadline, and a shorter
response contained invalid boxes. None published a successful manifest. A
qualification-harness attempt also stopped when it mistook its own waiting
request for additional traffic; its guard was corrected to count total requests.
The final design reduces output and excludes generated boxes; it does not relax
validation, silently discard invalid fields, retry requests or increase deadlines.

Manual comparison found recognizable fountain and building descriptions, but
material and ornament labels such as sandstone, brick and snake remain uncertain.
These observations are unreviewed suggestions, not an accuracy benchmark,
exhaustive inventory, verified identity, physical measurement or collision map.

The final recorded photo and video outputs also passed the main review UI in
Chrome desktop and an iPhone 15-sized WebKit viewport. A temporary private worker
verified the uploaded original's SHA256 and replayed the actual artifacts without
another model call. Displayed PNG hashes matched the recorded remote frames;
video captions showed 0.500, 2.000, 3.500 and 5.000 seconds. Exported proof retained
the exact sidecar, model/prompt/source/frame bindings, pending decisions and null
human reviews. The existing authored map and review flags stayed unchanged.
Ignored screenshots and receipts are under `output/playwright/world/actual-v3-*`.

## Bounded HEVC decoder qualification

The observation decoder now allows software HEVC in MP4/MOV, preserving the
existing pixel/thread limits, closed decoder configuration and denied secondary
I/O. This is codec support, not physical iPhone or HDR qualification.

At **15:18:37 UTC**, the GB10 CPU passed six actual decoder tests: three new
HEVC cases and the existing H.264 probe/resolution-change and AV1 resolution-change
checks. Synthetic 8-bit BT.709 HEVC preserved exact decoded PTS/time bases,
accepted `max_pixels` and `threads` before opening, and rejected oversized probe
and midstream frames in native FFmpeg before returning them for RGB/PNG conversion.
The fixtures use tiny 64/128-pixel frames with deliberately smaller limits;
no oversized real allocation was attempted.

The tested decoder SHA256 is
`d01eb9ca30b23693c8f652ab0c3fe078ec7949e2e2c9f88aeefab75ebd8ef5b5`;
the test-module SHA256 is
`8c13abb95c27a852c1a5454f868671320008159e893d8c29b25c9336ffd6a990`.
Runtime: Python 3.12.3, PyAV 19.0.1 with embedded libavcodec/libavformat 63.1.102,
NumPy 2.3.5 and Pillow 13.0.0. System FFmpeg was 6.1.1-3ubuntu5; the decoder tests
used PyAV's embedded libraries. Receipts are in the isolated
`/workspace/brainsnn-world-builder/hevc-qualification/` directory, with local
copies under the ignored `output/playwright/world/hevc-qualification/` directory. Earlier GPU
and VLM snapshots remain unchanged. No model inference or service change occurred.

The local World observation suite also passed a generated `hvc1` SDR MP4 through
the real adapter, decoded source timestamps, bounded PNG frames and SHA-256 checks
with an explicitly fake VLM transport. All 54 observation tests and the full
24-test Arena interop suite passed locally. The latter used its existing pinned
Python 3.12.12/PyAV 19.0.1/PyArrow 26.0.0/mcap 1.5.0/NumPy 2.4.3/Pillow 12.2.0
environment. These
checks do not validate HDR/color transfer, display rotation, physical capture,
model accuracy or robot geometry. WebM remains outside this decoder's scope.

## Read-only GPU hardware observation

At **2026-10-19 13:59 UTC**, the authenticated GB10 host reported ARM64,
driver 580.159.03, 94% GPU utilization and 70°C. Its production vLLM process
reported 42,888 MiB GPU memory. Host available memory minus free CMA was
70.04 GiB; cgroup usage was 16.77 GiB of 116.82 GiB, with no OOM events, and the
workspace had approximately 1.24 TiB free. These counters describe different
memory accounting domains; they are not interchangeable free-VRAM measurements.

An existing environment contains Torch 2.13.0+cu130, torchvision 0.28.0+cu130,
vLLM 0.31.0 and Transformers 5.17.0. No reconstruction packages or weights were
installed and no inference was started during this inspection. Production
Hermes/vLLM/Ollama processes were left running unchanged. That initial busy
observation did not establish a safe reconstruction slot; the later idle-window
qualification is documented separately above.

Lyra remains unqualified. Its Apache-2.0 source license is separate from model
rights: Lyra 1's core checkpoints permit commercial use under NVIDIA Open Model
terms, while Lyra 2's published checkpoint license restricts use to internal,
non-production R&D. Lyra 1's documented approximately 43 GB offloaded peak is an
H100/A100 observation, not a GB10 measurement or minimum; it exceeds the existing
20 GiB allocation guard. The guardrail rights chain, source/card mismatch,
isolated ARM64 port and service coexistence remain open gates. See the
[pinned generative qualification review and acceptance plan](world-generative-qualification.md).
Available host memory does not establish that either model fits or runs here.

## Iterative spatial refinement (Dec 8, 2026)
See [independent anchored pose-graph review](world-spatial-refinement.md) for the source-bound candidate, held-out constraints and explicit metric/geometry promotion limits. No LoopMap code or weights used.
