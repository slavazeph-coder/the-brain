"""Physics behavior checks use real native MuJoCo and optional SoRoSim++."""
import hashlib
import math
import os

import numpy as np
import pytest

from robotics.embodied.physics import BackendUnavailable, _quaternion_from_rotation, create_environment


def rotation_from_quaternion(quaternion):
    w, x, y, z = quaternion
    return np.array([
        [1 - 2 * (y*y + z*z), 2 * (x*y - w*z), 2 * (x*z + w*y)],
        [2 * (x*y + w*z), 1 - 2 * (x*x + z*z), 2 * (y*z - w*x)],
        [2 * (x*z - w*y), 2 * (y*z + w*x), 1 - 2 * (x*x + y*y)],
    ])


@pytest.mark.parametrize("axis,angle", [([1, 0, 0], math.pi), ([0, 1, 0], math.pi),
                                        ([0, 0, 1], math.pi), ([1, 2, 3], 3.12)])
def test_native_rotation_conversion_handles_half_turns(axis, angle):
    axis = np.asarray(axis, dtype=float)
    axis /= np.linalg.norm(axis)
    cross = np.cross(np.eye(3), axis)
    rotation = np.eye(3) * math.cos(angle) + (1 - math.cos(angle)) * np.outer(axis, axis) + math.sin(angle) * cross
    quaternion = _quaternion_from_rotation(rotation)
    assert np.linalg.norm(quaternion) == pytest.approx(1, abs=1e-14)
    assert quaternion[0] >= 0
    np.testing.assert_allclose(rotation_from_quaternion(quaternion), rotation, atol=1e-14)


def run(grip, config=None, seed=17):
    env = create_environment("mujoco", config or {})
    first = env.reset(seed)
    records = [first]
    while records[-1]["tS"] < env.config["durationS"] - 1e-9:
        records.append(env.step(grip, env.config["controlDtS"]))
    return env, records


def test_gravity_and_motor_action_produce_different_outcomes():
    empty, fallen = run(0.)
    held, retained = run(4.)
    assert fallen[-1]["objectPositionM"][2] == pytest.approx(.025, abs=.0003)
    assert retained[-1]["objectPositionM"][2] > .085
    assert sum(retained[25]["normalForceN"]) == pytest.approx(8, rel=.04)
    assert all(frame["contactCount"] == 0 for frame in fallen)
    assert retained[-1]["tS"] == 4
    assert held.metadata()["physicsExecuted"] is True
    assert empty.metadata()["physicalRobot"] is False


def test_mid_trial_friction_change_is_observable_and_not_an_authored_result():
    _, changed = run(2.)
    _, unchanged = run(2., {"frictionAfter": .65})
    assert changed[95]["objectPositionM"][2] > .09
    assert changed[-1]["objectPositionM"][2] < .03
    assert unchanged[-1]["objectPositionM"][2] > .09
    assert max(max(frame["slipMps"]) for frame in changed) > .05
    assert not any("friction" in key.lower() for key in changed[0])


def test_body_attached_taxels_move_and_hinges_deflect_under_load():
    _, frames = run(4., {"durationS": .5})
    initial, end = frames[0], frames[-1]
    assert initial["taxelPositionsM"] != end["taxelPositionsM"]
    assert max(abs(value) for value in end["jointPositionRad"]) > .005
    for index, point in enumerate(end["taxelPositionsM"]):
        assert point == end["fingerPointsM"][index][1]
    assert all(math.isfinite(v) for f in frames for p in f["taxelPositionsM"] for v in p)


def test_contact_point_velocity_uses_body_origin_not_inertial_center():
    env = create_environment("mujoco", {})
    for side, body, sites in zip(("left", "right"), env.pad_bodies, env._sites):
        env.data.qvel[env.model.jnt_dofadr[env._id("joint", f"{side}_flex")]] = 1.
        env.data.qvel[env.model.jnt_dofadr[env._id("joint", f"{side}_slide")]] = .2
    env.mj.mj_forward(env.model, env.data)
    for body, sites in zip(env.pad_bodies, env._sites):
        point = env.data.site_xpos[sites[1]]
        jacobian = np.zeros((3, env.model.nv))
        env.mj.mj_jac(env.model, env.data, jacobian, None, point, body)
        velocity = env._velocity(body)
        point_velocity = velocity[3:] + np.cross(velocity[:3], point - env.data.xpos[body])
        np.testing.assert_allclose(point_velocity, jacobian @ env.data.qvel, atol=1e-12)
    env.close()


def test_reset_restores_friction_time_and_seeded_state():
    env, frames = run(2.)
    repeated = [env.reset(17)]
    for _ in range(200):
        repeated.append(env.step(2., .02))
    assert repeated == frames
    env.reset(18)
    assert env.data.time == 0
    assert env._observe()["objectPositionM"] != frames[0]["objectPositionM"]


def test_timestep_refinement_preserves_grasp_outcome_and_force():
    _, coarse = run(4., {"integrationDtS": .001})
    _, fine = run(4., {"integrationDtS": .0005})
    assert fine[-1]["objectPositionM"][2] > .085
    assert abs(coarse[-1]["objectPositionM"][2] - fine[-1]["objectPositionM"][2]) < .002
    assert sum(coarse[-1]["normalForceN"]) == pytest.approx(sum(fine[-1]["normalForceN"]), rel=.02)


