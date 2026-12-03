#!/usr/bin/env python3
"""Bounded, observed-error correction and fresh-process retest of a fixed Reach task.

This runs the existing Genesis replay. It changes only bounded world X/Y commands,
never the scene, target, judge, source recording, model weights, or application code.
"""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(ROOT / "ops/gpu"))
import replay_tabletop as replay
from operator_process import CommandFailure, command, require

MAX_ARCHIVE = 34 * 1024**2
MAX_JSON = 1024**2
MAX_CORRECTION_M = 0.25
MIN_IMPROVEMENT_M = 0.001
NO_REGRESSION_M = 0.001
RETEST_TOLERANCE_M = 0.00001
CALIBRATION = tuple(range(50, 61, 2))
HOLDOUT = tuple(range(61, 81))
GAINS = (0.5, 1.0, 1.25)


def json_bytes(value):
    return (json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False) + "\n").encode()


def bounded_bytes(path, limit):
    path = Path(path)
    require(path.is_file() and not path.is_symlink(), "Use a regular local input file.")
    require(0 < path.stat().st_size <= limit, "Input exceeds its file budget.")
    with path.open("rb") as handle:
        data = handle.read(limit + 1)
    require(0 < len(data) <= limit, "Input exceeds its file budget.")
    return data


def sha(data):
    return hashlib.sha256(data).hexdigest()


def write_json(path, value):
    data = json_bytes(value)
    require(len(data) <= MAX_JSON, "Report exceeds its bounded size.")
    with Path(path).open("xb") as handle:
        handle.write(data)
    return sha(data)


def validate_positions(positions):
    require(isinstance(positions, list) and len(positions) == replay.FRAME_COUNT,
            "Expected every one of the 81 sampled positions.")
    for row in positions:
        replay.vector(row, 3, "observed position")
    return positions


def validate_actions(actions, original):
    require(isinstance(actions, list) and len(actions) == replay.FRAME_COUNT,
            "Expected every one of the 81 bounded actions.")
    require(actions[0] == original[0], "The initial action must remain unchanged.")
    for action, source in zip(actions, original, strict=True):
        replay.vector(action, 2, "candidate action")
        require(-0.48 <= action[0] <= 0.38 and -0.25 <= action[1] <= 0.25,
                "Candidate exceeds the original tabletop travel limits.")
        require(math.dist(action, source) <= MAX_CORRECTION_M + 1e-12,
                "Candidate exceeds the bounded correction distance.")
    return actions


def goal_errors(positions, goal):
    validate_positions(positions)
    replay.vector(goal, 3, "fixed goal")
    return [math.dist(row[:2], goal[:2]) for row in positions]


def score(positions, goal, radius):
    errors = goal_errors(positions, goal)
    return {"calibrationMeanErrorM": sum(errors[i] for i in CALIBRATION) / len(CALIBRATION),
            "holdoutMeanErrorM": sum(errors[i] for i in HOLDOUT) / len(HOLDOUT),
            "holdoutMaxErrorM": max(errors[i] for i in HOLDOUT),
            "finalErrorM": errors[-1], "final200msInsideAtAllSamples": max(errors[-5:]) <= radius}


def propose_actions(original, baseline_positions, goal):
    """Fit only the declared calibration samples; later samples do not guide proposals."""
    validate_positions(baseline_positions)
    residual = [sum(goal[axis] - baseline_positions[i][axis] for i in CALIBRATION) / len(CALIBRATION)
                for axis in range(2)]
    candidates = []
    seen = set()
    for gain in GAINS:
        delta = [v * gain for v in residual]
        length = math.hypot(*delta)
        if length > MAX_CORRECTION_M:
            delta = [v * MAX_CORRECTION_M / length for v in delta]
        actions = []
        for i, action in enumerate(original):
            # Each recorded action applies to the preceding 50 ms interval.
            fraction = min(1.0, max(0.0, (i - 1) * replay.INTERVAL / 2.15))
            ramp = fraction * fraction * (3 - 2 * fraction)
            actions.append([max(-0.48, min(0.38, action[0] + delta[0] * ramp)),
                            max(-0.25, min(0.25, action[1] + delta[1] * ramp))])
        validate_actions(actions, original)
        identity = sha(json_bytes(actions))
        if identity not in seen:
            candidates.append({"gain": gain, "correctionM": delta, "actions": actions})
            seen.add(identity)
    return candidates


