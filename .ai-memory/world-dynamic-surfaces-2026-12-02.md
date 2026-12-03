---
type: project
description: Proteus-inspired clothed-template review, hardened 4DAnything import and bounded native simulation correction
---

# Dynamic surfaces and operator correction

Owner instruction: build useful missing layers from the supplied references and
finish the outstanding work. Continue in `slavazeph-coder/the-brain`; target the
existing RTX 4090 when available, not GB10. Existing finish/merge/release
authorization applies to reviewed software. Model downloads, gated license
acceptance, paid GPU provision and physical robot movement are not implied.

## New reference

`https://lnkd.in/p/gREiNZti` resolves publicly to Anton Zubekhin's Proteus post,
activity `7533548228227661824`. Primary sources:
`https://arxiv.org/abs/2611.40830` and
`https://vcai.mpi-inf.mpg.de/projects/proteus/full/`.
The post schedules code/data for early 2027. No released upstream package or
weights were identified on December 2, 2026.

Independent native tool: `/world/?open=clothed-template`, Labs → Review a clothed
template. It binds exact template bytes and ordered point identities/faces,
applies canonical offsets before a bounded optional LBS rig, shows original
correspondence/offset/label colours, measures geometric distortion and exports
source JSON, static OBJ/GLB and a hashed receipt. Authored block mannequin only;
no redistributed SMPL-X data, Proteus inference, registration or cloth physics.
The rig is an independent canonical-pivot contract, not a full SMPL-X evaluator.

All heavy work stays in a terminable local worker. Input replacement/clear
invalidates exports. Preserve cancellation generations, null-prototype bone
pose maps, posed-collapse export blocking and keyboard orbit controls.
See `docs/world-clothed-template.md` for schema and limits.

Data smoke: an original 167,281-vertex / 332,928-face grid with a rig imported
in approximately 2.43 s and evaluated in 0.43 s (~572 MiB Node RSS). This is CPU
data handling, not hardware qualification or Proteus performance.

## 4DAnything completion

PR #364 originally held the initial import and CUDA probe at `0c5b746`.
Pinned upstream: `991f843e801118d13b226ad2b7a6b761d79027e9`, SAM3D submodule
`07b7202e9e8c86ff229fba53f06191af9055570b`. Source confirms `save_ply` keeps
row order and writes activated xyz to float32. Retained correspondence now
uses exact float32 equality: a relative tolerance accepted a 1 m error at
large coordinates. Preserve all retained scalar Gaussian attributes.

Converter uses bounded immutable metadata/NPZ snapshots, validates shapes and
dtypes before allocation, detects source mutation and publishes a fresh output.
Browser validates all receipt fields, canonical retained-row hash and every
frame, with cancellation of the active file stream. Receipts are local and
unsigned; no source-model authenticity, scale or collision claim follows.

The research operator checks pinned tracked/submodule state before and after,
filters inherited credentials/import paths, hashes its three chosen checkpoints
and requires a real CUDA calculation before inference. Auxiliary models remain
uninventoried. Failed jobs retain logs/failure.json; completed run.json is last.
Upstream gated/noncommercial terms remain a blocker for commercial inference.

## Fixed-task simulation loop

`scripts/world-genesis/correct_tabletop.py` extends the existing Reach replay:
native baseline → up to 3 bounded command candidates → separate later-sample
validation → fresh-process retest. Scene, initial state, target, judge and
original source stay fixed. Reports retain all candidate actions, positions,
logs and failures. Accepted improvement and achieved goal are separate.
Later held-out samples are from the same task, not unseen-world generalization.
CPU and CUDA are explicit; initialization/backend mismatch fails closed.
This is not rendered playtesting, autonomous code editing or tenant isolation.

`ops/gpu/operator_process.py` provides bounded logs/artifacts and cleanup.
Two independently reproduced bugs were corrected: keep artifact/deadline
polling after pipe EOF until the process actually exits, and handle SIGTERM so
an owned new-session child group cannot be orphaned. Preserve their real
subprocess regressions and restoration of prior signal handlers.

4DAnything's pinned environment uses Torch 2.6/CUDA 12.4. Genesis uses its own
environment (CPU recipe Torch 2.10, Genesis 1.5). Never merge those environments
or count CPU tests as RTX 4090 execution. No CUDA device exists in this editing
environment. A real MuJoCo 4.0.1 WASM limited Reach run produced 81 samples and
171 mm final error as the source for native correction qualification.

Native local qualification then passed all nine independent checks: real
MuJoCo 4.0.1 to Genesis 1.5.0 CPU, baseline 0.171000187397 m, corrected and
fresh-process retest 0.000000153819 m. Retest sampled positions matched the
selected candidate exactly; corrected trajectory differed from a separately
executed standard MuJoCo controller by at most 0.000000270428 m. Five native
trials completed. These are results for one authored fixed Reach task, not
generalization, GPU performance or physical precision.

The first automatic-thread JIT process exited with SIGKILL after ~41 s; its
exact cause was not established. Pinning QD_NUM_THREADS=1 (and OMP/OpenBLAS/MKL
threads to 1) completed all trials. Preserve this bounded compiler setting and
record it in each runtime receipt. The failed run may have warmed compilation
caches, so the later build times are not clean cold-start benchmarks.

## Release and verification

World CI includes focused contracts, real browser import/pose/export/reopen and
cancellation checks, plus a separate native MuJoCo→Genesis qualification job.
Service-worker cache is v78; all new modules are precached. App release paths
include the new operator scripts and shared process helper. Full release,
Railway success and public verification must be observed before claiming live.

Local browser installation was unavailable (launcher present without the
binary; official browser download returned 403), so no local browser success
is implied. Use actual hosted Chromium/WebKit evidence. The memory-sync helper
is absent; repository memory is synchronized through the same reviewed git
commit as the implementation.

Initial hosted checks exercised the clothed-template flow successfully in
Chromium and WebKit at 1360 and 390 pixels, including source round trip, pose,
tamper rejection and cancellation. Failure injection uses explicit evaluation
callbacks: returning a class or native method from an assignment can make
Playwright invoke it. Initial mobile 4D navigation must use the supported
`?open=watch-a-moving-3d-scene` route; legacy tabs are not exposed on phones.

The isolated Ubuntu Genesis job also needs Mesa/EGL libraries. Genesis 1.5
builds its offscreen rasterizer even with `show_viewer=False`; absent EGL caused
an explicit scene-initialization failure in hosted CI. Install the documented
headless libraries without changing simulation or acceptance thresholds.

The full regression also exposed a Studio Home assertion during unsettled
iframe navigation; the exact click/load race was not locally reproduced.
Studio now separately checks a fully loaded document and a deliberately held
real navigation, including Home closing the pending iframe and ignoring its
late response. Keep the actual pointer interactions, original visibility and
workspace assertions, and retained pointer/frame/failure diagnostics. Run this
suite in the early browser job as well as the full release gate.
