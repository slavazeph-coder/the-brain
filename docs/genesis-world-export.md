# Physics test for Genesis World

Status: 30 November 2026. Workspace → Save and share → **Download a physics test for Genesis World**.

## What it is

[Genesis World](https://github.com/Genesis-Embodied-AI/genesis-world) is an open-source robot physics simulator
(Apache 2.0; 1.0 in May 2026, 1.5.0 on PyPI in November 2026). It runs in Python on a GPU or a CPU. It does not run in a
web browser, so it cannot draw the Workspace room; the room stays three.js (`src/world/room-renderer.js`).

What Genesis adds is the part BrainSNN's planner leaves out. The planner is geometric: a circle the size of the robot's
corners, in-place turns, no dynamics. The export (`public/world/genesis-export.mjs`) writes one Python file that
rebuilds the reviewed room in Genesis World and drives the robot along BrainSNN's route with mass, speed and
contacts. It then reports:
- whether the robot finished, and how long it took against the plan;
- how far it strayed from the route;
- what it touched, and when;
- any no-go zone it entered.

The file runs on the customer's own machine. Nothing runs on BrainSNN's servers, and the Workspace page loads the
exporter only when someone asks for it.

```
pip install torch            # first; with no NVIDIA GPU, the CPU build is far smaller:
                             #   pip install torch --index-url https://download.pytorch.org/whl/cpu
pip install genesis-world    # Genesis World 1.5 or later, Python 3.12 to 3.14
python brainsnn-<room>-genesis.py                   # GPU if there is one, otherwise the CPU
python brainsnn-<room>-genesis.py --video run.mp4   # also films it (headless Linux: PYOPENGL_PLATFORM=egl)
python brainsnn-<room>-genesis.py --strict          # exit code 3 if it touched anything or did not finish (for CI)
```

Other options: `--viewer` (the Genesis window), `--speed`, `--max-seconds`, `--report FILE.json` (schema
`brainsnn.genesis-run.v1`) and `--cpu`.

For robot arms, `scripts/world-genesis/README.md` does the other half: it replays the Workspace's tabletop Reach trial
in Genesis World and compares it with the MuJoCo recording.

## How the room is built

- **Map:** the same reviewed map as every other export. A generated or unreviewed map is refused (`planningGate`).
- **Route:** the last route run in the Workspace. If there is none, the floor-coverage route for the chosen robot.
- **Turning the room into Genesis:** BrainSNN maps are y-up with the floor in x and z; Genesis is z-up. The file turns
  the room a quarter turn about x and shifts it by the depth, so it is not mirrored.
- **Walls:** a solid wall on every floor edge, just outside the floor, so the floor area stays exactly the map's.
- **Obstacles:** solid boxes with the measured footprint and height.
- **Unknown areas:** solid, at least 1 m high, as the planner treats them.
- **No-go zones:** not solid; the report says if the robot entered one.
- **Robot:** a cylinder as wide as the robot's corners (the planner's footprint) with a low-friction base. A look-ahead
  follower with speed feedback holds the commanded speed, as driven wheels do, up to twice that against resistance. To
  test a real robot, replace `build_robot()` and `drive_step()` in the file.

## Verified here

Genesis World 1.5.0 on the CPU of a container with no GPU (Mesa EGL for rendering). First run with PyTorch 2.15 from
PyPI (CUDA build, 7.4 GB installed); both Genesis tests re-run and pass with the CPU-only build (2.15.0+cpu, 3.0 GB
for the whole environment, 74 s for the two tests). The room is the
practice room; the robot is the cleaning robot (0.58 × 0.68 m, 0.3 m/s).

| Run | Result |
| --- | --- |
| Route to the far corner (26.0 m) | Finished in 86.3 s simulated against 86.7 s planned. Strayed at most 0.149 m (0.013 m on average). Touched nothing. Under 90 s of computer time, including a 72 s time-lapse video. |
| The same room with a route forced through Equipment bank A | Stopped at the cabinet: "Touched: Equipment bank A (first at 9.7 s)", 32% of the way along, exit code 3 with `--strict`. |
| The file downloaded from the Workspace in Chromium, run unchanged | Ran (capped at 60 s simulated). |
| Floor-coverage route (1,152 m) | Finished in 3,683.5 s simulated against 3,841.6 s planned: the look-ahead cuts corners slightly, and the plan's time ignores turning. Strayed at most 0.181 m (0.011 m on average). Touched nothing. 309 s of computer time, including the time-lapse. |

## Tests

- `tests/world/genesis-export.test.mjs` runs in CI without Genesis. The file imports only the Python standard library
  at module level, so plain `python3` loads it and checks:
  - map names with quotes and backslashes survive intact;
  - the four walls and their lengths;
  - the turn into z-up is not mirrored;
  - the follower finishes the route within 0.2 m and about the planned time on an ideal base;
  - the Workspace button and the offline cache entry.
- `tests/world/test_genesis_export.py` runs the export in Genesis World itself: the planned route runs clear, and the
  route through a cabinet is caught. It skips where Genesis is not installed. The
  World Genesis physics test workflow (`.github/workflows/world-genesis-export.yml`) installs it on the CPU-only
  PyTorch build (about 3 GB in all, the two runs take about 75 s) and sets `BRAINSNN_GENESIS_REQUIRED=1`, so there a
  missing Genesis fails instead of skipping. It runs when the exporter, the planner or these tests change.
- `tests/world/browser_smoke.py` downloads the file from the Workspace and checks it.

## What it is not

- The room is the planning map (boxes), not the captured surfaces.
- The robot is not your robot's model or controller.
- Physics settings are Genesis defaults with a low-friction base. A clear run is evidence about this map and this
  route; it does not certify safety.

## Not done, needs an owner decision

**Running Genesis on BrainSNN's servers.** For example, a "Run in physics" button that returns the report and the
video. That needs a GPU worker, and every run would cost money. The CPU numbers above suggest a CPU worker could handle
short routes. A full cleaning route would take minutes of computer time per run.
