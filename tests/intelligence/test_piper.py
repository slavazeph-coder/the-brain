import json
import math

import mujoco
import numpy as np
import pytest

from robotics.intelligence import piper, planner


def test_derived_chain_matches_upstream_finger_origins():
    # Reference vectors computed separately against the pinned upstream XML
    # with its fingers retained and only asset and geom elements removed.
    model = mujoco.MjModel.from_xml_string(piper._CHAIN)
    assert model.nu == 0 and model.ngeom == 0 and model.nv == 6
    np.testing.assert_allclose(model.jnt_range, [
        [-2.618, 2.618], [0, 3.14], [-2.697, 0],
        [-1.832, 1.832], [-1.22, 1.22], [-3.14, 3.14],
    ])
    data = mujoco.MjData(model)
    for q, xyz in [
        ([0, 1.57, -1.3485, 0, 0, 0], [.5039346890187092, .0014141480763560845, .3645771833802273]),
        ([.45, 1, -1.2, .25, -.7, .5], [.2230069419709092, .06924175262861516, .6538948638763792]),
    ]:
        data.qpos[:] = q
        mujoco.mj_forward(model, data)
        np.testing.assert_allclose(data.site_xpos[0], xyz, atol=1e-12, rtol=0)


def test_position_reach_and_base_change():
    scene = dict(bounds=[.6, .4, .4], pick=[.15, .2, .04], place=[.45, .2, .04],
                 obstacles=[[.25, .11, 0, .3, .29, .18]], radius=.02)
    start = [.12, .1, .22]
    rows = [[*start, 0], *planner.plan(scene, start)["actions"]]
    good = piper.check(rows, [0, 0, 0])
    assert good["passed"] and good["checked"] == good["samples"] == 57
    assert 0 < good["max_residual_m"] < good["tolerance_m"] == .001
    assert good["position_only"] and good["simulation_only"] and not good["link_collisions_checked"]
    assert json.loads(json.dumps(good, allow_nan=False)) == good
    bad = piper.check(rows, [1, 1, 1])
    assert not bad["passed"] and bad["failed_sample"] == 0
    assert bad["reason"] == "ik_unresolved" and bad["checked"] == 1
    middle = piper.check([rows[0], [2, 2, 2, 0], rows[-1]], [0, 0, 0])
    assert not middle["passed"] and middle["failed_sample"] == 1 and middle["checked"] == 2


@pytest.mark.parametrize("bad", [[], [[0, 0, 0, 0]]*1026, [[0, 0, 0, True]],
                                [[math.nan, 0, 0, 0]], [[0, 0, 0, .5]], [[1, 2, 3]]])
def test_invalid_rows(bad):
    with pytest.raises(ValueError):
        piper.check(bad, [0, 0, 0])


def test_invalid_base():
    with pytest.raises(ValueError):
        piper.check([[0, 0, 0, 0]], [0, math.inf, 0])


def _study(base, model="auto", **options):
    from robotics.intelligence.contracts import Piper
    from robotics.intelligence.engine import Engine
    from robotics.intelligence.examples import REQUEST, SCENE

    request = Piper(**dict(REQUEST, robot="piper", base_m=base, model=model, **options))
    return Engine().compute(SCENE, request)


def test_auto_checks_alternate_reach_before_one_grasp(monkeypatch):
    from robotics.intelligence import grasp

    original = grasp.simulate_grasp
    calls = []

    def count(*args):
        calls.append(args)
        return original(*args)

    monkeypatch.setattr(grasp, "simulate_grasp", count)
    base = [.37, .34, 0]
    chosen = _study(base)
    assert len(calls) == 1
    assert chosen["passed"] and chosen["policy"] == "lift"
    assert chosen["reach"]["checked"] == 65
    assert len(chosen["candidates"]) == 3
    attempts = chosen["reach_attempts"]
    assert [a["policy"] for a in attempts] == ["detour", "lift"]
    assert attempts[0]["reach"]["failed_sample"] == 36
    assert attempts[1]["reach"] == chosen["reach"]
    assert chosen["actions"] == _study(base, "lift")["actions"]
    detour = _study(base, "detour")
    assert not detour["passed"] and detour["reason"] == "position_ik_unresolved"
    assert detour["reach"] == attempts[0]["reach"] and "reach_attempts" not in detour
    replay = _study(base, "replay", actions=chosen["actions"])
    assert replay["passed"] and replay["actions_sha256"] == chosen["actions_sha256"]
    failed = _study(base, controller="snn")
    assert failed["policy"] == "lift" and failed["reach"]["passed"]
    assert not failed["passed"] and failed["reason"] == "grasp_failed"


def test_auto_preserves_original_failure_when_none_resolve():
    result = _study([.4, .13, 0])
    assert not result["passed"] and result["reason"] == "position_ik_unresolved"
    assert result["policy"] == "detour" and result["reach"] == result["reach_attempts"][0]["reach"]
    assert [a["reach"]["failed_sample"] for a in result["reach_attempts"]] == [28, 40]
    bad_start = _study([1, 1, 1])
    assert not bad_start["passed"] and len(bad_start["reach_attempts"]) == 1
    assert bad_start["reach"]["failed_sample"] == 0
