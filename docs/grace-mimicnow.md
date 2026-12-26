# Compare Grace’s reviewed delivery timing with a G1 simulation

This optional offline check pairs two **operator-selected** reference motions with the outbound and return windows of a hotel task. It can reveal a tracking failure, a close approach to a termination threshold or a motion that takes longer than the recorded window. Grace keeps this evidence separate from the hotel’s wheeled robot comparison and savings.

## Run the comparison

1. Record a complete round trip in [Grace’s hotel demo](https://www.brainsnn.com/connect/replay/). Review pickup, handoff and return, then export the task report. A sample run is ineligible.
2. Obtain an authorized, local JSON result from the upstream [MimicNow evaluator](https://github.com/wangyenjen/MimicNow/blob/5b88138e0ceebb16f29b692da0d216090c216c86/scripts/evaluate.py). Select two names in `per_clip_precise` after reviewing what the references depict. Permission to use the code does not grant rights to the [gated BONES-SEED data](https://github.com/wangyenjen/MimicNow/blob/5b88138e0ceebb16f29b692da0d216090c216c86/tools/README.md).
3. From the BrainSNN checkout with Python 3 and Node 22.6 or later, replace the example paths and motion names below.

```sh
python3 scripts/grace_mimicnow.py --trial task.json --evaluation eval_seed0.json \
  --outbound 'selected_loaded_walk' --return-clip 'selected_empty_walk' \
  --out g1-review.json
```

The script reads only the two local reports and code in the checkout. It declines to overwrite an existing output. The task report is capped at 2 MiB and the G1 evaluation at 128 MiB. No video, credentials, weights, simulator, network access or additional Python packages are needed.

## Read the result

- `retestFirst` prioritizes failed legs, then flagged legs with larger termination margins. A value above 0.8 flags a reference approaching the evaluator’s pelvis height or tilt limit. Grace preserves upstream failure labels and checks the counts, steps and failure timestamps.
- Each leg starts at the reviewed video marker. The evaluator counts 50 control steps per second. `nominalSpareSec` subtracts the full reference duration from that leg’s window. A negative value means the reference would overrun it. The window includes pauses. Image change may come from camera movement.
- `reviewVideoAtSec` is a suggested scrub position when the reported failure time fits in the same unscaled window. It does not establish that a person or robot failed in the video.
- Digests identify the two input files and selected names. The trial digest uses the browser’s canonical hash. Video and checkpoint hashes are reported by the inputs. The original assets, report authorship and the semantic match of the motions are unverified.

The check extracts no G1 joints from video and runs no policy training or physics. Even an empty retest list provides no evidence of grasping, clearance, real-world performance or financial savings. No output can authorize hardware.

Run the format and failure tests with `python3 -B scripts/grace_mimicnow_test.py`. These use synthetic evaluation records.
