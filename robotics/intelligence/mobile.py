"""Static route proposals on authored or byte-bound BrainSNN Nav2 grids."""
from __future__ import annotations

import base64
import heapq
import json
import math
from pathlib import Path
from tempfile import TemporaryDirectory

from robotics.world_worker.fleet_learning import GridScene
from robotics.world_worker.fleet_nav2 import (
    MapBundle, digest, load_nav2_map, read_bound, swept_disc_clear, world_point_clear,
)

_MAX_SIDE = 256
_MAX_POINTS = 2048
_FILES = {"nav2-map.pgm": 66000, "nav2-map.json": 300000, "nav2-map.yaml": 100000}


def _point(value):
    if (not isinstance(value, list) or len(value) != 2 or
            any(type(x) not in (float, int) or not -1e8 <= x <= 1e8 for x in value)):
        raise ValueError("Expected bounded [x, y] map coordinates in metres")
    return [float(x) for x in value]


def from_nav2(folder: str | Path) -> dict:
    """Pack a local World export for the API. No paths cross the boundary."""
    files = {name: base64.b64encode(read_bound(Path(folder)/name, limit)).decode("ascii")
             for name, limit in _FILES.items()}
    return validate_scene({"kind": "mobile", "nav2": files})


def _nav2(files) -> MapBundle:
    if not isinstance(files, dict) or files.keys() != _FILES.keys():
        raise ValueError("Expected all three BrainSNN Nav2 files")
    with TemporaryDirectory() as directory:
        for name, limit in _FILES.items():
            encoded = files[name]
            if not isinstance(encoded, str) or len(encoded) > 4*((limit+2)//3):
                raise ValueError("Invalid or oversized Nav2 artifact")
            raw = base64.b64decode(encoded, validate=True)
            if len(raw) > limit or base64.b64encode(raw).decode("ascii") != encoded:
                raise ValueError("Invalid or oversized Nav2 encoding")
            (Path(directory)/name).write_bytes(raw)
        try:
            bundle = load_nav2_map(Path(directory))
        except (ValueError, KeyError, TypeError, AttributeError, OverflowError, RecursionError) as exc:
            raise ValueError("Invalid BrainSNN Nav2 export or file checksums") from exc
    if (max(bundle.scene.width, bundle.scene.height) > _MAX_SIDE or
            not bundle.basis.isprintable() or len(bundle.basis) > 256):
        raise ValueError("Nav2 dimensions or scale description exceed mobile limits")
    return bundle


def _decode(scene):
    if not isinstance(scene, dict) or scene.get("kind") != "mobile":
        raise ValueError("Expected mobile scene")
    if scene.keys() == {"kind", "nav2"}:
        bundle = _nav2(scene["nav2"])
        return {"kind": "mobile", "nav2": dict(scene["nav2"])}, bundle
    if scene.keys() != {"kind", "rows", "origin_m", "cell_size_m"}:
        raise ValueError("Expected rows, origin_m and cell_size_m or a Nav2 bundle")
    rows = scene["rows"]
    if (not isinstance(rows, list) or not 1 <= len(rows) <= _MAX_SIDE or
            any(not isinstance(row, str) or not 1 <= len(row) <= _MAX_SIDE for row in rows)):
        raise ValueError("Expected a nonempty grid no larger than 256 by 256")
    s = scene["cell_size_m"]
    if type(s) not in (int, float) or not .01 <= s <= 1:
        raise ValueError("Expected cell_size_m from .01 to 1 metre")
    origin = _point(scene["origin_m"])
    grid = GridScene(tuple(rows), float(s))
    result = dict(kind="mobile", rows=list(rows), cell_size_m=float(s), origin_m=origin)
    revision = digest(json.dumps(result, sort_keys=True, separators=(",", ":")).encode())
    return result, MapBundle(grid, (origin[0], origin[1]+grid.height*s),
                             revision, "", grid.fingerprint, None, grid.evidence)


def validate_scene(scene: dict) -> dict:
    return _decode(scene)[0]


def _blocked(grid: GridScene, radius: float) -> list[int]:
    """Inflate closed blocked cell rectangles for centre-to-centre grid search.

    Bit c of each row represents column c. The closest face of a cell k
    columns away lies (k - .5) cell widths from our centre. Compute all
    horizontal spans once, then union the relevant spans over vertical offsets.
    A continuous swept-disc replay remains authoritative.
    """
    size = grid.cell_size_m
    extent = math.floor(radius/size + .5)
    rows = [sum(1 << x for x, c in enumerate(row) if c != ".") for row in grid.rows]
    dilated = [rows]
    for _ in range(extent):
        dilated.append([mask | (mask << 1) | (mask >> 1) for mask in dilated[-1]])
    bad = list(dilated[extent])
    for dy in range(1, extent+1):
        vertical = (dy-.5)*size
        dx = math.floor(math.sqrt(max(0., radius**2-vertical**2))/size + .5)
        line = dilated[min(dx, extent)]
        for row in range(grid.height-dy):
            bad[row] |= line[row+dy]
            bad[row+dy] |= line[row]
    return bad


def _route(bundle, start, goal, radius):
    grid = bundle.scene
    blocked = _blocked(grid, radius)
    inset = math.ceil(radius/grid.cell_size_m - .5)

    def available(x, y):
        return (inset <= x < grid.width-inset and inset <= y < grid.height-inset
                and not (blocked[y] & (1 << x)))

    source, target = bundle.cell_from_pose(*start), bundle.cell_from_pose(*goal)
    if not available(*source) or not available(*target):
        return None, 0

    def heuristic(x, y):
        return abs(x-target[0]) + abs(y-target[1])

    # Unit edges, consistent Manhattan heuristic, at most width × height pops
    # with new information. Prefer lower remaining distance on equal totals.
    frontier = [(heuristic(*source), 0, source)]
    cost = {source: 0}
    parents = {}
    expanded = 0
    while frontier:
        _, neg_steps, node = heapq.heappop(frontier)
        if -neg_steps != cost[node]:
            continue
        expanded += 1
        if node == target:
            nodes = [target]
            while nodes[-1] != source:
                nodes.append(parents[nodes[-1]])
            nodes.reverse()
            # Keep bends, preserving the exact path, plus the two off-centre ends.
            bends = [b for a, b, c in zip(nodes, nodes[1:], nodes[2:])
                     if a[0] != c[0] and a[1] != c[1]]
            path = [start]
            for point in [bundle.centre(*n) for n in (source, *bends, target)] + [goal]:
                if point != path[-1]:
                    path.append(point)
            return path, expanded
        x, y = node
        steps = 1-neg_steps
        for near in ((x-1, y), (x+1, y), (x, y-1), (x, y+1)):
            if available(*near) and steps < cost.get(near, math.inf):
                cost[near] = steps
                parents[near] = node
                heapq.heappush(frontier, (steps+heuristic(*near), -steps, near))
    return None, expanded


def plan(scene: dict, start: list, goal: list, radius_m: float) -> dict:
    """Return ROS map-frame metre waypoints, with no velocities or commands."""
    _, bundle = _decode(scene)
    start, goal = tuple(_point(start)), tuple(_point(goal))
    if type(radius_m) not in (int, float) or not 0 < radius_m <= 2:
        raise ValueError("Expected positive radius_m up to 2 metres")
    # Guard against round-off at closed obstacle boundaries, even far from zero.
    radius = radius_m + 1e-7
    result = dict(
        passed=False, simulation_only=True, actions=[], distance_m=0., policy="astar",
        radius_m=radius_m, expanded=0, frame_id="map", units="m",
        source=dict(kind="nav2" if "nav2" in scene else "authored",
                    revision_sha256=bundle.revision_sha256, pgm_sha256=bundle.pgm_sha256 or None,
                    scene_sha256=bundle.source_scene_sha256, cloud_sha256=bundle.source_cloud_sha256,
                    basis=bundle.basis, comparison_evidence=bundle.comparison_evidence),
    )
    for point, label in ((start, "start"), (goal, "goal")):
        if not world_point_clear(bundle, *point, radius):
            return dict(result, reason=f"blocked_{label}")
    if swept_disc_clear(bundle, start, goal, radius):
        route = [start, goal] if goal != start else [start]
    else:
        route, result["expanded"] = _route(bundle, start, goal, radius)
        if route is None:
            return dict(result, reason="no_grid_route")
        if len(route) > _MAX_POINTS:
            return dict(result, reason="waypoint_limit")
        if not all(swept_disc_clear(bundle, a, b, radius) for a, b in zip(route, route[1:])):
            return dict(result, reason="sweep_refused")
    return dict(result, passed=True, reason="ok", actions=[list(p) for p in route],
                distance_m=math.fsum(math.dist(a, b) for a, b in zip(route, route[1:])))
