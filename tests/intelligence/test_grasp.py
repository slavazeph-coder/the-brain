"""Native comparative force checks on the original compliant-grasp fixture."""
import csv
import io
import json
from pathlib import Path

import pytest

from robotics.embodied.contracts import content_hash
from robotics.embodied.run import run_episode
from robotics.intelligence import grasp, grasp_study


@pytest.mark.parametrize("policy,mass,mu", [
    ("python", .09, .5), ("adaptive", True, .2), ("fixed", .03, False),
    ("fixed", .301, .2), ("fixed", .029, .2), ("feedback", .25, .049),
    ("snn", .25, 1.501), ("adaptive", .08, float("nan")),
    ("snn", float("inf"), .5), ("adaptive", 10**800, .5),
])
def test_invalid_inputs_rejected_before_physics(monkeypatch, policy, mass, mu):
    monkeypatch.setattr(grasp.physics, "MujocoEnvironment", lambda _: pytest.fail("entered physics"))
    with pytest.raises(ValueError):
        grasp.simulate_grasp(policy, mass, mu)


@pytest.mark.parametrize("policy", ["feedback", "snn"])
def test_unmodified_controllers_match_original_judge(policy):
    config = {"massKg": .12, "frictionBefore": .25, "frictionAfter": .25}
    original = run_episode(controller=policy, config=config)
    assert original["status"] == "completed"
    report = grasp.simulate_grasp(policy, .12, .25)
    metrics = original["metrics"]
    assert report["held"] == metrics["heldAfterRelease"]
    assert report["slip_mm"] == 1000 * metrics["slipDistanceM"]
    assert report["peak_force_n"] == metrics["peakNormalForceN"]
    assert report["spikes"] == metrics["neuralSpikeCount"]
    assert report["model_sha256"] == original["runtime"]["modelSha256"]
    assert report["task_sha256"] == content_hash(original["task"])


def test_native_contact_and_failure_are_distinguished():
    adaptive = grasp.simulate_grasp("adaptive", .12, .25)
    fixed = grasp.simulate_grasp("fixed", .12, .25)
    drop = grasp.simulate_grasp("adaptive", .3, .05)
    assert adaptive["passed"] and fixed["passed"]
    assert adaptive["normal_impulse_ns"] < fixed["normal_impulse_ns"]
    assert adaptive["source_sha256"] == fixed["source_sha256"]
    assert adaptive["trace_sha256"] != fixed["trace_sha256"]
    assert adaptive["task_sha256"] != drop["task_sha256"]
    assert drop["dropped"] and not drop["passed"] and not drop["held"]
    for report in (adaptive, fixed, drop):
        assert report["samples"] == 201 and report["sample_dt_s"] == .02
        assert report["peak_command_n"] <= 6
        assert report["physical_robot"] is False
        assert report["origin"] == "simulated"
        assert json.loads(json.dumps(report, allow_nan=False)) == report


def test_no_runtime_no_result(monkeypatch):
    def offline(_):
        raise grasp.physics.BackendUnavailable("native disabled")

    monkeypatch.setattr(grasp.physics, "MujocoEnvironment", offline)
    with pytest.raises(grasp.physics.BackendUnavailable):
        grasp.simulate_grasp("adaptive", .08, .4)


def test_rollout_failure_is_preserved_in_json_and_csv(monkeypatch):
    def offline(*_):
        raise RuntimeError("native disabled")

    case = next(grasp_study.trials())
    monkeypatch.setattr(grasp_study, "trials", lambda: [case])
    monkeypatch.setattr(grasp_study, "_evaluate", offline)
    report = grasp_study.run_study()
    summary = report["summary"]["replay"]
    assert summary["paired_means"] == {"both_passed": 0}
    assert all(c["errors"] == 1 and c["passed"] == 0 for c in summary["counts"].values())
    output = io.StringIO()
    grasp_study.write_trials(report, output)
    rows = list(csv.DictReader(io.StringIO(output.getvalue())))
    assert len(rows) == 4 and all(r["error"] == "RuntimeError" and not r["passed"] for r in rows)


def test_predeclared_cases_and_archived_outcomes_include_every_failure():
    cases = list(grasp_study.trials())
    assert content_hash(cases) == "c3b1683c0905530c9fe2f4ebb59a34d5a47c87d3182dce57cbaa415cb00519a8"
    path = Path(__file__).resolve().parents[2] / "docs/qualification/embodied/grasp-screen.csv"
    with path.open(encoding="utf-8", newline="") as stream:
        retained = list(csv.DictReader(stream))
    expected = [(group, str(task["seed"]), ablation, policy)
                for group, task, ablation in cases for policy in grasp.POLICIES]
    assert [(r["group"], r["seed"], r["ablation"], r["controller"]) for r in retained] == expected
    assert all(not r["error"] and len(r["trace_sha256"]) == 64 for r in retained)
    for group, scores in (("replay", [4, 4, 12, 12]), ("stress", [4, 4, 18, 17])):
        assert [sum(r["passed"] == "True" for r in retained
                    if r["group"] == group and r["controller"] == name)
                for name in grasp.POLICIES] == scores
