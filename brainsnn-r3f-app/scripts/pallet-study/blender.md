# Synthetic pallet datasets

A replay can export a compact JSON description of one complete synthetic pallet move. Use it to test action recognition and compare predicted times with the simulator's exact events. A separate Blender process renders the clip locally. The renderer uses no API, uploaded footage or model credentials.

## Quick start

Run these commands in `scripts/pallet-study` using Node 22+ and a Blender 4.3 build with Cycles and FFmpeg. Use a fresh output directory for each command. To render a custom fleet study, supply the manifest saved from its synthetic replay instead of the sample JSON.

```sh
node make-dataset.mjs --out trials --seed 0 --count 8 --model visionnav --size 1
blender -b --factory-startup --python-exit-code 1 -P blender_pallet.py -- trials/move-0000.json --out preview --preview
```

This example stages a twelve-minute aisle blockage during the first empty return. It produces a four-second preview with a compressed timeline.

- `preview/move.mp4` is a silent H.264 view of a warehouse, a generic forklift and a pallet.
- `preview/labels.json` contains the original synthetic manifest and the frame-level labels. Each frame has a zero-based index, playback time in seconds, source simulation time in seconds, action index and name, and two projected boxes. Each box contains left, top, width and height normalized to the image. The boxes enclose the projected 3D extents and can include occluded areas.

The CLI uses the built-in example shift and accepts a decimal seed from 0 through 4294967295, a count from 1 through 1000, a model ID (`agilox`, `seegrid` or `visionnav`) and a fleet size from 1 through 4. It generates one manifest per trial. Rendering remains a separate explicit step. Each manifest uses the first complete pickup-to-return cycle affected by the chosen interruption, when available. Otherwise it uses the first complete cycle. A charger delay can affect the shift outside that cycle. An excluded fleet or a shift with no complete return cannot produce a clip.

## Interpreting the evidence

Each group of eight trials rotates through blocked aisle, pickup retry, drop recovery, delayed first recharge, increased load, robot detour, slower traffic and peak demand. Operating speeds and handling times vary slightly within each case. Every configuration faces the same change. Equipment limits remain locked. An interruption reserves its shared resource, and following trucks queue. Only a completed drop earns delivery credit. Stress coverage is the share of trials meeting every requested move. This equally weighted set does not estimate incident probabilities. Annualized comparisons keep the approved manual cycle, wages and prices constant.

The manifest records the shift start of the selected cycle and times relative to it. Each motion knot is a triple of elapsed seconds, normalized route position and normalized lift height. Action labels distinguish pickup, loaded travel, waiting, drop and empty return, with a cause for modeled interruptions. The renderer varies its fixed camera, lighting and rack contents by seed and trial index. It places just the selected truck on a stylized ten-metre lane. A blocked aisle appears as a pause. The other trucks, true site scale, steering trajectories and physical contacts are outside this rendering.

The default render uses 144 frames at 12 fps, at 768 × 432. Preview uses 48 frames at 384 × 216. Override with `--frames` from 4 through 720 and `--fps` from 1 through 30. Rendering reserves at least one frame per action and distributes extra frames by duration, capping each weight at 45 seconds to keep long pauses from hiding short steps. Use per-frame labels for evaluation. Playback time cannot estimate measured cycle time.

Keep synthetic data separate from approved field runs. A synthetic manifest contains simulated measurements and no private clip, filename, pricing or operator identity. Validate any model on independent, reviewed real footage before relying on predictions. These files never dispatch equipment or update an approved calibration.

Run `BLENDER_DATASET=1 node --test dataset.test.mjs scenarios.test.mjs` with Blender, ffmpeg and ffprobe on the path to check rendering, decoding, timing, object boxes, stale output rejection and simulation parity.
