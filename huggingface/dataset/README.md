---
license: mit
pretty_name: BrainSNN practice rooms
language:
- en
task_categories:
- robotics
tags:
- robotics
- path-planning
- navigation
- mobile-robots
- simulation
- genesis-world
- benchmark
size_categories:
- n<1K
configs:
- config_name: default
  data_files:
  - split: train
    path: data/rooms.jsonl
---

# BrainSNN practice rooms

Twelve small indoor rooms, each with a robot, a goal and the route [BrainSNN](https://www.brainsnn.com)'s planner
found, or the reason it found none. Every row also carries the room as a map that
[Genesis World](https://github.com/Genesis-Embodied-AI/Genesis) can run with real contacts, using the runner in
`genesis/run_room.py`.

The rooms come from two places in BrainSNN:

- **The robot game** ([play it](https://www.brainsnn.com/world/game.html?from=huggingface), or on
  [its Hugging Face Space](https://huggingface.co/spaces/slavazeph/brainsnn-robot-game)). Each scored level has
  its starting room and, where the player has to change something, the room after the moves a player makes to win.
  The pairs show how one moved object changes a route: moving the boxes out of a doorway cuts the route from
  17.1 m to 7.8 m.
- **The Workspace sample room**, an 18 m x 13 m training floor, driven to the same far corner by each of the
  five robot sizes BrainSNN plans for. The forklift does not fit through the start, which is the point of that row.

**These rooms are authored, not captured.** Nobody filmed them. They hold no people, faces, number plates or
private interiors, and their sizes are exact because they were typed in. They are practice and test material, not
measurements of real buildings.

## Rows

| id | room | robot | route |
| --- | --- | --- | --- |
| `game-first-start` | Home: living room and kitchen | Robot vacuum | 7.8 m, 3 stars |
| `game-make-room-start` | Home, with moving boxes in the doorway | Robot vacuum | 17.1 m, 0 stars (the long way round) |
| `game-make-room-solved` | Home, boxes moved 1 m right and 1 m back | Robot vacuum | 7.8 m, 3 stars |
| `game-fit-start` | Shop storeroom | Mobile robot, 0.85 x 1.0 m | none: the rolling shelf cuts it off |
| `game-fit-solved` | Shop storeroom, rolling shelf moved | Mobile robot | 10.1 m, 3 stars |
| `game-before-after-start` | Home | Robot vacuum | 7.8 m; reachable floor 29.3 m² |
| `game-before-after-solved` | Home, kitchen island moved 1.5 m | Robot vacuum | 7.8 m; reachable floor 30.9 m², 2 stars |
| `workspace-sample-cleaner` | Studio 01 / training floor | Cleaning robot, 0.58 x 0.68 m | 26.0 m |
| `workspace-sample-vacuum` | Studio 01 / training floor | Robot vacuum, 0.35 x 0.35 m | 26.0 m |
| `workspace-sample-amr` | Studio 01 / training floor | Mobile robot, 0.85 x 1.0 m | 26.0 m |
| `workspace-sample-humanoid` | Studio 01 / training floor | Humanoid envelope, 0.7 x 0.6 m | 26.0 m |
| `workspace-sample-forklift` | Studio 01 / training floor | Compact forklift, 1.1 x 2.4 m | none: the start is blocked at this size |

## Columns

| column | meaning |
| --- | --- |
| `id` | Row name; `genesis/run_room.py` takes it as its first argument. |
| `source` | `robot-game` or `workspace-sample`. |
| `room` | The room's name. |
| `level`, `variant` | Game rows only: the level and `start` or `solved`. |
| `moves` | Game rows: where the player moved things, `{object_id: {x, z}}` in metres. Empty for a starting room. |
| `robot` | Name, `width` and `depth` in metres, `speed` in m/s, and the safety `margin` the planner keeps. |
| `goal` | Where the robot has to get to, `{x, z}` in metres. |
| `reached` | Whether the planner found a route. |
| `reason` | Why not, in plain words, when `reached` is false. |
| `route_m`, `travel_s` | Route length and the time at the robot's speed. |
| `reachable_area_m2` | Floor the robot's footprint can reach from its start. |
| `clearance_m` | Game rows: the smallest gap between the robot's footprint and anything, along the route. |
| `stars` | Game rows: the stars that room earns in the game (0 to 3). |
| `objects` | How many objects the room has. |
| `genesis_map` | The room as BrainSNN exports it for Genesis (schema `brainsnn.genesis-scene.v1`): floor, start, every object as a box (`x`, `z` corner, `w`, `d`, `h` in metres), the robot, the route as points, and the plan. Rows without a route keep the room with an empty route. |

Coordinates are BrainSNN's: metres, the floor in x and z, y up, the origin at one corner of the room.

## Load it

```python
from datasets import load_dataset

rooms = load_dataset("slavazeph/brainsnn-practice-rooms", split="train")
row = rooms.filter(lambda r: r["id"] == "game-make-room-solved")[0]
print(row["route_m"], len(row["genesis_map"]["route"]), "route points")
```

## Run a room in Genesis World

```bash
pip install torch --index-url https://download.pytorch.org/whl/cpu   # or the CUDA build on an NVIDIA GPU
pip install genesis-world                                             # 1.5 or later
python genesis/run_room.py game-first-start --cpu --strict --report report.json
```

`run_room.py` is the exact Python file the BrainSNN Workspace downloads as "a physics test for Genesis World",
reading its map from `data/rooms.jsonl` instead of from a string inside the file. It rebuilds the room, drives a
cylinder as wide as the robot's corners along the route with a look-ahead follower, and reports whether it
finished, how far it strayed and what it touched. `--strict` exits with code 3 on a touch or an unfinished route.
A row without a route is refused with its reason.

## How it was made, and what it is not

- **Made by** `scripts/huggingface/build-dataset.mjs` in
  [the BrainSNN repository](https://github.com/slavazeph-coder/the-brain), from the code the site runs: the game's
  rooms and rules (`public/world/game-core.mjs`), the planner (`core.mjs`) and the Genesis exporter
  (`genesis-export.mjs`). Running it again rebuilds these files byte for byte.
- **The planner** is BrainSNN's conservative grid planner: 4-connected, with the robot's footprint radius plus its
  margin kept clear of every box. Routes hug obstacles at about that distance. It is a geometric plan, not a
  controller.
- **Not physics, not a safety result.** The planner knows nothing about mass, friction, wheel slip or sensors.
  Genesis adds contacts and a speed-holding follower, still with a cylinder, not your robot. A pass here is a reason
  to test on a real robot, not a substitute for one.
- **Small on purpose.** Twelve rows are enough to check a planner, a simulator setup or a route-comparison tool
  against known answers. They are not a training set.

## License

MIT, as the BrainSNN repository. Questions and pilots: [brainsnn.com/companies](https://www.brainsnn.com/companies/?from=huggingface).