def acceptance(candidate, baseline, goal, radius):
    before, after = score(baseline, goal, radius), score(candidate, goal, radius)
    old_errors, new_errors = goal_errors(baseline, goal), goal_errors(candidate, goal)
    checks = {
        "calibrationImproved": after["calibrationMeanErrorM"] <= before["calibrationMeanErrorM"] - MIN_IMPROVEMENT_M,
        "holdoutMeanImproved": after["holdoutMeanErrorM"] <= before["holdoutMeanErrorM"] - MIN_IMPROVEMENT_M,
        "finalErrorImproved": after["finalErrorM"] <= before["finalErrorM"] - MIN_IMPROVEMENT_M,
        "noSampleRegressedBeyondTolerance": all(new <= old + NO_REGRESSION_M for new, old in zip(new_errors, old_errors, strict=True)),
        "heldGoalPreserved": not before["final200msInsideAtAllSamples"] or after["final200msInsideAtAllSamples"],
    }
    return {"accepted": all(checks.values()), "checks": checks, "score": after}


def child_environment():
    names = ("PATH", "HOME", "LANG", "LC_ALL", "TZ", "LD_LIBRARY_PATH", "CUDA_HOME",
             "CUDA_VISIBLE_DEVICES", "NVIDIA_VISIBLE_DEVICES", "NVIDIA_DRIVER_CAPABILITIES", "XDG_CACHE_HOME")
    env = {name: os.environ[name] for name in names if name in os.environ}
    env.update(PYTHONDONTWRITEBYTECODE="1", HF_HUB_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1",
               QD_NUM_THREADS="1", OMP_NUM_THREADS="1", OPENBLAS_NUM_THREADS="1", MKL_NUM_THREADS="1")
    return env


def execute_trial(workspace, actions_path, result_path, backend, log_path, output):
    record = command([sys.executable, "-I", Path(__file__).resolve(), "--workspace", workspace,
                      "--backend", backend, "--trial-actions", actions_path, "--trial-result", result_path],
                     ROOT, 300, child_environment(), log_path=log_path, artifact_root=output,
                     max_file_bytes=64 * 1024**2, max_total_bytes=96 * 1024**2, max_files=128)
    result = json.loads(bounded_bytes(result_path, MAX_JSON))
    require(isinstance(result, dict) and result.get("schema") == "brainsnn.genesis-reach.trial.v1",
            "Invalid native trial receipt.")
    return result, record


def native_trial(workspace, actions_path, result_path, backend):
    require(backend in ("cpu", "cuda"), "Choose an explicit CPU or CUDA backend.")
    archive = bounded_bytes(workspace, MAX_ARCHIVE)
    xml, episode, hashes, start, _, _ = replay.read_workspace(workspace)
    raw_actions = bounded_bytes(actions_path, MAX_JSON)
    payload = json.loads(raw_actions)
    require(isinstance(payload, dict) and payload.get("schema") == "brainsnn.genesis-reach.actions.v1"
            and payload.get("sourceArchiveSha256") == sha(archive), "Actions must bind to the exact source archive.")
    original = [row["action"] for row in episode["frames"]]
    actions = validate_actions(payload.get("actions"), original)
    rows = [{**row, "action": action} for row, action in zip(episode["frames"], actions, strict=True)]
    # This is regenerated canonical XML, never arbitrary XML extracted from the archive.
    model = Path(result_path).with_suffix(".xml")
    with model.open("xb") as handle:
        handle.write(xml)
    try:
        positions, timing = replay.run_model(model, rows, start, backend)
    finally:
        model.unlink()
    validate_positions(positions)
    require(timing.get("backend") == backend and timing.get("physicsEngineExecuted") is True,
            "The native engine did not confirm the selected backend.")
    receipt = {"schema": "brainsnn.genesis-reach.trial.v1", "engine": "Genesis", "engineVersion": replay.ENGINE_VERSION,
               "backend": backend, "sourceArchiveSha256": sha(archive), "sourceSha256": hashes,
               "actionsSha256": sha(raw_actions), "positions": positions, "timing": timing,
               "physicsEngineExecuted": True, "cudaExecuted": backend == "cuda"}
    write_json(result_path, receipt)
    return receipt


