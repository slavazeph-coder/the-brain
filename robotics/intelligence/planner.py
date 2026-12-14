"""Deterministic pick-and-place proposals and independent Cartesian replay.

Coordinates are metres in a zero-origin, z-up box. The swept volume is an
axis-aligned cube enclosing the tool AND payload, including during approach.
Neither a hardware trajectory nor an articulated arm model is produced.
"""
from __future__ import annotations

import heapq
import math

DT = 0.05
MAX_SPEED = 0.30
MAX_STEPS = 1024
POLICIES = ("direct", "lift", "detour")
_EPS = 1e-10
_GAP = 0.002


def _number(v, low: float, high: float, name: str) -> float:
    if type(v) not in (float, int) or not low <= v <= high:
        raise ValueError(f"{name} must be finite and in [{low}, {high}]")
    return float(v)


def _vec(v, length: int, name: str) -> list[float]:
    if not isinstance(v, list) or len(v) != length:
        raise ValueError(f"{name} requires {length} coordinates")
    return [_number(x, 0, 3, name) for x in v]


def _edge(bounds, p):
    return min(min(x, size - x) for x, size in zip(p, bounds))


def _endpoint(bounds, radius, p, name):
    point = _vec(p, 3, name)
    if _edge(bounds, point) < radius - _EPS:
        raise ValueError(f"{name} envelope exceeds workspace")
    return point


def validate_scene(scene: dict) -> dict:
    if not isinstance(scene, dict) or scene.keys() != {"bounds", "radius", "pick", "place", "obstacles"}:
        raise ValueError("scene requires exactly bounds, radius, pick, place, obstacles")
    bounds = _vec(scene["bounds"], 3, "bounds")
    radius = _number(scene["radius"], 0.001, 0.25, "radius")
    if min(bounds) <= 2 * radius:
        raise ValueError("workspace too small")
    pick = _endpoint(bounds, radius, scene["pick"], "pick")
    place = _endpoint(bounds, radius, scene["place"], "place")
    if math.dist(pick, place) < 0.001:
        raise ValueError("pick and place must differ by at least 1 mm")
    raw = scene["obstacles"]
    if not isinstance(raw, list) or len(raw) > 32:
        raise ValueError("expected at most 32 obstacles")
    obstacles = [_vec(b, 6, "obstacle") for b in raw]
    for box in obstacles:
        if not all(box[i] < box[i+3] <= bounds[i] for i in range(3)):
            raise ValueError("obstacles need ordered corners inside the workspace")
    return dict(bounds=bounds, radius=radius, pick=pick, place=place, obstacles=obstacles)


def validate_start(scene: dict, start: list) -> list[float]:
    scene = validate_scene(scene)
    return _endpoint(scene["bounds"], scene["radius"], start, "start")


def _sweep(a, b, box):
    """Exact minimum signed L-infinity gap along a segment to an AABB.

    Each of the six face gaps is affine in t. For their maximum to be <= d,
    the lower t bound from every decreasing line must fit under the upper
    bound from every increasing line, and t must lie in [0, 1]. Solving each
    pair for d gives the tightest bound without sampling the segment.
    """
    decreasing, increasing = [], []
    gap = -math.inf
    for i in range(3):
        dx = b[i] - a[i]
        lo, hi = box[i] - a[i], a[i] - box[i+3]
        if dx < 0:
            dx, lo, hi = -dx, hi, lo
        gap = max(gap, lo - dx, hi)
        if dx:
            decreasing.append((lo, dx))
            increasing.append((hi, dx))
    for lo, fall in decreasing:
        for hi, rise in increasing:
            gap = max(gap, lo + (hi - lo) * (fall / (rise + fall)))
    return gap


def _report(policy, actions, reason, distance, clearance, speed, **detail):
    return dict(policy=policy, passed=not reason, reason=reason or "ok",
                simulation_only=True, actions=[] if reason else actions, dt=DT,
                distance_m=distance, duration_s=len(actions)*DT,
                min_clearance_m=clearance, max_speed_mps=speed, **detail)


def replay(scene: dict, start: list, actions: list) -> dict:
    """Screen a complete proposal from an open gripper. Never dispatch it."""
    scene = validate_scene(scene)
    previous = _endpoint(scene["bounds"], scene["radius"], start, "start")
    if not isinstance(actions, list) or not 1 <= len(actions) <= MAX_STEPS:
        raise ValueError(f"expected 1 to {MAX_STEPS} actions")
    radius = scene["radius"]
    gap = _edge(scene["bounds"], previous) - radius
    transitions = 0
    distance = peak = 0.0
    reason = ""
    detail = {}
    checked = []
    for index, row in enumerate(actions):
        if not isinstance(row, list) or len(row) != 4:
            raise ValueError("expected [x, y, z, grip]")
        point = [_number(x, -3, 3, "action coordinate") for x in row[:3]]
        grip = _number(row[3], 0, 1, "grip")
        if grip not in (0, 1):
            raise ValueError("grip must be 0 or 1")
        checked.append([*point, int(grip)])
        delta = math.dist(previous, point)
        distance += delta
        peak = max(peak, delta / DT)
        gap = min(gap, _edge(scene["bounds"], point) - radius)
        if not reason and gap < -_EPS:
            reason = "workspace"
        for obstacle, box in enumerate(scene["obstacles"]):
            separation = _sweep(previous, point, box) - radius
            gap = min(gap, separation)
            if not reason and separation <= _EPS:
                reason = "collision"
                detail["obstacle_index"] = obstacle
        if not reason and delta > DT * MAX_SPEED + _EPS:
            reason = "speed"
        if grip != transitions % 2:
            target = scene["place"] if transitions else scene["pick"]
            if transitions >= 2:
                reason = reason or "extra_grip_change"
            elif delta > _EPS:
                reason = reason or "moving_grip_change"
            elif math.dist(point, target) > 1e-6:
                reason = reason or ("wrong_place" if transitions else "wrong_pick")
            transitions += 1
        if reason and "failed_step" not in detail:
            detail["failed_step"] = index
        previous = point
    if transitions != 2:
        reason = reason or "incomplete_transfer"
    return _report("replay", checked, reason, distance, gap, peak, **detail)


