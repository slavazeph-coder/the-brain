import copy
import importlib.util
import json
from pathlib import Path
import pytest

from robotics.embodied.run import run_episode, run_study, main
from robotics.embodied.contracts import validate_episode, validate_study


def test_unavailable_engine_retains_failed_episode_without_native_execution():
    def absent(*args):
        raise ImportError("native dependency absent")
    r = run_episode(environment_factory=absent)
    assert r["status"] == "failed" and r["frames"] == []
    assert not r["runtime"]["physicsExecuted"] and not r["runtime"]["policyExecuted"]
    assert not r["metrics"]["heldAfterRelease"]
    assert r["failure"]["stage"] == "setup"


def test_failed_study_keeps_both_requested_controllers_and_no_delta():
    def absent(*args): raise RuntimeError("unavailable")
    r = run_study(cases=[{}], environment_factory=absent)
    assert len(r["episodes"]) == 2 and len(r["pairs"]) == 1
    assert not r["pairs"][0]["comparable"]
    assert r["pairs"][0]["heldDifference"] is None


@pytest.mark.skipif(importlib.util.find_spec("mujoco") is None, reason="native MuJoCo optional dependency")
def test_native_controllers_act_on_physics_with_causal_recordings():
    for kind in ("feedback", "snn"):
        r = run_episode("mujoco", kind)
        assert r["status"] == "completed", r["failure"]
        assert r["runtime"]["physicsExecuted"] and r["runtime"]["policyExecuted"]
        assert r["metrics"]["bilateralContactFraction"] > .7
        assert r["metrics"]["heldAfterRelease"]
        assert r["metrics"]["forceLimitViolations"] == 0
        assert r["metrics"]["neuralSpikeCount"] > 0 if kind == "snn" else r["metrics"]["neuralSpikeCount"] == 0
        assert r["frames"][0]["observation"]["taxelPositionsM"] != r["frames"][-1]["observation"]["taxelPositionsM"]
        assert len({round(f["action"]["gripN"], 6) for f in r["frames"]}) > 10
        assert all(f["neural"]["observedAtS"] == r["frames"][i - 1]["tS"] for i, f in enumerate(r["frames"]) if i)


@pytest.mark.skipif(importlib.util.find_spec("mujoco") is None, reason="native MuJoCo optional dependency")
def test_partial_native_failure_is_preserved_and_resources_close():
    from robotics.embodied.physics import create_environment
    wrappers = []
    class Failing:
        def __init__(self, *args):
            self.env = create_environment(*args); self.calls = 0; self.closed = False
        def metadata(self): return self.env.metadata()
        def reset(self, seed): return self.env.reset(seed)
        def step(self, force, dt):
            self.calls += 1
            if self.calls == 5: raise RuntimeError("forced native integration failure")
            return self.env.step(force, dt)
        def close(self): self.closed = True; self.env.close()
    def factory(*args):
        wrapper = Failing(*args); wrappers.append(wrapper); return wrapper
    r = run_episode(environment_factory=factory)
    assert r["status"] == "failed" and len(r["frames"]) == 5
    assert r["runtime"]["physicsExecuted"] and wrappers[0].closed
    assert not r["metrics"]["heldAfterRelease"]


@pytest.mark.skipif(importlib.util.find_spec("mujoco") is None, reason="native MuJoCo optional dependency")
@pytest.mark.parametrize("study", [False, True])
def test_cli_creates_nested_output_and_rejects_overwrite_before_execution(tmp_path, monkeypatch, study):
    output, config = tmp_path / "output" / "embodied" / "result.json", tmp_path / "config.json"
    task = {"durationS": .5, "disturbanceAtS": .25}
    config.write_text(json.dumps([task] if study else task))
    args = ["--config", str(config), "--output", str(output)] + (["--study"] if study else [])
    assert main(args) == 0
    retained = output.read_bytes()
    value = json.loads(output.read_text())
    if study:
        validate_study(value)
        assert len(value["episodes"]) == 2
        assert all(not episode["metrics"]["heldAfterRelease"] for episode in value["episodes"])
    else:
        validate_episode(value)
        assert not value["metrics"]["heldAfterRelease"]
    def unexpected_execution(*args, **kwargs):
        pytest.fail("An existing output must be rejected before starting an episode or study")
    monkeypatch.setattr("robotics.embodied.run.run_episode", unexpected_execution)
    monkeypatch.setattr("robotics.embodied.run.run_study", unexpected_execution)
    with pytest.raises(FileExistsError): main(args)
    assert output.read_bytes() == retained


def test_cli_keeps_exclusive_creation_if_output_appears_during_execution(tmp_path, monkeypatch):
    output = tmp_path / "result.json"
    retained = b"another completed recording\n"
    def concurrent_output(*args, **kwargs):
        output.write_bytes(retained)
        return {"status": "completed"}
    monkeypatch.setattr("robotics.embodied.run.run_episode", concurrent_output)
    with pytest.raises(FileExistsError): main(["--output", str(output)])
    assert output.read_bytes() == retained


@pytest.mark.skipif(importlib.util.find_spec("mujoco") is None, reason="native MuJoCo optional dependency")
def test_site_binding_is_retained_and_recomputed_on_import():
    identity = [[1,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]]
    scale = {"units": "m", "basis": "measured", "referenceId": "ruler-1"}
    from robotics.embodied.site_frames import BINDING_SCHEMA
    binding = {"schema": BINDING_SCHEMA,
        "site": {"siteId": "lab", "mapId": "map", "revision": "r1", "frameId": "site", "scale": scale},
        "pose": {"mapId": "map", "revision": "r1", "frameId": "embodied-fixture-z-up", "clockId": "embodied-sim-7", "timestampNs": 0,
                 "status": "localized", "siteFromFrame": identity, "scale": scale,
                 "source": {"method": "authored-test", "referenceId": "test-pose"}},
        "extrinsics": [], "maxAgeNs": 100000000}
    r = run_episode(config={"durationS": .5, "disturbanceAtS": .25}, site_binding=binding)
    assert r["siteBinding"]["pose"]["timestampNs"] == "0"
    assert r["frames"][0]["spatial"]["state"] == "site-bound"
    assert r["frames"][-1]["spatial"]["state"] == "body-relative-only"
    r["frames"][1]["spatial"]["pointsSiteM"][0][0] += .1
    with pytest.raises(ValueError, match="Spatial receipt"):
        validate_episode(r)