def run(workspace, out, *, backend, trial_runner=execute_trial):
    require(backend in ("cpu", "cuda"), "Choose an explicit CPU or CUDA backend.")
    workspace, out = Path(workspace).absolute(), Path(out).absolute()
    require(not out.exists() and not out.is_symlink(), "Choose a fresh correction directory.")
    archive = bounded_bytes(workspace, MAX_ARCHIVE)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.mkdir(mode=0o700)
    (out / "logs").mkdir()
    (out / "trials").mkdir()
    staged = out / "source.zip"
    staged.write_bytes(archive)
    source_hash = sha(archive)
    trials = []
    phase = "validate-source"
    try:
        _, episode, hashes, _, goal, radius = replay.read_workspace(staged)
        original = [row["action"] for row in episode["frames"]]
        def trial(name, actions, role, extra=None):
            nonlocal phase
            # Every trial starts a separate native engine process and immutable initial scene.
            phase = name
            require(sha(bounded_bytes(staged, MAX_ARCHIVE)) == source_hash,
                    "Source archive changed before a native trial.")
            actions_path = out / "trials" / (name + "-actions.json")
            result_path = out / "trials" / (name + "-result.json")
            payload = {"schema": "brainsnn.genesis-reach.actions.v1", "sourceArchiveSha256": source_hash,
                       "actions": validate_actions(actions, original)}
            actions_hash = write_json(actions_path, payload)
            record = {"id": name, "role": role, "status": "running", "actions": actions,
                      "actionsFile": "trials/" + actions_path.name, "actionsSha256": actions_hash,
                      **(extra or {})}
            trials.append(record)
            try:
                result, process = trial_runner(staged, actions_path, result_path, backend, out / "logs" / (name + ".log"), out)
                require(sha(bounded_bytes(staged, MAX_ARCHIVE)) == source_hash, "Source archive changed during a native trial.")
                require(sha(bounded_bytes(actions_path, MAX_JSON)) == actions_hash, "Trial actions changed during execution.")
                require(result.get("sourceArchiveSha256") == source_hash and result.get("sourceSha256") == hashes
                        and result.get("actionsSha256") == actions_hash and result.get("backend") == backend
                        and result.get("engineVersion") == replay.ENGINE_VERSION
                        and result.get("physicsEngineExecuted") is True and result.get("cudaExecuted") is (backend == "cuda"),
                        "Native trial evidence does not match the fixed source, actions, engine and backend.")
                positions = validate_positions(result.get("positions"))
                result_hash = sha(bounded_bytes(result_path, MAX_JSON))
                record.update(status="completed", resultFile="trials/" + result_path.name,
                              resultSha256=result_hash, positions=positions, timing=result.get("timing"),
                              score=score(positions, goal, radius), process=process)
                return record
            except BaseException as error:
                record.update(status="interrupted" if isinstance(error, (KeyboardInterrupt, SystemExit)) else "failed",
                              failureType=type(error).__name__, message=str(error)[:500])
                if hasattr(error, "report"):
                    record["process"] = error.report
                raise
        baseline = trial("00-baseline", original, "baseline")
        proposals = propose_actions(original, baseline["positions"], goal)
        completed = []
        for index, proposal in enumerate(proposals):
            try:
                completed.append(trial(f"{index + 1:02d}-candidate", proposal["actions"], "candidate",
                                       {"gain": proposal["gain"], "correctionM": proposal["correctionM"]}))
            except CommandFailure:
                # A failed bounded candidate stays in the report and is never selected.
                require(sha(bounded_bytes(staged, MAX_ARCHIVE)) == source_hash,
                        "Source archive changed during a failed native trial.")
                continue
        chosen = min(completed, key=lambda row: row["score"]["calibrationMeanErrorM"], default=None)
        accepted = False
        validation = None
        retest = None
        if chosen is not None:
            validation = acceptance(chosen["positions"], baseline["positions"], goal, radius)
            # Select only on calibration; the disjoint later-time samples can reject it.
            if validation["accepted"]:
                retest = trial("04-retest", chosen["actions"], "retest", {"candidateId": chosen["id"]})
                retest_validation = acceptance(retest["positions"], baseline["positions"], goal, radius)
                deviation = max(math.dist(a, b) for a, b in zip(chosen["positions"], retest["positions"], strict=True))
                retest["validation"] = retest_validation
                retest["maxSampledRepeatDeviationM"] = deviation
                accepted = retest_validation["accepted"] and deviation <= RETEST_TOLERANCE_M
        # An unaccepted proposal never replaces the baseline. Goal outcome belongs
        # to the selected final result, including an already-successful baseline.
        final_result = retest if accepted else baseline
        report = {"schema": "brainsnn.genesis-reach.correction.v1", "status": "completed", "accepted": accepted,
                  "finalResultId": final_result["id"],
                  "goalReached": final_result["score"]["final200msInsideAtAllSamples"],
                  "baselineGoalReached": baseline["score"]["final200msInsideAtAllSamples"],
                  "retestGoalReached": retest["score"]["final200msInsideAtAllSamples"] if retest else None,
                  "objective": "Reduce horizontal distance to the original fixed goal; scene and judge remain unchanged.",
                  "engine": "Genesis", "engineVersion": replay.ENGINE_VERSION, "backend": backend,
                  "sourceArchiveSha256": source_hash, "sourceSha256": hashes, "sourceFile": "source.zip",
                  "sourceConfig": episode["config"], "fixedGoal": goal, "goalRadiusM": radius,
                  "candidateBudget": 3, "calibrationIndices": list(CALIBRATION), "holdoutIndices": list(HOLDOUT),
                  "holdoutScope": "Disjoint later samples of this same fixed task; not unseen scenes or physical validation.",
                  "maxActionCorrectionM": MAX_CORRECTION_M, "minImprovementM": MIN_IMPROVEMENT_M,
                  "noRegressionToleranceM": NO_REGRESSION_M, "retestToleranceM": RETEST_TOLERANCE_M,
                  "chosenCandidateId": chosen["id"] if chosen else None, "validation": validation, "trials": trials,
                  "physicsEngineExecuted": True, "cudaExecuted": backend == "cuda",
                  "renderedObservation": False, "learnedPolicyExecuted": False, "applicationCodeChanged": False,
                  "physicalValidation": False, "dedicatedTenantIsolationVerified": False}
        write_json(out / "correction.json", report)
        return report
    except BaseException as error:
        write_json(out / "failure.json", {"schema": "brainsnn.genesis-reach.correction.v1", "status": "failed",
                                         "accepted": False, "stage": phase, "failureType": type(error).__name__,
                                         "message": str(error)[:1000], "sourceArchiveSha256": source_hash,
                                         "backend": backend, "trials": trials})
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workspace", type=Path, required=True)
    parser.add_argument("--backend", choices=("cpu", "cuda"), required=True)
    parser.add_argument("--out", type=Path, help="Fresh correction report directory; failed trials remain available")
    parser.add_argument("--trial-actions", type=Path, help=argparse.SUPPRESS)
    parser.add_argument("--trial-result", type=Path, help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.trial_actions is not None or args.trial_result is not None:
        if args.trial_actions is None or args.trial_result is None or args.out is not None:
            parser.error("Internal native trials require exactly both trial paths.")
        native_trial(args.workspace, args.trial_actions, args.trial_result, args.backend)
        return 0
    if args.out is None:
        parser.error("Choose a fresh --out directory.")
    report = run(args.workspace, args.out, backend=args.backend)
    print(json.dumps({"accepted": report["accepted"], "backend": report["backend"],
                      "report": str(args.out / "correction.json")}, indent=2))
    return 0 if report["accepted"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
