import copy
import math
import pytest

from robotics.embodied.contracts import (
    DEFAULT_CONFIG, normalize_config, initial_neural, compute_metrics,
    validate_episode, validate_study, validate_observation, compare_episodes, EPISODE_SCHEMA,
    STUDY_SCHEMA, FRAME_ID,
)
from robotics.embodied.controllers import controller_metadata


def observation(t, *, height=.1, forces=(1., 1.)):
    return {"tS": t, "normalForceN": list(forces), "shearForceN": [.1, .1],
            "slipMps": [.002, .004], "jointPositionRad": [.01, -.01],
            "taxelPositionsM": [[-.02, 0, .1], [.02, 0, .1]],
            "objectPositionM": [0, 0, height], "objectVelocityMps": [0, 0, 0],
            "objectVisible": True, "contactCount": 2}


def episode(kind="feedback", *, duration=1., completed=True):
    task = normalize_config({"durationS": duration, "disturbanceAtS": duration / 2})
    runtime = {"engine": "mujoco", "version": "fixture-test", "modelSha256": "a" * 64,
               "frameId": FRAME_ID, "units": "metres", "integrationDtS": .001,
               "physicsExecuted": True, "policyExecuted": True, "supportWithdrawalS": [.7, .9]}
    frames = []
    for i in range(round(duration / task["controlDtS"]) + 1):
        t = round(i * task["controlDtS"], 8)
        neural = initial_neural(kind)
        neural["observedAtS"] = round(max(0, i - 1) * task["controlDtS"], 8)
        frames.append({"seq": i, "tS": t, "observation": observation(t), "neural": neural,
                       "action": {"gripN": 1. if i else 0.}})
    return {"schema": EPISODE_SCHEMA, "origin": "simulated", "task": task, "runtime": runtime,
            "controller": controller_metadata(kind), "frames": frames,
            "status": "completed" if completed else "failed",
            "failure": None if completed else {"stage": "physics", "type": "RuntimeError", "message": "test failure"},
            "metrics": compute_metrics(frames, task, runtime, completed=completed),
            "evidence": {"physics": "native-simulation", "biological": False, "physicalRobot": False,
                         "controllerLearning": "fixed-rule-adaptation"}}


def test_known_trace_integrals_and_post_release_judge():
    e = episode()
    assert validate_episode(e) is e
    assert e["metrics"]["normalImpulseNs"] == pytest.approx(2.)
    assert e["metrics"]["slipDistanceM"] == pytest.approx(.003)
    assert e["metrics"]["heldAfterRelease"] is True
    assert e["metrics"]["postReleaseSamples"] == 6
    assert not episode(duration=.5)["metrics"]["heldAfterRelease"]
    assert not episode(completed=False)["metrics"]["heldAfterRelease"]


def test_observed_drop_stays_failed_even_if_final_height_recovers():
    e = episode()
    e["frames"][-3]["observation"]["objectPositionM"][2] = .03
    e["metrics"] = compute_metrics(e["frames"], e["task"], e["runtime"], completed=True)
    assert e["metrics"]["dropped"] and not e["metrics"]["heldAfterRelease"]


@pytest.mark.parametrize("patch", [
    {"massKg": float("nan")}, {"durationS": 1.011}, {"seed": True},
    {"maxGripN": 1000}, {"hidden": 1}, {"visionEnabled": 1}, {"split": "trained"},
])
def test_reject_unbounded_or_ambiguous_task(patch):
    with pytest.raises(ValueError):
        normalize_config(patch)


def test_import_cannot_replace_trace_metrics_or_evidence():
    e = episode()
    e["metrics"]["slipDistanceM"] = 0
    with pytest.raises(ValueError, match="metrics"):
        validate_episode(e)
    e = episode()
    e["evidence"]["biological"] = True
    with pytest.raises(ValueError, match="claim"):
        validate_episode(e)
    e = episode()
    e["runtime"]["physicalRobot"] = True
    with pytest.raises(ValueError, match="hardware"):
        validate_episode(e)


@pytest.mark.parametrize("change", ["future", "clock", "force", "nan", "sequence"])
def test_action_observation_and_numeric_integrity(change):
    e = episode()
    f = e["frames"][1]
    if change == "future": f["neural"]["observedAtS"] = f["tS"]
    if change == "clock": f["observation"]["tS"] = .03
    if change == "force": f["action"]["gripN"] = e["task"]["maxGripN"] + .1
    if change == "nan": f["observation"]["normalForceN"][0] = float("nan")
    if change == "sequence": e["frames"][0]["seq"] = False
    with pytest.raises(ValueError): validate_episode(e)


def test_matched_comparison_requires_same_task_model_and_ablation():
    a, b = episode(), episode("snn")
    assert len(compare_episodes([a, b])) == 1
    b["task"]["seed"] += 1
    assert compare_episodes([a, b]) == []
    b = episode("snn")
    b["runtime"]["modelSha256"] = "b" * 64
    assert compare_episodes([a, b]) == []
    b = episode("snn")
    b["controller"]["ablation"] = "no-touch"
    assert compare_episodes([a, b]) == []


def test_failed_matched_run_is_retained_without_performance_delta():
    episodes = [episode(), episode("snn", completed=False)]
    pairs = compare_episodes(episodes)
    assert pairs[0]["comparable"] is False and pairs[0]["slipDistanceDifferenceM"] is None
    s = {"schema": STUDY_SCHEMA, "origin": "simulated", "protocol": {}, "episodes": episodes, "pairs": pairs}
    validate_study(s)
    s["pairs"][0]["comparable"] = True
    with pytest.raises(ValueError, match="comparison"): validate_study(s)


def test_unbound_spatial_coordinates_are_rejected():
    e = episode()
    e["frames"][1]["spatial"] = {"state": "site-bound", "pointsSiteM": [[1, 2, 3]]}
    with pytest.raises(ValueError, match="retained site binding"): validate_episode(e)


@pytest.mark.parametrize("change", [None, "count", "side", "unknown", "rotation", "size", "finite"])
def test_native_pad_geometry_is_bounded_and_explicit(change):
    obs = observation(0)
    obs["geometry"] = {"pads": [
        {"side": side, "positionM": [x, 0, .1], "quaternionWxyz": [1, 0, 0, 0],
         "sizeM": [.06, .042, .018]} for side, x in (("left", -.02), ("right", .02))
    ]}
    pads = obs["geometry"]["pads"]
    if change == "count": pads.pop()
    if change == "side": pads[1]["side"] = "left"
    if change == "unknown": pads[0]["calibratedHardware"] = True
    if change == "rotation": pads[0]["quaternionWxyz"] = [0, 0, 0, 0]
    if change == "size": pads[0]["sizeM"][0] = -1
    if change == "finite": pads[0]["positionM"][0] = float("nan")
    if change is None:
        assert validate_observation(obs) is obs
    else:
        with pytest.raises(ValueError): validate_observation(obs)
