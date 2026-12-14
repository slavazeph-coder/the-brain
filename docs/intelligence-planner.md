# Tabletop transfer proposals

The planner compares simulated pick-and-place paths for one tool with a fixed orientation. An independent replay function checks the same geometry and grip sequence for a locally generated path or an imported proposal. No device drivers are involved.

Run this example at the repository root.

```python
from robotics.intelligence.planner import plan, replay

scene = {
    "bounds": [0.60, 0.40, 0.40],
    "pick": [0.15, 0.20, 0.04],
    "place": [0.45, 0.20, 0.04],
    "radius": 0.02,
    "obstacles": [[0.25, 0.11, 0, 0.30, 0.29, 0.18]],
}
start = [0.12, 0.10, 0.22]
proposal = plan(scene, start)
for trial in proposal["candidates"]:
    print(trial["policy"], trial["reason"], trial["duration_s"])
if proposal["passed"]:
    print(replay(scene, start, proposal["actions"]))
```

The low straight path hits the box. Lifting above it takes 3.20 simulated seconds. Routing around it takes 2.80 seconds for 56 action rows and 0.765 m of travel. The closest separation along that path is 2 mm in the supplied geometry. These numbers describe an authored example.

## Scene and action contract

Use a single right-handed, z-up coordinate frame in metres. The workspace runs from zero to `bounds`, up to 3 m per axis. Set `radius` between 0.001 and 0.25 m to bound both the tool and payload in a cube of side `2 * radius`. Its centre must stay at least that distance from the workspace boundary. Pick and place points must differ by at least 1 mm. Supply up to 32 solid boxes as `[xmin, ymin, zmin, xmax, ymax, zmax]`. Represent unobserved areas as obstacles. Space omitted from the obstacle list is treated as clear.

Every action row is `[x, y, z, grip]`, one absolute target per 50 ms tick. Start open. An accepted transfer closes once at the pickup point, then opens once at the destination. Switching requires a stationary tick and a position within one micrometre of the corresponding target. At most 1,024 rows may be replayed. Each segment has a 0.30 m/s translation limit. The clock describes simulated movement, independent of the compute time.

## Planning and replay

Each strategy handles the approach and transfer separately. It moves vertically to a travel height, crosses, then descends to the endpoint. The nominal travel height is the higher of the current altitude and 4 cm above the endpoint, capped at the workspace ceiling minus the envelope radius.

- `direct` follows the straight crossing at nominal height.
- `lift` raises the crossing over intersected boxes when the ceiling permits.
- `detour` uses A* on visible obstacle corners at nominal height. Its candidate corners include an extra 2 mm gap beyond the swept envelope.
- `auto` replays all three, discards failures and ranks survivors by duration, distance and then clearance.

Replay computes continuous separation along every segment, including movement from the initial pose to the first row. It minimizes the largest signed face gap to each obstacle along that segment and subtracts the cube radius. This gives an axis-aligned clearance in the infinity norm. Contact with an obstacle fails. A negative value indicates overlap or a boundary breach. The reported minimum includes the workspace boundary. Failed proposals include a reason and empty actions. A collision also records the first offending step and obstacle index, both zero-based. Malformed input raises `ValueError`.

Failure means the tested strategies did not yield a valid transfer. Further routes may exist. Passing the check establishes only geometric and sequence consistency for the supplied scene. The planner does not model links, joint limits, acceleration, grasp forces, load motion, tracking errors or moving obstacles. Contact evidence from the separate grasp study remains specific to its own fixture.

Run `python -m pytest -q tests/intelligence/test_planner.py` to check the example, obstructed transfers, speed and grip failures, tangency, thin obstacles between ticks and seeded comparisons against an independent intersection calculation.
