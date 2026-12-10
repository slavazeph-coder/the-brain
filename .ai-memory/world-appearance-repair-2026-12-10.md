---
type: project
description: Source-conditioned appearance repair, registered RGB-D bridge and native atlas replay qualification
---

# Source-conditioned appearance repair

The owner's GeoFix reference resolves to Tanushree Banerjee's announcement:
https://www.linkedin.com/posts/tanushreebanerjee1_check-out-our-latest-work-geofix-which-activity-7536421980460388352-Stj7
Paper: https://arxiv.org/abs/2612.08438. Official project:
https://tanushreebanerjee.github.io/geofix/ still lists code as coming soon.
No upstream implementation, checkpoint or training data was imported. The
BrainSNN implementation is an independent deterministic RGB-D reprojection
baseline, not GeoFix learned inference or a reproduction of its benchmark.

## Implementation

- `public/world/appearance-repair.mjs`: one browser/Node engine, posed source
  depth projection, cross-view contradiction rejection, visible-source colors
  blended in linear sRGB, conflict withholding and preserved unsupported target
  pixels. Original geometry/source bytes stay unchanged.
- Existing `/world/splat.html#appearance-repair` provides the local worker,
  authored example, original/reprojected/repaired/coverage/conflict images,
  review reopening and portable original-source/input/review bundle.
- Context owns all source/input snapshots; saved reviews bind the exact input,
  cameras and rasters and are recomputed on reopen. Input/geometry registration
  remains declared and is not established by a content hash.
- Coverage is geometric support; `repairMask` additionally excludes conflicting
  pixels and is the accepted region used for benchmark metrics.
- `scripts/world-appearance-repair/prepare.py` connects the existing registered
  GLB/mesh-camera ledger, RGB and camera-Z depth to the shared engine, retains
  original evidence hashes and adjusts pixel-centre intrinsics on resize.
- `run.mjs` writes exact source/input, reproducible review, PNGs and hashed raw
  evidence rasters. `qualify.py` reruns against a frozen separate target image
  and reports all/accepted/conflicting/unsupported pixel quality independently.

## Qualification boundaries

The authored example proves computation and missing/conflicting data behavior;
it is not captured-room quality evidence. Model execution, independently
authenticated footage, calibrated physical accuracy, live GPU performance,
continuous 3D scene repair and photorealistic novel-view quality are not implied.
The native multi-camera atlas qualifier is separately tightened to reproduce
the exact texture from retained source inputs rather than trust an edited PNG
and updated hash. Older non-replayable texture receipts require regeneration.

Documentation: `docs/world-appearance-repair.md`,
`scripts/world-appearance-repair/README.md`, and native multi-view documentation.
