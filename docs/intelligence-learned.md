# Local neural strategy selection

Use `model="learned"` on the tabletop profile to try one route family. Keep `auto` as the default. In 352 synthetic trials, trying all three strategies found seven more valid paths than evaluating only the neural network's first choice.

The model selects `direct`, `lift` or `detour` from a bounded Cartesian scene and start point. It never outputs actuator commands. The [planner](intelligence-planner.md) constructs the selected path and checks its swept volume, workspace, grip transitions and speed. A rejected path yields no actions. The tabletop service also applies its separate grasp simulation. An application can display the model hash, selected policy and rejection reason together.

## Run the selector and path checks

From the repository root with Python 3.12 and NumPy 2.5.5 installed, run this example. It exercises the geometry only and requires no server.

```python
from robotics.intelligence import learned, planner

scene = {
    "bounds": [0.6, 0.4, 0.4],
    "pick": [0.15, 0.2, 0.04],
    "place": [0.45, 0.2, 0.04],
    "radius": 0.02,
    "obstacles": [[0.25, 0.15, 0, 0.30, 0.25, 0.30]],
}
start = [0.12, 0.10, 0.22]
choice = learned.select(scene, start)
result = planner.plan(scene, start, policy=choice)
print(learned.VERSION, choice, result["passed"], result["reason"])
```

The bundled weights choose `detour` in this example. Replacing the obstacle with `[0.25, 0, 0, 0.30, 0.4, 0.4]` blocks the entire width and height. The independent checks then reject the selected path.

## Training and evaluation

The network receives 26 features. The first two describe the tool envelope and obstacle count. Each of two route segments contributes 12 features about distance, travel height, projected obstruction, available space and the estimated cost of moving around or over a box. A 16-unit tanh hidden layer and three logits give 483 trainable parameters. The inference code verifies the SHA-256, policy order, dimensions and finite values before caching the weights.

The training script generated 1,536 tabletop scenes from seeds 23085–24620. The teacher ran all three strategies and ranked feasible candidates by simulated duration, distance and clearance. It found no candidate on 12 scenes. Their inputs and null labels remain in the training digest. The fit used the remaining 1,524 examples, with 588 direct, 129 lift and 807 detour labels. Only the fitting rows contributed normalization statistics. Training ran 320 full-batch Adam updates on cross-entropy loss. Development used seeds 12620–12719 in both scene families to check features before freezing the model.

The two evaluation ranges were excluded from training and development. The ordinary split uses 0–2 boxes. The clutter split changes the workspace dimensions and tool radius, draws 3–6 boxes and sometimes adds an impassable wall. The model selected once per scene without retries. The [recorded results](qualification/intelligence/selector.json) include all failures.

| Path planner | Ordinary scenes passed / 256 | Clutter scenes passed / 96 | Ordinary median / p95 (ms) | Clutter median / p95 (ms) |
|---|---:|---:|---:|---:|
| Auto, all three | 253 | 46 | 1.163 / 2.422 | 3.754 / 14.359 |
| Neural selection | 249 | 43 | 0.480 / 0.964 | 1.598 / 5.418 |
| Direct | 100 | 5 | 0.368 / 0.690 | 1.022 / 2.045 |
| Lift | 229 | 31 | 0.413 / 0.853 | 1.329 / 3.554 |
| Detour | 243 | 36 | 0.393 / 0.765 | 1.279 / 6.549 |

Across the 249 ordinary cases both methods passed, the neural choice averaged 0.943 m and auto averaged 0.935 m. On the 43 shared clutter passes they averaged 1.296 m and 1.294 m, respectively. The network matched the teacher's strategy on 233 of 253 and 41 of 46 cases where the teacher found a path. Of the disagreements, four ordinary and three clutter cases led to a rejected path. The others had valid alternatives. The report lists each such seed for replay.

Timing covers local CPU planning and replay, including feature extraction and warm inference for the learned strategy. Each method ran once per scene, in rotated order on a shared x86-64 host. The selector alone took a median 74 µs and 150 µs respectively. Scheduling and hardware affect timings. They exclude network, camera, database and grasp processing. A pass establishes geometric feasibility under the declared envelope model. Physical clearance, robot kinematics, manipulation success, visual understanding and end-to-end service latency require separate evidence.

## Reproduce

The commands write to fresh directories. Training has no effect on the active weights. Evaluation reads the pinned model. The comparison checks the regenerated weights before running the study.

```bash
export OPENBLAS_NUM_THREADS=1
python -m robotics.intelligence.learned_study train --out output/selector
cmp output/selector/learned.weights.json robotics/intelligence/learned.weights.json
python -m robotics.intelligence.learned_study evaluate --out output/assessment
python -m pytest -q tests/intelligence/test_learned.py
```

The evaluation directory contains a summary and both sets of individual scenes, strategy outcomes and distances. The summary binds the source files and each complete case file by SHA-256. The training artifact reproduced byte for byte on the recorded system with NumPy 2.5.5 and 2.3.5. Other math libraries may produce small numerical differences. The tests compare fitted parameters with a numerical tolerance and check paired outcomes separately from wall time. Reserve fresh cases for the next model revision now that these outcomes are known.
