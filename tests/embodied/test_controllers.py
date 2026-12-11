import copy
import json
from pathlib import Path
import subprocess
import shutil
import pytest

from robotics.embodied.controllers import create_controller, sensory_features


def obs(t=0., force=.2, slip=0., bend=.01, visible=True):
    return {"tS": t, "normalForceN": [force, force], "shearForceN": [.1, .1],
            "slipMps": [slip, slip], "jointPositionRad": [bend, -bend],
            "taxelPositionsM": [[-.02, 0, .1], [.02, 0, .1]],
            "objectPositionM": [0, 0, .1], "objectVelocityMps": [0, 0, -slip],
            "objectVisible": visible, "contactCount": 2}


def test_lif_spikes_depend_on_sensory_input_and_retain_membrane_state():
    low, high = create_controller("snn"), create_controller("snn")
    a, b = [], []
    for i in range(20):
        a.append(low.step(obs(i * .02, .2), .02))
        b.append(high.step(obs(i * .02, 3.), .02))
    assert sum(x["neural"]["counts"]["increase"] for x in a) > 0
    assert sum(x["neural"]["counts"]["decrease"] for x in b) > 0
    assert a[-1]["gripN"] > b[-1]["gripN"]
    for i, row in enumerate(a):
        assert all(i * 20 <= s["tMs"] <= (i + 1) * 20 + 1e-8 for s in row["neural"]["spikes"])
    low.reset()
    assert low.step(obs(), .02) == a[0]


@pytest.mark.parametrize("kind", ["feedback", "snn"])
def test_hidden_task_parameters_cannot_change_actions(kind):
    a = create_controller(kind, {"maxGripN": 8, "massKg": .03, "frictionAfter": .05, "seed": 0})
    b = create_controller(kind, {"maxGripN": 8, "massKg": .3, "frictionAfter": 1.5, "seed": 12345})
    for i in range(30):
        observation = obs(i * .02, .8, .03 if i > 15 else 0)
        assert a.step(observation, .02) == b.step(observation, .02)


def test_ablations_remove_actual_information_channels():
    o = obs(force=2, slip=.1, bend=.3, visible=False)
    touch = sensory_features(o, "no-touch")
    assert touch["normalN"] == 0 and touch["slipMps"] == 0 and not touch["forceAvailable"]
    assert sensory_features(o, "no-proprioception")["bendRad"] == 0
    o["objectVisible"] = True
    o["slipMps"] = [0, 0]
    assert sensory_features(o)["slipMps"] == .1
    assert sensory_features(o, "no-vision")["slipMps"] == 0


@pytest.mark.parametrize("kind", ["feedback", "snn"])
def test_action_bounds_clock_errors_and_gentle_first_contact(kind):
    c = create_controller(kind, {"maxGripN": .3})
    assert c.step(obs(force=0), .02)["gripN"] <= .15
    for i in range(1, 100):
        value = c.step(obs(i * .02, .01, .5), .02)
        assert 0 <= value["gripN"] <= .3
    with pytest.raises(ValueError, match="clock"):
        c.step(obs(0), .02)
    with pytest.raises(ValueError):
        create_controller(kind).step(obs(), .0105)
    with pytest.raises(ValueError):
        create_controller(kind).step(obs(force=float("nan")), .02)


def test_javascript_and_python_controllers_follow_identical_sensory_trace():
    if not shutil.which("node"):
        pytest.skip("Node is needed for cross-runtime contract qualification")
    module = Path(__file__).resolve().parents[2] / "brainsnn-r3f-app/public/world/embodied-control.mjs"
    observations = [obs(i * .02, 0 if i < 5 else (.3 if i < 40 else 2.), .03 if 20 < i < 35 else 0) for i in range(60)]
    script = "import {createController} from " + json.dumps(module.as_uri()) + ";const input=JSON.parse(process.argv[1]);const c=createController(input.kind,{maxGripN:8},{ablation:input.ablation});process.stdout.write(JSON.stringify(input.obs.map(o=>c.step(o,.02))));"
    for kind in ("feedback", "snn"):
        for ablation in ("none", "no-touch", "no-proprioception", "no-vision"):
            p = create_controller(kind, {"maxGripN": 8}, ablation)
            expected = [p.step(o, .02) for o in observations]
            result = subprocess.run(["node", "--input-type=module", "-e", script, json.dumps({"kind": kind, "ablation": ablation, "obs": observations})], capture_output=True, text=True, check=True)
            actual = json.loads(result.stdout)
            for a, b in zip(actual, expected):
                assert a["gripN"] == pytest.approx(b["gripN"], abs=1e-12)
                assert a["neural"]["counts"] == b["neural"]["counts"]
                assert a["neural"]["features"] == b["neural"]["features"]
                assert len(a["neural"]["spikes"]) == len(b["neural"]["spikes"])
                for x, y in zip(a["neural"]["spikes"], b["neural"]["spikes"]):
                    assert x["channel"] == y["channel"] and x["tMs"] == pytest.approx(y["tMs"])