def test_hash_is_bound_to_the_executed_model_and_parameters():
    first = create_environment("mujoco", {})
    heavier = create_environment("mujoco", {"massKg": .2})
    metadata = first.metadata()
    assert hashlib.sha256(metadata["modelXml"].encode()).hexdigest() == metadata["modelSha256"]
    assert heavier.metadata()["modelSha256"] != metadata["modelSha256"]
    assert metadata["frameId"] == "embodied-fixture-z-up"


@pytest.mark.parametrize("config", [{"massKg": 0}, {"frictionAfter": float("nan")}, {"maxGripN": True}, {"durationS": 100}, {"visionEnabled": 1}])
def test_invalid_physics_parameters_fail(config):
    with pytest.raises(ValueError):
        create_environment("mujoco", config)


def test_action_timing_and_lifetime_are_bounded():
    env = create_environment("mujoco", {"durationS": .5})
    for grip, dt in [(-1, .02), (float("nan"), .02), (9, .02), (1, .0001), (1, .0055)]:
        with pytest.raises(ValueError):
            env.step(grip, dt)
    for _ in range(25):
        env.step(2, .02)
    with pytest.raises(ValueError):
        env.step(2, .02)
    env.close()
    with pytest.raises(RuntimeError):
        env.reset(0)


def test_unknown_backend_cannot_fall_back_to_mujoco():
    with pytest.raises(ValueError):
        create_environment("not-a-native-engine", {})


def sorosim(config=None):
    try:
        return create_environment("sorosimpp", config or {})
    except BackendUnavailable:
        if os.environ.get("BRAINSNN_REQUIRE_SOROSIMPP") == "1":
            raise
        pytest.skip("Optional native SoRoSim++ is not installed")


def test_sorosim_real_cosserat_contact_and_material_transition():
    env = sorosim()
    rows = [env.reset(17)]
    for _ in range(200):
        rows.append(env.step(4, .02))
    assert rows[-1]["objectPositionM"][2] > .085
    assert min(rows[-1]["normalForceN"]) > 3
    assert max(abs(v) for v in rows[-1]["jointPositionRad"]) > .005
    assert env._transitioned is True
    assert rows[100]["tS"] == 2 and rows[101]["tS"] == 2.02
    assert abs(rows[101]["objectPositionM"][2] - rows[100]["objectPositionM"][2]) < .002
    metadata = env.metadata()
    assert metadata["engine"] == "sorosimpp" and metadata["physicsExecuted"] is True
    assert "Cosserat" in metadata["contactModel"]
    assert len(metadata["modelBundle"]) == 5
    env.close()


def test_sorosim_zero_effort_drops_and_reset_is_reproducible():
    env = sorosim()
    first = env.reset(17)
    rows = [env.step(0, .02) for _ in range(200)]
    assert rows[-1]["objectPositionM"][2] == pytest.approx(.025, abs=.001)
    assert not any(row["contactCount"] for row in rows)
    assert env.reset(17) == first
    repeated = [env.step(0, .02) for _ in range(200)]
    assert repeated == rows
    env.close()


def test_sorosim_friction_drop_changes_an_actual_contact_outcome():
    changed, unchanged = sorosim(), sorosim({"frictionAfter": .65})
    a = b = None
    for _ in range(200):
        a = changed.step(1, .02)
        b = unchanged.step(1, .02)
    assert a["objectPositionM"][2] < .03
    assert b["objectPositionM"][2] > .09
    assert changed.metadata()["modelSha256"] != unchanged.metadata()["modelSha256"]
    changed.close()
    unchanged.close()


def test_sorosim_replay_geometry_matches_actual_native_link_transforms():
    env = sorosim({"durationS": 1.2})
    observation = env.reset(17)
    for _ in range(3):
        object_pose = env.sim.link_pose("block/object")
        np.testing.assert_allclose(rotation_from_quaternion(observation["objectQuaternionWxyz"]), object_pose[:3, :3], atol=1e-12)
        for box in observation["geometry"]["pads"]:
            pad_pose = env.sim.link_pose(f"gripper/{box['side']}_pad")
            np.testing.assert_allclose(rotation_from_quaternion(box["quaternionWxyz"]), pad_pose[:3, :3], atol=1e-12)
            np.testing.assert_allclose(box["positionM"], pad_pose[:3, :3] @ [.03, 0, 0] + pad_pose[:3, 3], atol=1e-12)
            assert box["sizeM"] == [.06, .042, .018]
        if observation["tS"] < 1:
            for _ in range(25):
                observation = env.step(4, .02)
    assert max(abs(value) for value in observation["jointPositionRad"]) > .005
    env.close()


@pytest.mark.parametrize("backend", ["mujoco", "sorosimpp"])
def test_execution_metadata_resets_with_episode(backend):
    env = sorosim({"durationS": .5}) if backend == "sorosimpp" else create_environment(backend, {"durationS": .5})
    assert env.metadata()["physicsExecuted"] is False
    env.step(.15, .02)
    assert env.metadata()["physicsExecuted"] is True
    env.reset(17)
    assert env.metadata()["physicsExecuted"] is False
    env.close()
