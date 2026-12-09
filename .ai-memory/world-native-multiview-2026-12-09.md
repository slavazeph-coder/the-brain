---
type: project
description: PR399 native model, calibration, texture, agent and source-reproducing qualification release
---

# Native multi-camera processing

Owner explicitly requested finishing all six native capabilities and merging PR399 on December 9. Main includes #389 at `99f2800b7f383994ba00aa3d9137ae864ea258b5`; #399 is independently based on main.

See `docs/world-native-multiview.md` for the operator workflow and `docs/world-native-multiview-validation.md` for executed evidence. Native scripts cover SAM2.1 automatic proposals/propagation, strict RTMW loading/inference, registered-LiDAR fiducial extrinsics, observed dynamic UV/GLB export, aggregate-only NIM/Grace advisories and independent-reference scoring. Existing browser contracts remain the reconstruction verifier.

The missing native Actions runs were invalid YAML (`--only-binary=:all:` unquoted on a `run` scalar). Fixed with block scalars and shared pinned CPU requirements; both native jobs discover all native regression suites.

Qualification must regenerate retained frames from original video and regenerate the spatial report from exact assembled evidence bound to native pose/calibration receipts. A new hash on an edited result is insufficient. Per-camera/per-time missing coverage must fail. Numeric passing does not establish physical authenticity, model execution or deployment.

Actual SAM2.1 tiny CPU inference ran with official weights on an authored two-frame pan. No NVIDIA GPU, matching real multi-camera/LiDAR reference bundle or configured live Nemotron/Grace endpoint was available at review. Do not relabel these missing field gates as passed from code or synthetic fixtures. Keep weights, raw recordings, runtime environments and credentials outside git. Model smoke results can update the validation record without changing field claims.
