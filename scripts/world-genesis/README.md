# Compare the World Builder Reach trial in Genesis

In World Builder, open **Make a robot task**. Run **Reach a target** and save its workspace ZIP. The export includes the authored MJCF and the sampled setpoints and poses executed by MuJoCo. The replay imports the same built-in model into Genesis World and holds each recorded setpoint for the same interval. It reports both endpoints, sampled goal containment over the final 200 ms, and the largest pose difference across all 81 samples.

From the repository root, use Node 22 or later and a Python 3.12 virtual environment. This setup uses the CPU build of PyTorch and keeps simulator packages out of the BrainSNN web service.

On Ubuntu, install the headless OpenGL libraries first. Genesis 1.5.0 still
initializes an offscreen rasterizer during scene build when `show_viewer=False`,
even though this trial reads positions and produces no rendered observations.
The native CI job installs the same dependencies:

```sh
sudo apt-get update -qq
sudo apt-get install -y --no-install-recommends libegl1 libegl-mesa0 libgl1-mesa-dri libglu1-mesa
```

[Pinned visualizer build](https://github.com/Genesis-Embodied-AI/genesis-world/blob/v1.5.0/genesis/vis/visualizer.py)
· [Pinned rasterizer setup](https://github.com/Genesis-Embodied-AI/genesis-world/blob/v1.5.0/genesis/vis/rasterizer.py)

```sh
python3.12 -m venv .venv-genesis
. .venv-genesis/bin/activate
python -m pip install torch==2.10.0 --index-url https://download.pytorch.org/whl/cpu
python -m pip install genesis-world==1.5.0
python scripts/world-genesis/replay_tabletop.py \
  --workspace /path/to/robot-task.zip --out /path/to/reach-comparison.json
```

If the two engines disagree on sampled goal containment or exceed 5 mm maximum sample deviation, the command writes the full comparison and exits with status 1. The reader validates the bounded workspace entries and regenerates the known local scene before running the engine. The replay uses the observed poses in the supplied archive as its reference. Retain the original ZIP with the comparison.

## Reproduced locally

MuJoCo 4.0.1 WebAssembly and Genesis World 1.5.0 CPU, with seed 42, a 30 cm reach and 2,000 physics steps per run.

| Controller | MuJoCo final error | Genesis final error | Largest pose difference | Sampled goal hold |
|---|---:|---:|---:|---|
| Standard | <0.001 mm | <0.001 mm | <0.001 mm | Both reached |
| Limited travel | 171.00 mm | 171.00 mm | <0.001 mm | Both missed |

The first CPU scene build took 87 seconds. Cached builds took about 9 seconds and replay took 0.95 to 1.36 seconds. These timings cover an authored two-axis tabletop scene on x86-64 CPU. The local replay supports Reach; the browser batch also runs Push. Contact-rich agreement, physical accuracy, flight, policy training and RTX 4090 throughput are unverified here. A separately configured NVIDIA environment can request the CUDA backend with `--backend cuda`. [Pinned Genesis release](https://github.com/Genesis-Embodied-AI/genesis-world/releases/tag/v1.5.0) · [Parallel simulation reference](https://genesis-world.readthedocs.io/en/latest/user_guide/getting_started/parallel_simulation.html)

## Correct and independently retest Reach commands

The operator correction runner reuses that exact source-bound Reach task:

```sh
python scripts/world-genesis/correct_tabletop.py \
  --workspace /path/to/robot-task.zip --out /path/to/new-correction --backend cpu
```

It executes a baseline, derives at most three candidate X/Y command corrections
from observed error, selects using the fixed calibration interval, checks later
samples and reruns the selection in a fresh native process. Every native trial
gets its own scene. Only command setpoints change: the original scene, target,
initial state, judge and source recording remain fixed.

| Rule | Bound |
| --- | --- |
| Candidate count | At most 3 |
| Correction distance | At most 0.25 m per command, within original travel limits |
| Proposal/selection samples | 2.5–3.0 seconds |
| Separate validation samples | 3.05–4.0 seconds |
| Required mean improvement | At least 1 mm |
| Allowed per-sample regression | At most 1 mm |
| Independent retest deviation | At most 10 micrometres at sampled poses |

Later samples are held out from proposal and selection, but belong to the same
fixed scene and trajectory. They do not establish generalization to unseen
tasks or physical robots. A previously achieved goal must stay achieved.
`accepted` and `goalReached` are separate fields: an improvement can be accepted
while the task still misses its goal.

`finalResultId` identifies the outcome retained by the decision: the fresh retest
when a correction is accepted, otherwise the baseline. `goalReached` describes
that final result's sampled 200 ms goal hold. An already-successful baseline
therefore stays successful even when no correction is accepted or retested.
`baselineGoalReached` records the original outcome, while `retestGoalReached`
is `null` when no retest ran. A rejected retest can reach the goal without
replacing the baseline or becoming an accepted correction.

The fresh output directory retains the unchanged source ZIP, bounded action
files, sampled native poses, log hashes, all failed candidate records and the
final report. A failed candidate cannot be selected. Source mutation aborts
the run. Native failures retain `failure.json` and available diagnostics. Exit
status is 0 only for an accepted correction; a completed, unaccepted comparison
is retained with exit status 1.

`--backend cuda` refuses a CPU/device mismatch and never silently falls back.
Recorded runtime identity distinguishes the requested backend from the actual
initialized device. The CUDA path still needs a real RTX 4090 qualification.
Keep Genesis 1.5.0 / PyTorch 2.10 separate from the 4DAnything environment, whose
pinned upstream recipe uses PyTorch 2.6 / CUDA 12.4.

This loop uses simulator positions as its observations. It does not render
images, edit application code, train a policy, isolate customer tenants or
control a physical robot.

### Native qualification

After installing the separate CPU environment above and the app dependencies,
generate real limited and standard MuJoCo 4.0.1 WebAssembly episodes, run the
correction through native Genesis and independently check the saved evidence:

```sh
cd brainsnn-r3f-app
npm ci --no-audit --no-fund
node scripts/build-deformable.mjs --engine-only
cd ..
python scripts/world-genesis/qualify_correction.py \
  --backend cpu --out /path/to/new-native-qualification
```

The qualifier checks original source hashes, recorded actions, every native
trial, actual backend identity, independent retest agreement and the corrected
goal against the real standard-controller episode. Its receipt marks the run
qualified only when every check passes. CPU success does not qualify CUDA; the
same command must run with `--backend cuda` on the intended GPU before making
that claim. The native CPU job in World CI is separate from mocked orchestration
contracts and retains its full evidence artifact.

The local native correction run passed all nine checks with five completed
trials (baseline, three candidates and a fresh retest):

| Measurement | Observed result |
| --- | ---: |
| Baseline final error | 171.000187 mm |
| Corrected and retested final error | 0.000154 mm |
| Largest selected-versus-retest sample difference | 0 mm |
| Largest corrected-versus-standard MuJoCo sample difference | 0.000270 mm |

These are numerical results for the authored fixed scene, not physical robot
precision. The runner fixes `QD_NUM_THREADS`, `OMP_NUM_THREADS`,
`OPENBLAS_NUM_THREADS` and `MKL_NUM_THREADS` to 1 in each child environment and
records the compiler setting. An earlier automatic-thread compilation exited
with SIGKILL; its exact cause was not established. The one-thread run completed
without changing the actions, model, judges or correctness thresholds.
