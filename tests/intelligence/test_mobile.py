import base64
import json
import math
import random

import pytest

from robotics.intelligence import mobile
from robotics.world_worker.fleet_learning import GridScene, sample_scenario
from robotics.world_worker.fleet_campaign import _write_nav2_fixture
from robotics.world_worker.fleet_nav2 import load_nav2_map, swept_disc_clear


SCENE = {
    "kind": "mobile", "rows": [".......", "...#...", "...?...", ".......", "......."],
    "cell_size_m": .5, "origin_m": [0, 0],
}
START = [.75, 1.25]
GOAL = [2.75, 1.25]


def test_detour_around_unknown_and_recheck_on_larger_footprint():
    result = mobile.plan(SCENE, START, GOAL, .15)
    assert result["passed"] and result["simulation_only"]
    assert result["actions"][0] == START and result["actions"][-1] == GOAL
    assert result["distance_m"] == 3
    assert 1 <= result["expanded"] <= 35
    assert min(p[1] for p in result["actions"]) == .75
    assert result["source"]["kind"] == "authored"
    blocked = mobile.plan(SCENE, START, GOAL, .55)
    assert blocked["actions"] == [] and blocked["reason"] == "no_grid_route"
    assert not blocked["passed"]
    assert blocked["source"] == result["source"]


def test_world_nav2_export_checksums_orientation_and_raw_bytes(tmp_path):
    grid, *_ = sample_scenario()
    folder = tmp_path / "export"
    _write_nav2_fixture(folder, grid, "acquisition", origin=(-2, -3))
    scene = mobile.from_nav2(folder)
    bundle = load_nav2_map(folder)
    assert scene == mobile.validate_scene(json.loads(json.dumps(scene)))
    for file, encoded in scene["nav2"].items():
        assert base64.b64decode(encoded) == (folder / file).read_bytes()
    a = list(bundle.centre(3, 10))
    b = list(bundle.centre(22, 10))
    paths = []
    # At .20 the direct line touches the cell below the door.
    for radius in (.19, .20, .54):
        result = mobile.plan(scene, a, b, radius)
        assert result["passed"] and result["source"]["kind"] == "nav2"
        assert result["source"]["pgm_sha256"] == bundle.pgm_sha256
        assert result["source"]["revision_sha256"] == bundle.revision_sha256
        assert result["source"]["scene_sha256"] == bundle.source_scene_sha256
        assert result["source"]["basis"] == "authored-synthetic-meters"
        path = result["actions"]
        assert path[0] == a and path[-1] == b
        assert all(swept_disc_clear(bundle, p, q, radius) for p, q in zip(path, path[1:]))
        paths.append(path)
    assert len(paths[0]) == 2 and all(len(path) > 2 for path in paths[1:])
    assert max(p[1] for p in paths[2]) > a[1]
    for key in scene["nav2"]:
        tampered = {**scene["nav2"], key: base64.b64encode(b"tamper").decode("ascii")}
        with pytest.raises(ValueError):
            mobile.plan({"kind": "mobile", "nav2": tampered}, a, b, .2)
    with pytest.raises(ValueError):
        mobile.validate_scene({**scene, "rows": ["..."]})


def test_unprintable_embedded_scale_source_rejected(tmp_path):
    folder = tmp_path / "export"
    _write_nav2_fixture(folder, GridScene(("...",), .5), "invalid-scale")
    manifest = folder / "nav2-map.json"
    data = json.loads(manifest.read_bytes())
    data["scale"]["source"] = "escaped control\x00"
    manifest.write_text(json.dumps(data), encoding="utf8")
    with pytest.raises(ValueError):
        mobile.from_nav2(folder)


def test_blocked_unknown_and_edge_contact():
    for tag, p in (("unknown", [1.75, 1.25]), ("occupied", [1.75, 1.75]),
                   ("edge", [.1, .15]), ("tangent", [1.35, 1.2])):
        blocked = mobile.plan(SCENE, START, p, .15)
        assert not blocked["passed"] and blocked["reason"] == "blocked_goal", tag
        assert mobile.plan(SCENE, p, START, .15)["reason"] == "blocked_start"
    changed = {**SCENE, "rows": ["...?..."] * 5}
    assert mobile.plan(changed, START, GOAL, .1)["reason"] == "no_grid_route"


def test_exact_endpoints_direct_sweep_and_same_pose():
    scene = {**SCENE, "origin_m": [-2.35, -1.25]}
    a, b = [-2., -.8], [.5, -.45]
    result = mobile.plan(scene, a, b, .15)
    assert result["actions"] == [a, b]
    assert result["distance_m"] == pytest.approx(math.dist(a, b))
    assert mobile.plan(scene, a, a, .1)["actions"] == [a]
    assert result["source"]["revision_sha256"] != mobile.plan(SCENE, START, GOAL, .1)["source"]["revision_sha256"]


def test_swept_corner_refused_despite_clear_endpoints():
    # Start and goal individually clear. A diagonal between them would cross
    # both unknown neighbours, and there is no cardinal detour.
    corner = {**SCENE, "rows": [".?", "?."]}
    result = mobile.plan(corner, [.25, .75], [.75, .25], .1)
    assert result["reason"] == "no_grid_route" and not result["actions"]


def test_inflation_agrees_with_existing_grid_scene():
    rng = random.Random(30)
    for _ in range(10):
        rows = tuple("".join(rng.choices(".#?", [90, 5, 5], k=20)) for _ in range(14))
        grid = GridScene(rows, .15)
        radius = rng.uniform(.015, .55)
        bad = mobile._blocked(grid, radius)
        inset = math.ceil(radius/grid.cell_size_m - .5)
        for x in range(inset, grid.width-inset):
            for y in range(inset, grid.height-inset):
                assert (not bad[y] & (1 << x)) == grid.clear(x, y, radius)


def test_limits_and_large_no_route():
    large = {**SCENE, "rows": ["."*128 + "?" + "."*127]*256, "cell_size_m": .01}
    result = mobile.plan(large, [.5, 1.5], [1.8, 1.5], .35)
    assert result["reason"] == "no_grid_route" and result["expanded"] < 256**2
    with pytest.raises(ValueError):
        mobile.validate_scene({**large, "rows": large["rows"] + ["."*256]})


@pytest.mark.parametrize("items", [
    {"rows": []}, {"rows": ["..", "."]}, {"rows": ["!"]}, {"rows": ["."*257]},
    {"origin_m": [1, math.inf]}, {"cell_size_m": True}, {"cell_size_m": .001},
    {"kind": "other"}, {"nav2": {"nav2-map.pgm": "/somewhere"}}, {"evidence": "trusted"},
])
def test_invalid_scenes(items):
    with pytest.raises(ValueError):
        mobile.validate_scene({**SCENE, **items})


@pytest.mark.parametrize("value", [0, False, 2.1, math.nan, 10**500])
def test_invalid_radius(value):
    with pytest.raises(ValueError):
        mobile.plan(SCENE, START, GOAL, value)