def _crosses(a, b, box, radius):
    """Intersect a 2D segment with the expanded footprint (closed slabs)."""
    t0, t1 = 0., 1.
    for i in range(2):
        lo, hi = box[i] - radius, box[i+3] + radius
        v = b[i] - a[i]
        if v == 0:
            if a[i] < lo or a[i] > hi:
                return False
            continue
        s, t = (lo - a[i]) / v, (hi - a[i]) / v
        t0 = max(t0, min(s, t))
        t1 = min(t1, max(s, t))
        if t0 > t1:
            return False
    return True


def _around(a, b, bounds, boxes, r):
    """A* on the visible corners of the horizontal obstacle cross-section."""
    def visible(p, q):
        return not any(_crosses(p, q, box, r + _EPS) for box in boxes)

    if visible(a, b):
        return [b]
    corners = set()
    for x0, y0, _, x1, y1, _ in boxes:
        for x in (x0-r-_GAP, x1+r+_GAP):
            for y in (y0-r-_GAP, y1+r+_GAP):
                if r <= x <= bounds[0]-r and r <= y <= bounds[1]-r:
                    corners.add((x, y, a[2]))
    frontier = [(math.dist(a, b), 0., a)]
    best = {a: 0.}
    parent = {}
    vertices = [b, *sorted(corners)]
    while frontier:
        _, cost, p = heapq.heappop(frontier)
        if cost > best[p]:
            continue
        if p == b:
            result = []
            while p != a:
                result.append(p)
                p = parent[p]
            return result[::-1]
        for q in vertices:
            updated = cost + math.dist(p, q)
            if updated < best.get(q, math.inf) and visible(p, q):
                parent[q], best[q] = p, updated
                heapq.heappush(frontier, (updated + math.dist(q, b), updated, q))
    # Keep the obstruction as replay evidence if the search cannot find a bypass.
    return [b]


def _leg(scene, a, b, policy):
    r = scene["radius"]
    ceiling = scene["bounds"][2] - r
    z = max(a[2], min(ceiling, b[2] + 0.04))
    boxes = scene["obstacles"]
    if policy == "lift":
        # Only raise over obstacles actually encountered, including a shelf
        # encountered at the new level. Replay also checks both vertical legs.
        for box in sorted(boxes, key=lambda box: box[2]):
            if box[2]-r <= z <= box[5]+r and _crosses(a, b, box, r):
                z = min(ceiling, box[5]+r+_GAP)
    p, q = (a[0], a[1], z), (b[0], b[1], z)
    if policy == "detour":
        active = [box for box in boxes if box[2]-r-_EPS <= z <= box[5]+r+_EPS]
        return [p, *_around(p, q, scene["bounds"], active, r), b]
    return [p, q, b]


def _candidate(scene, start, policy):
    actions = []
    current = start
    for grip, target in enumerate((scene["pick"], scene["place"])):
        for waypoint in _leg(scene, current, target, policy):
            steps = math.ceil(math.dist(current, waypoint) / (DT * MAX_SPEED))
            if len(actions) + steps + 1 > MAX_STEPS:
                return _report(policy, actions, "step_limit", 0., 0., 0.)
            for j in range(1, steps + 1):
                xyz = [a + (b-a) * (j / steps) for a, b in zip(current, waypoint)]
                actions.append([*xyz, grip])
            current = waypoint
        actions.append([*target, 1 - grip])
    return {**replay(scene, start, actions), "policy": policy}


def plan(scene: dict, start: list, *, policy: str = "auto") -> dict:
    """Propose, replay and rank by duration, distance, then clearance."""
    scene = validate_scene(scene)
    start = _endpoint(scene["bounds"], scene["radius"], start, "start")
    if policy != "auto" and policy not in POLICIES:
        raise ValueError("expected policy auto, direct, lift or detour")
    trials = [_candidate(scene, start, p) for p in (POLICIES if policy == "auto" else (policy,))]
    passed = [t for t in trials if t["passed"]]
    best = min(passed, key=lambda t: (t["duration_s"], t["distance_m"], -t["min_clearance_m"])) if passed else trials[0]
    return {**best, "candidates": [{k: v for k, v in t.items() if k != "actions"} for t in trials]}
