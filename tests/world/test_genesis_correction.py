"""Authored numerical/orchestration contracts; these tests do not claim native engine execution."""
import importlib.util
import json
import math
from pathlib import Path
import subprocess
import sys
from types import SimpleNamespace
import zipfile
import xml.etree.ElementTree as ET

import pytest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("genesis_correction_contract", ROOT / "scripts/world-genesis/correct_tabletop.py")
correction = importlib.util.module_from_spec(spec)
spec.loader.exec_module(correction)


def authored_episode(controller="limited", goal=None):
    start, goal = [-0.42, 0, 0.044], goal or [-0.12, 0, 0.044]
    rows = []
    for i in range(81):
        fraction = min(1, max(0, (i - 1) * .05 / 2.15))
        ramp = fraction * fraction * (3 - 2 * fraction)
        action = [start[0] + .3 * (.43 if controller == "limited" else 1) * ramp, goal[1] * ramp]
        rows.append({"time": i * .05, "action": action, "pusher": [*action, .044]})
    return {"schema": "brainsnn.robot-task.episode.v1", "engine": {"name": "MuJoCo", "version": "authored-test-fixture"},
            "config": {"task": "reach", "distance": .3, "seed": 42, "controller": controller},
            "timestepSeconds": .002, "sampleIntervalSeconds": .05, "steps": 2000, "durationSeconds": 4,
            "frames": rows}, start, goal, .038


def make_workspace(tmp_path, controller="limited"):
    episode, _, _, _ = authored_episode(controller)
    xml = subprocess.check_output(["node", "--input-type=module", "-e",
        "import {makeRobotTaskMJCF} from './brainsnn-r3f-app/public/world/robot-task-physics.mjs';process.stdout.write(makeRobotTaskMJCF(JSON.parse(process.argv[1])));",
        json.dumps(episode["config"])], cwd=ROOT, timeout=15)
    goal = [float(v) for v in ET.fromstring(xml).find(".//site[@name='goal']").get("pos").split()]
    episode, _, _, _ = authored_episode(controller, goal)
    path = tmp_path / ("authored-" + controller + ".zip")
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("scene.xml", xml)
        archive.writestr("episode.json", json.dumps(episode))
    return path


@pytest.fixture
def workspace(tmp_path):
    return make_workspace(tmp_path)


def test_proposals_are_bounded_and_do_not_use_later_holdout_samples():
    episode, _, goal, _ = authored_episode()
    original = [row["action"] for row in episode["frames"]]
    baseline = [row["pusher"] for row in episode["frames"]]
    proposals = correction.propose_actions(original, baseline, goal)
    assert 1 <= len(proposals) <= 3
    for proposal in proposals:
        assert proposal["actions"][0] == original[0]
        assert max(math.dist(a, b) for a, b in zip(proposal["actions"], original)) <= .25 + 1e-12
    changed = [row[:] for row in baseline]
    for i in correction.HOLDOUT:
        changed[i] = [1, 1, .044]
    assert correction.propose_actions(original, changed, goal) == proposals


def test_acceptance_rejects_a_late_regression_despite_better_average():
    episode, _, goal, radius = authored_episode()
    baseline = [row["pusher"] for row in episode["frames"]]
    improved = [row[:] for row in baseline]
    for i in range(50, 81):
        improved[i] = goal[:]
    assert correction.acceptance(improved, baseline, goal, radius)["accepted"]
    improved[70] = [-.4, 0, .044]
    judged = correction.acceptance(improved, baseline, goal, radius)
    assert judged["checks"]["holdoutMeanImproved"]
    assert not judged["checks"]["noSampleRegressedBeyondTolerance"]
    assert not judged["accepted"]


@pytest.mark.parametrize("value", [True, float("nan"), float("inf"), "0"])
def test_invalid_actions_are_rejected(value):
    episode, _, _, _ = authored_episode()
    original = [row["action"] for row in episode["frames"]]
    candidate = [row[:] for row in original]
    candidate[1][0] = value
    with pytest.raises(ValueError):
        correction.validate_actions(candidate, original)


def test_action_budget_and_original_travel_limits_are_both_enforced():
    episode, _, _, _ = authored_episode()
    original = [row["action"] for row in episode["frames"]]
    actions = [row[:] for row in original]
    actions[40] = [.38, .25]
    with pytest.raises(ValueError, match="correction distance"):
        correction.validate_actions(actions, original)
    actions[40] = [.4, 0]
    with pytest.raises(ValueError, match="travel limits"):
        correction.validate_actions(actions, original)


def authored_trial(mode=None):
    calls = []
    def execute(workspace, actions_path, result_path, backend, log_path, output):
        calls.append(result_path.stem)
        name = result_path.stem
        payload = json.loads(actions_path.read_bytes())
        _, episode, hashes, _, _, _ = correction.replay.read_workspace(workspace)
        if mode == "candidate-failure" and name.startswith("01-"):
            log_path.write_text("Authored failed candidate\n")
            raise correction.CommandFailure("Authored failure", {"completed": False, "exitCode": 7})
        if mode == "all-failed" and "candidate" in name:
            raise correction.CommandFailure("Authored failure", {"completed": False, "exitCode": 7})
        positions = [[*action, .044] for action in payload["actions"]]
        if mode == "retest-drift" and "retest" in name:
            positions[-1][1] += .003
        if mode == "source-mutation" and "candidate" in name:
            workspace.write_bytes(b"changed")
        result = {"schema": "brainsnn.genesis-reach.trial.v1", "engine": "Genesis", "engineVersion": correction.replay.ENGINE_VERSION,
                  "backend": backend, "sourceArchiveSha256": payload["sourceArchiveSha256"], "sourceSha256": hashes,
                  "actionsSha256": correction.sha(actions_path.read_bytes()), "positions": positions,
                  "timing": {"backend": backend}, "physicsEngineExecuted": True, "cudaExecuted": backend == "cuda"}
        if mode == "false-cuda":
            result["cudaExecuted"] = False
        correction.write_json(result_path, result)
        log_path.write_text("Authored orchestration fixture; no native engine ran\n")
        return result, {"completed": True, "exitCode": 0}
    return execute, calls


