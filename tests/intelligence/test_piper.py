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
