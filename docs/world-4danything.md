# 4DAnything and GPU visual qualification (research)

References: https://arxiv.org/abs/2612.02443 and https://github.com/nathalie000/4DAnything/tree/991f843e801118d13b226ad2b7a6b761d79027e9 ; https://devin.ai/blog/devin-gets-a-gpu

4DAnything's upstream README states code and weights were released December 1, 2026. The code is MIT, but default VGGT-Omega weights are gated under a noncommercial research license; SAM 3D Objects weights have separate terms. Do not install, redistribute or use these models for paying customers without explicit license review. The upstream 24 GB minimum for 32 frames does not establish that our RTX 4090 can run every clip. No model or checkpoint is bundled here.

BrainSNN already has calibrated multi-camera Open4DGS preparation and local timeline review. The new import adapter consumes trusted upstream reconstruction exports, not pickle checkpoints. With authorized inference performed separately in the upstream environment, run:

    python scripts/world-4danything/convert_preview.py --clip /path/to/clip --out /path/to/preview --fps 12 --space object

Enter the true sampled playback rate (12 is only an example). Select the resulting export_meta.json, numbered PLY files and 4danything-receipt.json together in the existing moving-scene viewer. Object-space and per-frame camera-space are separate choices; camera-space motion can include camera movement and is not a registered world trajectory. The adapter retains the same canonical row subset in every frame and checks retained PLY positions against actual track rows. It records input hashes, output hashes and explicit unverified scale/collision flags. No independent accuracy, inferred object identity, source-video association or model execution is certified. Restricted upstream derivatives remain subject to their terms.

For the RTX 4090 operator (existing CUDA PyTorch environment):

    python ops/gpu/visual_cuda_probe.py --out cuda-visual-probe.json

This executes a bounded authored moving-point occupancy projection on an actual CUDA device, compares every pixel with a CPU reference and records CUDA device, elapsed kernel-workload times and peak allocated memory. It refuses to produce a passing receipt without CUDA. It is not a Gaussian renderer, Isaac/Unreal certification, shared GPU isolation system or autonomous coding agent. The existing GPU bridge exposes fixed inference operations only; do not extend it with arbitrary shell execution. A future interactive GPU sandbox needs isolated worker identities, job leases, cancellation, artifact limits, tenant boundaries and verified GPU reset between tenants. Keep this operator-only probe separate from customer processing until those gates and actual GPU/model performance are qualified.


## Optional noncommercial inference runner

Only after upstream access and license review, use an isolated, trusted upstream checkout pinned to the revision above, with the required gated weights already installed in its own Python/CUDA environment. Its decoder uses pickle-based checkpoint loading; only use verified trusted publisher checkpoints. The wrapper does not install any dependencies or download models; Hugging Face/Transformers offline mode is requested, but this is not a network-isolation guarantee.

    python scripts/world-4danything/run_research_clip.py \
      --source /captures/clip.mp4 --upstream /tools/4DAnything \
      --python /tools/env/bin/python --out /jobs/research-clip \
      --fps 8 --frames 16 --prompt "robot arm" \
      --confirm-noncommercial-research-rights

The wrapper pins tracked source and submodule state, checks CUDA and 24 GB-class device memory, stages an immutable copy of the input, samples a bounded short clip before upstream decoding, runs the published precompute and inference entry points, and retains the original upstream outputs, both preview coordinate choices and a source/sample hash receipt. The entered FPS is an explicit ffmpeg resampling rate. The GPU memory check is not a guarantee of successful inference; smaller clips can still exhaust memory. Failed runs are not published. This research wrapper has only contract tests, not a qualified live model execution.
