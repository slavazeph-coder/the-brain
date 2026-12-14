# Mobile robot route proposals

The mobile profile accepts an authored occupancy grid or a BrainSNN World Builder Nav2 export. It returns map-frame waypoints for a circular footprint. All checks are offline geometry checks.

## Try the sample

Run this Python code at the repository root.

```python
from robotics.intelligence import mobile

scene = {
    "kind": "mobile",
    "rows": [".......", "...#...", "...?...", ".......", "......."],
    "cell_size_m": 0.5,
    "origin_m": [0, 0],
}
for radius in (0.15, 0.55):
    route = mobile.plan(scene, [0.75, 1.25], [2.75, 1.25], radius)
    print(route["reason"], route["distance_m"], route["actions"])
```

The 0.15 m radius yields a 3 m route around an unknown cell. The 0.55 m radius yields `no_grid_route`. Send this same scene as a site revision for the API. Use `robot="mobile"`, `model="astar"`, `task="navigate"`, `start`, `goal` and `radius_m` in the plan request.

Grid rows run from highest to lowest map y. The origin is the lower left corner in metres. Each row uses `.` for free, `#` for occupied and `?` for unknown. Resolution is 0.01 to 1 m. Each side may contain up to 256 cells. Start and goal are `[x, y]` coordinates in metres. The positive footprint radius can be up to 2 m.

## Import World Builder evidence

Use `scene = mobile.from_nav2("path/to/export")` on the machine with the export. The helper packs the exact bytes of `nav2-map.json`, `nav2-map.pgm` and `nav2-map.yaml` as base64 strings under `scene["nav2"]`. The service accepts file contents only. Every import and subsequent plan passes those bytes through the existing [BrainSNN Nav2 reader](../robotics/world_worker/fleet_nav2.py). It checks the manifest, trinary pixel values, counts, frame orientation and artifact checksums. It interprets the grid from the manifest and PGM. The YAML file is checked by digest only.

The result retains manifest and PGM digests, source scene and optional cloud digests, scale basis and any comparison evidence. For authored grids, the revision digest covers the normalized map including its origin. File checksums identify bytes. They cannot establish who captured a scan, whether the reported scale is correct or whether the site has changed.

## Clearance rules

The direct start-to-goal segment is checked first. If blocked, the search expands at most one state per cell using A* on cardinal neighbours. Occupied cells, unknown cells and space outside the map block travel. The planner inflates obstacles by the disc footprint and uses a 0.1 micrometre numerical guard against boundary round-off. It retains path bends and the exact start and goal. A final continuous swept-disc check verifies every segment, including off-centre endpoint connections. Paths exceeding 2,048 waypoints are refused. Rejected plans return empty actions with a reason.

An off-centre connector or a cell centre can fail even when a different continuous path exists. The map does not capture current people, tracking error, steering limits or stopping distance. Actions are metre waypoints without timing or wheel commands. No ROS process or hardware motion starts.

Run `python -m pytest -q tests/intelligence/test_mobile.py` to check footprint changes, unknown corners, the Nav2 byte handoff, rejected tampering, maximum-size search and the grid inflation algorithm against the existing fleet clearance implementation.
