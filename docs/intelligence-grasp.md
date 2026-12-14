# How often did the virtual gripper hold the block?

A fixed 4.8 N preload held the block in 18 of 24 new stress cases. The adaptive controller held it in 17. Both improved on the original feedback and spiking controllers in this MuJoCo fixture. The fixed controller remains the stronger baseline for hold rate in this sample.

| Controller | Original development cases | Original held-out cases, replayed | New stress cases |
| --- | ---: | ---: | ---: |
| Feedback | 4/4 | 0/8 | 4/24 |
| Spiking neural network | 4/4 | 0/8 | 4/24 |
| Fixed preload | 4/4 | 8/8 | 18/24 |
| Adaptive preload | 4/4 | 8/8 | 17/24 |

The [per-trial record](qualification/embodied/grasp-screen.csv) includes all 144 runs, including every drop. All runs completed. No control sample exceeded the 8 N limit per pad.

The main improvement came from applying preload. Adaptation changed the trade-off. Across the 17 stress cases both preload controllers passed, adaptive control reduced mean total normal impulse from 35.09 to 31.24 N·s, about 11%. It reduced mean integrated contact slip from 8.85 to 8.21 mm and increased the mean of the peak pad forces from 4.81 to 5.15 N. On the 12 earlier cases, adaptive control caused slightly more mean slip, 6.37 versus 5.99 mm. A dropped object stops exerting force, so paired averages include only mutual successes.

The largest practical concern is loss of grip when friction changes. In stress case 1872765169, a 60.2 g block with friction dropping from 0.9879 to 0.1162 stayed up under fixed preload and fell under adaptive control. Six more cases defeated all four policies.

## Check one proposed pickup

From the repository root with the native requirements installed, call the same function used by the robot planning service.

```python
from robotics.intelligence.grasp import simulate_grasp

for name in ("feedback", "snn", "fixed", "adaptive"):
    result = simulate_grasp(name, mass_kg=0.12, friction=0.25)
    print(name, result["passed"], result["slip_mm"], result["peak_force_n"])
```

This screen uses seed 7 and **constant** friction. The fixture is a 36 × 36 × 50 mm block held between two compliant fingers. Only mass (0.03–0.30 kg) and sliding friction (0.05–1.5) change in the API call. The result includes hashes of source files, the MuJoCo model, the task and the control trace. Missing native physics raises an exception.

The separate Cartesian planner checks movement through a virtual workspace. The grip test does not simulate that movement, the geometry of a particular print, a PiPER arm or any physical robot. Neither a pass nor a hash verifies real-world handling.

## Controller and scoring

The experiment keeps the [original native simulator, task judge and comparison controllers](world-embodied-control.md). A trial runs for four simulated seconds at 1 ms integration steps. The controller consumes the preceding observation every 20 ms. The support lowers from 0.70 to 0.90 seconds. A hold requires the block centre to stay at least 55 mm high at every sample from 0.90 seconds onward and both pads to carry at least 0.01 N at the end. A pass also requires no sampled pad-force violations. Unsampled peaks can occur between observations.

Both new controllers approach at 0.15 N until sensed contact, then ramp to 4.8 N. With touch disabled they start the ramp at 0.28 seconds. The adaptive policy filters pad shear, reduces effort gradually once it senses load, and raises its force reserve when slip exceeds 5 mm/s. Its command is capped at 6 N. Only ideal simulated normal force, shear, slip, visible downward speed and the fixture clock enter the new policy. It receives no mass, friction, disturbance time, seed, case identity or target score. The new policies ignore hinge angles, so their no-proprioception replays repeat the same inputs.

The three earlier settings were public during development. Their four sensory variants include the full input and three one-at-a-time omissions. These replays are regression checks. The separate stress protocol crosses three mass bands, four final-friction bands and two camera conditions. Its hash-based generator also varies initial offset, starting friction and disturbance time. We fixed the generator before controller development and kept the same controller parameters after viewing the results. The study covers one simulated body and one shape. It provides no estimate of fleet reliability.

## Reproduce the comparison

Use fresh output names. The runner preserves errors, writes every requested row and returns a nonzero status if any simulation could not run. An ordinary physical drop within the simulation counts as a completed, unsuccessful trial.

```bash
python -m pip install -r robotics/embodied/requirements-physics.txt pytest==9.2.0
python -m pytest tests/intelligence/test_grasp.py -q
python -m robotics.intelligence.grasp_study --output output/grasp-study.json --csv output/grasp-study.csv
sha256sum output/grasp-study.json output/grasp-study.csv
```

Recorded on Linux x86-64, Python 3.12.16, NumPy 2.5.5, MuJoCo 4.0.1. Floating-point traces may differ across hosts. The full JSON contains task parameters, simulation metrics and trace digests. The checked-in CSV retains the individual results and trace digests.

| Input or output | SHA-256 |
| --- | --- |
| Normalized cases including sensory variants | `c3b1683c0905530c9fe2f4ebb59a34d5a47c87d3182dce57cbaa415cb00519a8` |
| Source manifest for controller, fixture wrapper, contracts and physics | `ff9f3360016a38733f874b1f19b02eb1a9700804c92a27a45c6a3482eb35b7f8` |
| Full JSON | `140ed34f5e27e287db16f10c9adc198b3edf97c39198f3c8cc7f8e2fa90c5685` |
| Per-trial CSV | `9489b874500c2ae4afbbb37f46ffeeb5ad691a0e36999d9d5bae9625cc0ae11f` |
