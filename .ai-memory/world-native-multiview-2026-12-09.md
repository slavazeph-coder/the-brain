---
type: project
description: PR399 native model, calibration, texture, agent and source-reproducing qualification release
---

# Native multi-camera processing

Owner explicitly requested finishing all six native capabilities and merging PR399 on December 9. Main includes #389 at `99f2800b7f383994ba00aa3d9137ae864ea258b5`; #399 is independently based on main.

See `docs/world-native-multiview.md` for the operator workflow and `docs/world-native-multiview-validation.md` for executed evidence. Native scripts cover SAM2.1 automatic proposals/propagation, strict RTMW loading/inference, registered-LiDAR fiducial extrinsics, observed dynamic UV/GLB export, aggregate-only NIM/Grace advisories and independent-reference scoring. Existing browser contracts remain the reconstruction verifier.

The missing native Actions runs were invalid YAML (`--only-binary=:all:` unquoted on a `run` scalar). Fixed with block scalars and shared pinned CPU requirements; both native jobs discover all native regression suites.

Qualification must regenerate retained frames from original video and regenerate the spatial report from exact assembled evidence bound to native pose/calibration receipts. A new hash on an edited result is insufficient. Per-camera/per-time missing coverage must fail. Numeric passing does not establish physical authenticity, model execution or deployment.

Texture replay now also requires `brainsnn.native-texture.v2`: exact retained geometry/calibration/capture/frame/depth/mask references, effective tolerances and algorithm identity. Input paths are relative to each receipt directory and must be preserved with the local bundle. Qualification regenerates atlas/count bytes and metadata, checks two to eight distinct contributing cameras against the qualified captures/calibrations, and checks both source and held-out timestamps. Held-out texture references need explicit `frameIndex`, even when static frame hashes repeat. v1 textures are explicitly unqualified; v1 qualification receipts without `textureAtlasesReproduced` do not prove atlas replay. Sequence containers remain v1 with additive per-frame schema/input hashes and `qualificationPerformed:false`. The replay integrity update passed 48 native tests with two optional Grace integrations skipped; the authored fixture exercises actual codec/fusion/reproduction, not source authenticity or field accuracy.

Actual SAM2.1 tiny and RTMW medium CPU inference ran with official weights on authored two-frame inputs. RTMW uses Python3.11/Torch2.1/MMCV2.1; SAM uses Python3.12/Torch2.5.1, in separate environments. Retained execution records pin exact checkpoints/configs/sources. The actual unmodified Grace server passed its session lifecycle integration with an explicitly mocked local model backend. No NVIDIA GPU, matching real multi-camera/LiDAR reference bundle or configured live Nemotron/Grace model endpoint was available at review. Do not relabel these missing field gates as passed from code or synthetic fixtures. Keep weights, raw recordings, runtime environments and credentials outside git.

December 10 continuation: PR399 and PR401 are both on reviewed main
`bbd006651ebdb0905b4615bd649390c128d31262`. Its five push workflows and live
deployment verification run 48465391629 passed. The latter matched public files
to the revision and passed 18/18 live browser checks; a fresh nine-asset byte
comparison and workbench inspection independently confirmed the release.
Current main is newer than PR399's original 51e1fbc merge; do not restore the
older tree over the appearance/texture-replay work.

The owner's exact Paolo Tosolini LinkedIn post links to
`paolotosolini/nano-banana-3-layer-explode`, reviewed at
`66b497f75a4ff8d1f760fe51be269ced727a1795` (MIT). See
`docs/world-layer-explode-fit.md`. It combines generated image decomposition
with a flat-plane/panorama-shell presentation. Reuse should begin with layer
inspection of retained RGB/SAM masks in the existing asset viewer; optional
cloud-generated completion needs distinct provenance. Relative display depths
and inpainted backgrounds are not metric or independent field evidence. This
continuation assesses the tool; it does not implement or execute that provider.

The continuation audit also fixes two concrete qualifier defects: parse and
hash one bounded manifest-byte snapshot and recheck the original path before
receipt publication; accept finite raw RTMW SimCC responses instead of
incorrectly requiring every score to be a probability in [0,1]. Preserve the
existing score threshold and coverage gates, raw values and nonfinite rejection.
Official pinned MMPose RTMWHead/SimCCLabel code does not apply softmax to those
scores. Five regressions retain both positive and adverse cases.
The resulting native suite passed 53 tests with two optional Grace-source
integration skips; all seven multi-view JavaScript contracts also passed.

The scoped Railway configuration audit found no configured native Nemotron
endpoint and no model-configured owner-local Grace runtime. The hosted Grace
demo exposes a different /api/demo protocol from the /api/local session bridge;
hosting that demo does not qualify this native integration. Do not extract or
commit credentials, or equate generic GPU/hosted-voice variable names with a
successful native model call.