def test_selected_correction_is_retested_and_original_recording_stays_identical(workspace, tmp_path):
    original = workspace.read_bytes()
    execute, calls = authored_trial()
    out = tmp_path / "corrected"
    report = correction.run(workspace, out, backend="cpu", trial_runner=execute)
    assert report["accepted"] and report["status"] == "completed"
    assert len(calls) == 5 and "retest" in calls[-1]
    assert report["trials"][-1]["role"] == "retest"
    assert report["trials"][-1]["maxSampledRepeatDeviationM"] == 0
    assert report["candidateBudget"] == 3 and not report["applicationCodeChanged"]
    assert not report["renderedObservation"] and not report["physicalValidation"]
    assert workspace.read_bytes() == original == (out / "source.zip").read_bytes()
    for row in report["trials"]:
        assert correction.sha((out / row["actionsFile"]).read_bytes()) == row["actionsSha256"]
        assert correction.sha((out / row["resultFile"]).read_bytes()) == row["resultSha256"]
    with pytest.raises(ValueError, match="fresh"):
        correction.run(workspace, out, backend="cpu", trial_runner=execute)


def test_failed_candidate_is_preserved_and_never_selected(workspace, tmp_path):
    execute, _ = authored_trial("candidate-failure")
    report = correction.run(workspace, tmp_path / "corrected", backend="cpu", trial_runner=execute)
    failed = [row for row in report["trials"] if row["status"] == "failed"]
    assert len(failed) == 1 and failed[0]["id"] == "01-candidate"
    assert failed[0]["process"]["exitCode"] == 7
    assert report["chosenCandidateId"] != failed[0]["id"]
    assert report["accepted"]


def test_all_failed_candidates_are_not_a_success(workspace, tmp_path):
    execute, _ = authored_trial("all-failed")
    report = correction.run(workspace, tmp_path / "failed-candidates", backend="cpu", trial_runner=execute)
    assert not report["accepted"] and report["chosenCandidateId"] is None
    assert len([row for row in report["trials"] if row["status"] == "failed"]) == 3
    assert not any(row["role"] == "retest" for row in report["trials"])


def test_fresh_retest_drift_refuses_acceptance(workspace, tmp_path):
    execute, _ = authored_trial("retest-drift")
    report = correction.run(workspace, tmp_path / "drift", backend="cpu", trial_runner=execute)
    assert report["validation"]["accepted"]
    assert not report["accepted"]
    assert report["trials"][-1]["maxSampledRepeatDeviationM"] > report["retestToleranceM"]


def test_already_reached_baseline_preserves_goal_success_without_accepted_correction(tmp_path):
    workspace = make_workspace(tmp_path, "standard")
    original = workspace.read_bytes()
    execute, _ = authored_trial()
    report = correction.run(workspace, tmp_path / "already-reached", backend="cpu", trial_runner=execute)
    assert not report["accepted"]
    assert report["goalReached"] and report["baselineGoalReached"]
    assert report["retestGoalReached"] is None
    assert report["finalResultId"] == "00-baseline"
    assert not any(row["role"] == "retest" for row in report["trials"])
    assert workspace.read_bytes() == original


def test_cuda_receipt_cannot_qualify_cpu_fallback(workspace, tmp_path):
    execute, _ = authored_trial("false-cuda")
    out = tmp_path / "cuda-refusal"
    with pytest.raises(ValueError, match="backend"):
        correction.run(workspace, out, backend="cuda", trial_runner=execute)
    failure = json.loads((out / "failure.json").read_bytes())
    assert failure["status"] == "failed" and not failure["accepted"]
    assert not (out / "correction.json").exists()


def test_source_mutation_aborts_instead_of_trying_more_candidates(workspace, tmp_path):
    original = workspace.read_bytes()
    execute, calls = authored_trial("source-mutation")
    out = tmp_path / "mutation"
    with pytest.raises(ValueError, match="Source archive changed"):
        correction.run(workspace, out, backend="cpu", trial_runner=execute)
    assert len(calls) == 2
    assert workspace.read_bytes() == original
    failure = json.loads((out / "failure.json").read_bytes())
    assert not failure["accepted"] and failure["stage"] == "01-candidate"
    assert not (out / "correction.json").exists()


def test_replay_rejects_wrong_runtime_device_before_constructing_scene(monkeypatch, tmp_path):
    fake = SimpleNamespace(cpu="cpu", cuda="cuda", backend="cuda", device=SimpleNamespace(type="cpu"),
                           init=lambda **_: None)
    monkeypatch.setitem(sys.modules, "genesis", fake)
    monkeypatch.setattr(correction.replay, "version", lambda _: correction.replay.ENGINE_VERSION)
    with pytest.raises(RuntimeError, match="no automatic fallback"):
        correction.replay.run_model(tmp_path / "unused.xml", [], [0, 0, 0], "cuda")
    with pytest.raises(ValueError, match="explicit CPU or CUDA"):
        correction.replay.run_model(tmp_path / "unused.xml", [], [0, 0, 0], "auto")
