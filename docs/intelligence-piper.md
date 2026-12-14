# PiPER position reach study

This optional check solves for the position of a single point on a simulated AgileX PiPER. It returns a verdict and residuals. It has no actuator outputs. PiPER-H, replacement hands, real load limits, orientation, collision between links or with objects, and control timing are outside the model.

## Reproduce the workshop test

```python
from robotics.intelligence import piper, planner
from robotics.intelligence.examples import SCENE, REQUEST

start = REQUEST["start"]
proposal = planner.plan(SCENE, start)
if proposal["passed"]:
    path = [[*start, 0], *proposal["actions"]]
    for base in ([0, 0, 0], [1, 1, 1]):
        print(piper.check(path, base))
```

The base translation is expressed in the scene's z-up metre frame. The model axes and scene axes are aligned. The initial point and each action row supply XYZ coordinates. The final grip value is checked for valid encoding only. The tool reference point is the common origin of the two closed finger bodies at local z = 0.13503 m on link6.

The solver starts at the upstream home posture, then uses the preceding numerical solution at each new sample. It uses the MuJoCo translational site Jacobian, a damped least-squares step and projection onto all six joint ranges. The acceptance threshold is 1 mm. The solver checks up to 80 postures on the first sample and 25 thereafter. A failure means no solution met tolerance within this budget. It stops at that sample. The reported maximum is across the checked prefix including any failing sample.

On MuJoCo 4.0.1, the example at the origin met the tolerance for all 57 samples, with a maximum position residual of 0.633 mm. Moving the simulated base to [1, 1, 1] m failed on sample zero. Samples are discrete. The study cannot establish continuous arm feasibility, a grasp, calibration accuracy or physical readiness.

## How Auto handles an unreachable detour

For a PiPER request with `model="auto"`, the service orders geometrically valid candidates by shortest duration, then shortest distance, then greatest clearance. It checks each path until one meets the position tolerance. A failure at sample zero stops the search because all candidates have the same starting point. If all attempted paths fail, the service preserves the first path and reports `position_ik_unresolved`. Explicit policy, learned, peer and replay requests keep their supplied or selected path.

The `candidates` list records geometric checks only. For Auto with a path, `reach_attempts` lists the policies and position checks in the order tried. The top-level `reach` describes the returned path. The separate grip test runs only once for a fresh plan, and a failed grip still fails the combined result.

```python
from robotics.intelligence.contracts import Piper
from robotics.intelligence.engine import Engine
from robotics.intelligence.examples import REQUEST, SCENE

request = Piper(**dict(REQUEST, robot="piper", base_m=[0.37, 0.34, 0], model="auto"))
result = Engine().compute(SCENE, request)
for attempt in result["reach_attempts"]:
    print(attempt["policy"], attempt["reach"]["failed_sample"])
print(result["policy"], result["passed"])
```

At this base the detour fails at sample 36. The lift resolves all 65 samples with a maximum position residual of 0.893 mm. Changing the base to [0.40, 0.13, 0] m leaves both routes unresolved.

## Model provenance

The [source XML](https://github.com/google-deepmind/mujoco_menagerie/blob/c78175e250ba36b0c131b8886bdce64eb77bb22a/agilex_piper/piper.xml) is the Menagerie AgileX PiPER model contributed by Omar Rayyan. Its SHA-256 is `acda99733d0fc09ec8f750cf14dd8e1548414d4e51ec670c8ed88def3b410a97`. Copyright 2024 RosenYin. The [MIT license](../robotics/intelligence/piper-LICENSE.txt) accompanies the derivative.

The embedded MJCF retains the six nested arm bodies' positions, orientations, joints, ranges and inertial elements. The base is fixed at the origin. A site replaces the two finger bodies. Assets, contacts, finger constraints, damping, actuation and all meshes are omitted. For a source check, the original XML was loaded after dropping its asset section and body geometries. Across 128 NumPy seed-17 uniformly sampled joint vectors within the upstream ranges, the derived site and the original closed finger origins agreed to machine precision.

Run `python -m pytest -q tests/intelligence/test_piper.py` to verify two frozen upstream reference points, joint limits, the workshop path, a changed base, a failed intermediate point and invalid inputs.
