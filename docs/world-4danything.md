# 4DAnything and GPU visual qualification (research)

References: [4DAnything paper](https://arxiv.org/abs/2612.02443), [pinned upstream](https://github.com/nathalie000/4DAnything/tree/991f843e801118d13b226ad2b7a6b761d79027e9), and [Devin gets a GPU](https://devin.ai/blog/devin-gets-a-gpu).

4DAnything's upstream README states code and weights were released December 1, 2026. The code is MIT, but default VGGT-Omega weights are gated under a noncommercial research license; SAM 3D Objects weights have separate terms. Do not install, redistribute or use these models for paying customers without explicit license review. The upstream 24 GB minimum for 32 frames does not establish that our RTX 4090 can run every clip. No model or checkpoint is bundled here.

BrainSNN already has calibrated multi-camera Open4DGS preparation and local timeline review. The new import adapter consumes trusted upstream reconstruction exports, not pickle checkpoints. With authorized inference performed separately in the upstream environment, run:

    python scripts/world-4danything/convert_preview.py --clip /path/to/clip --out /path/to/preview --fps 12 --space object

Enter the true sampled playback rate (12 is only an example). Select the resulting export_meta.json, numbered PLY files and 4danything-receipt.json together in the existing moving-scene viewer. Object-space and per-frame camera-space are separate choices; camera-space motion can include camera movement and is not a registered world trajectory. The adapter retains the same canonical row subset in every frame and checks retained PLY positions against the exact float32 track values. It records input hashes, output hashes, retained-row identities and explicit unverified scale/collision flags. No independent accuracy, inferred object identity, source-video association or model execution is certified. Restricted upstream derivatives remain subject to their terms.

Conversion uses bounded snapshots for JSON and NPZ metadata, validates NPY headers before allocation, rejects pickle/object arrays, and checks source files remain unchanged. It permits 2–32 frames, up to 200,000 original points and at most 20,000 retained points per frame. All retained Gaussian scalar attributes stay unchanged. The browser checks the entire receipt, metadata, canonical-row hash and every selected frame before displaying the preview. Clearing an import cancels its active file stream. The receipt is local and unsigned: matching its hashes is a file-consistency check, not authenticated model provenance.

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

The wrapper checks tracked source and recursive submodule state before and after execution, rejects untracked importable code outside checkpoint directories, filters inherited credentials/import paths, and verifies that the selected Python imports the pinned editable checkout. It hashes the three selected 4DAnything checkpoints before and after execution. Auxiliary cached weights are outside that inventory and explicitly remain unverified. A hash identifies local bytes; it does not authenticate their publisher or make pickle checkpoints safe.

A small actual CUDA computation, device-memory and free-memory report precede inference. The runner stages an immutable source copy, samples a bounded short clip before upstream decoding, runs the published precompute and inference entry points, and retains the native outputs plus both preview coordinate choices. The entered FPS is an explicit ffmpeg resampling rate. A 24 GB-class device check is not a guarantee of successful inference; smaller clips can still exhaust memory.

Each subprocess has a deadline, bounded combined logs, process-group cleanup and monitored artifact limits. Limits are 512 MiB per artifact, 8 GiB total, 2,048 files and 4 MiB per log. The output directory must be fresh. Failed jobs retain bounded logs and `failure.json`; only a completed run writes `run.json`, and that file is written last. Original upstream metadata retains temporary execution paths; the final receipt supplies relative artifact paths for portable access. These process controls are not an OS/container security boundary or a tenant sandbox.

This research wrapper has contract tests, not a qualified live model execution. Keep its upstream PyTorch 2.6 / CUDA 12.4 environment separate from the Genesis environment below.

## Bounded simulation correction and retest

The existing tabletop Reach replay now has an operator correction loop over the same fixed task:

    python scripts/world-genesis/correct_tabletop.py \
      --workspace /captures/robot-task.zip --out /jobs/reach-correction --backend cpu

Use `--backend cuda` explicitly in a separately qualified Genesis environment. The runner builds the known scene, executes the original commands, proposes at most three bounded command corrections from observed positions, validates the selected candidate on later samples, and reruns it in a fresh native process. It retains source bytes, every candidate action and pose sequence, failed candidates, logs, metrics and hashes. An accepted improvement and a reached goal are separate results.

See [the Genesis guide](../scripts/world-genesis/README.md) for thresholds, native qualification and environment setup. This completes a constrained build/run/observe/correct/retest path for one existing task. It does not implement visual game playtesting, autonomous application code editing, a general simulation agent or customer GPU isolation. Real RTX 4090 execution and any model inference still require their own measured qualification.
