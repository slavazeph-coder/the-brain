"""Independent replay controls for the tabletop planning API."""
import copy
import json
import math
import random

import pytest

from robotics.intelligence import planner


START = [.12, .10, .22]
SCENE = {
    "bounds": [.6, .4, .4], "pick": [.15, .2, .04], "place": [.45, .2, .04],
    "obstacles": [[.25, .11, 0, .3, .29, .18]], "radius": .02,
}


def test_pick_then_place():
    scene = copy.deepcopy(SCENE)
    result = planner.plan(scene, START)
    assert scene == SCENE
    assert result == planner.plan(scene, START)
    assert result["passed"] and result["simulation_only"]
    assert result["policy"] == "detour"
    assert result["min_clearance_m"] == pytest.approx(.002)
    candidates = result["candidates"]
    assert [c["policy"] for c in candidates] == list(planner.POLICIES)
    direct, lift, detour = candidates
    assert not direct["passed"] and direct["reason"] == "collision"
    assert direct["obstacle_index"] == 0
    assert lift["passed"] and lift["duration_s"] > detour["duration_s"]
    rows = json.loads(json.dumps(result, allow_nan=False))["actions"]
    assert rows[-1] == [*scene["place"], 0]
    changes = [b for a, b in zip([[*START, 0], *rows], rows) if a[3] != b[3]]
    assert changes == [[*scene["pick"], 1], [*scene["place"], 0]]
    replay = planner.replay(scene, START, rows)
    assert replay["passed"]
    assert replay["distance_m"] == result["distance_m"]
    assert replay["duration_s"] == len(rows) * result["dt"]
    assert replay["max_speed_mps"] <= planner.MAX_SPEED + 1e-10


def test_low_wide_barrier_climbed_high_barrier_refused():
    wide = {**SCENE, "obstacles": [[.25, 0, 0, .3, .4, .12]]}
    assert planner.plan(wide, START)["policy"] == "lift"
    lifted = planner.plan(wide, START, policy="lift")
    assert lifted["passed"] and max(row[2] for row in lifted["actions"] if row[3]) > .14
    wide["obstacles"][0][5] = .4
    assert not planner.replay(wide, START, lifted["actions"])["passed"]
    result = planner.plan(wide, START)
    assert not result["passed"] and result["actions"] == []
    assert all(t["reason"] == "collision" for t in result["candidates"])


def test_obstacles_on_approach_and_vertical_leg():
    scene = {**SCENE, "obstacles": [[.12, .07, .2, .14, .13, .25]]}
    assert not planner.plan(scene, START)["passed"]
    # A ceiling above pickup blocks the descent, independently of the transfer.
    scene["obstacles"] = [[.13, .17, .1, .17, .23, .13]]
    assert not planner.plan(scene, START)["passed"]


def test_sweep_thin_obstacle_between_samples_and_tangency():
    scene = {**SCENE, "radius": .001, "obstacles": []}
    rows = planner.plan(scene, START, policy="direct")["actions"]
    assert planner.replay(scene, START, rows)["passed"]
    # The narrow obstruction lies between two neighbouring action rows.
    x1, x2 = next((a[0], b[0]) for a, b in zip(rows, rows[1:]) if a[0] > .27)
    mid = (x1+x2) / 2
    assert min(abs(r[0] - mid) for r in rows) > .003
    for y in (.19, .201):
        scene["obstacles"] = [[mid-.001, y, 0, mid+.001, .22, .1]]
        report = planner.replay(scene, START, rows)
        assert not report["passed"] and report["reason"] == "collision"
        assert report["min_clearance_m"] <= 1e-10
        assert not report["actions"]


def test_analytic_sweep_agrees_with_independent_slab_intersections():
    rng = random.Random(7931)
    for _ in range(300):
        a, b, lo, size = ([rng.random() for _ in range(3)] for _ in range(4))
        box = [*lo, *(x+s for x, s in zip(lo, size))]
        r = rng.uniform(.001, .25)
        lo_t, hi_t = 0., 1.
        for axis, (p, q) in enumerate(zip(a, b)):
            near, far = sorted(((box[axis]-r-p)/(q-p), (box[axis+3]+r-p)/(q-p)))
            lo_t = max(near, lo_t)
            hi_t = min(far, hi_t)
        assert (planner._sweep(a, b, box) <= r) == (lo_t <= hi_t)
        assert planner._sweep(a, b, box) == pytest.approx(planner._sweep(b, a, box))


def test_replay_does_not_trust_third_party_rows():
    scene = {**SCENE, "obstacles": []}
    rows = planner.plan(scene, START)["actions"]
    assert planner.replay(scene, START, rows[:-1])["reason"] == "incomplete_transfer"
    assert planner.replay(scene, START, rows[3:])["reason"] == "speed"
    assert planner.replay(scene, START, rows + [[*scene["place"], 1]])["reason"] == "extra_grip_change"
    assert planner.replay(scene, START, [[*START, 1]])["reason"] == "wrong_pick"
    assert planner.replay(scene, START, [[.01, .1, .22, 0]])["reason"] == "workspace"
    assert planner.replay(scene, START, [rows[0][:3]+[1]])["reason"] == "moving_grip_change"
    idx = next(i for i, row in enumerate(rows) if row[3] and row[0] >= .27)
    invalid = rows[:idx] + [[*rows[idx-1][:3], 0]]
    assert planner.replay(scene, START, invalid)["reason"] == "wrong_place"


@pytest.mark.parametrize("field,bad", [
    ("radius", True), ("radius", math.inf), ("radius", .3), ("radius", 10**500),
    ("pick", [.001, .2, .04]), ("place", SCENE["pick"]), ("place", [0, 1]),
    ("obstacles", [[.2, .1, 0, .2, .3, .4]]), ("obstacles", SCENE["obstacles"] * 33),
    ("bounds", [.6, .4, math.nan]), ("unknown", "key"),
])
def test_malformed_scene(field, bad):
    with pytest.raises(ValueError):
        planner.plan({**SCENE, field: bad}, START)


@pytest.mark.parametrize("bad", [
    [], [[1]], [{"x": 1}], [[*START, True]], [[*START, .5]], [[math.nan, 0, 0, 0]],
    [[*START, 0]] * (planner.MAX_STEPS + 1),
])
def test_malformed_replay(bad):
    with pytest.raises(ValueError):
        planner.replay(SCENE, START, bad)


def test_start_and_policy():
    with pytest.raises(ValueError):
        planner.plan(SCENE, [.55, .39, .15])
    with pytest.raises(ValueError):
        planner.plan(SCENE, START, policy="unlisted")
    assert planner.validate_start(SCENE, START) == START
