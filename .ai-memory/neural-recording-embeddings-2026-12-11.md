---
type: project
description: Optional Universal Brain Model local recording runner and independent latent-feature review in the existing Research workspace.
---

# Universal Brain Model integration

- User source: https://lnkd.in/p/gfTaa2Vc, Meta FAIR Universal Brain Model. Primary
  source and implementation details: `docs/neural-recording-embeddings.md`.
- Existing `/app/research` mounts `NeuralRecordingPanel`; source-bound
  `brainsnn.neural-embedding.v1` files remain local in component memory, with
  finite/bounded validation, same-receipt feature comparison and explicit export.
- Do not route latent vectors through `neuralInputGateway` decoded text or Neural
  Mirror's parcel contract. This pooled receipt supplies neither decoded language
  nor anatomical region activations, calibrated intent or robot actions.
- Optional Python runner: `robotics/neural/universal_brain.py`, CLI and pinned
  install guide in `scripts/universal-brain/`. Public API at upstream commit
  `8bb91c7dfe6336eb3839436aee4568d4b9bad0ed`/0.1.1 takes a local directory or size;
  older model-card `hf://` and register-token examples differ from the wrapper.
- Upstream code MIT; released weights CC-BY-NC-4.0. No weights bundled/downloaded,
  no commercial route. Research flags are not license grants. Large unavailable;
  released checkpoints trained on a subset of the full pretraining studies.
- Receipt clocks identify sampled recording windows; respect configured
  processor offsets and never infer camera/robot/CL1 synchronization.
- Contract/browser tests use doubles and visibly synthetic vectors. No pretrained
  execution, biological accuracy, BCI/robot performance or clinical validation
  is claimed. Imported execution declarations always remain unverified.
- The repository's memory-sync helper is absent in this environment; preserve
  this topic through the normal branch commit.
