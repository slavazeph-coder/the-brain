"""Compare named MimicNow G1 evaluations with the timing of a reviewed Grace task.

Offline analysis only. No video, BONES data, checkpoints or simulator required.
See docs/grace-mimicnow.md for the upstream format and interpretation.
"""
import argparse
import hashlib
import json
import math
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]
FPS = 50  # MimicNow's prepared G1 store and evaluator use 20 ms control steps.
SHA256 = r"[a-f0-9]{64}"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def unique(pairs):
    row = dict(pairs)
    require(len(row) == len(pairs), "Duplicate JSON field")
    return row


def finite(value):
    result = float(value)
    require(math.isfinite(result), "Non-finite number")
    return result


def read_json(path, mib):
    path = Path(path)
    limit = mib << 20
    require(path.is_file() and 0 < path.stat().st_size <= limit, "Missing or oversized input")
    with path.open("rb") as stream:
        data = stream.read(limit + 1)
    require(len(data) <= limit, "Oversized input")
    payload = json.loads(data.decode("utf-8"), object_pairs_hook=unique,
                         parse_float=finite, parse_constant=finite)
    require(isinstance(payload, dict), "Expected a JSON object")
    return payload, hashlib.sha256(data).hexdigest(), data


def trial_evidence(trial, data):
    require(trial.get("schema") == "brainsnn.grace.task-trial.v1"
            and trial.get("principal") == "Grace" and trial.get("simulationOnly") is True
            and trial.get("hardwareCommands") is False and trial.get("executionAllowed") is False
            and trial.get("physicalValidated") is False and trial.get("approval") == "fresh-review-required",
            "Expected Grace simulation report")
    for key, pattern in (("id", "task_" + SHA256), ("planId", "replay_" + SHA256),
                         ("receiptId", r"campaign_[a-f0-9]{32}")):
        require(isinstance(trial.get(key), str) and re.fullmatch(pattern, trial[key]), "Invalid " + key)

    # Use the same canonicalization as the browser, including JS number formatting.
    # Nothing in the report is interpreted as code or a filesystem path.
    verify = """
      import { readFileSync } from 'node:fs';
      import { spatialEngineHash } from './brainsnn-r3f-app/public/world/spatial-engine.mjs';
      import { reviewedTiming } from './brainsnn-r3f-app/public/connect/replay/task-trials.mjs';
      const {id, ...body} = JSON.parse(readFileSync(0, 'utf8'));
      reviewedTiming(body.evidence);
      if (id !== 'task_' + spatialEngineHash(body)) process.exitCode = 1;
    """
    result = subprocess.run(["node", "--input-type=module", "-e", verify], input=data, cwd=ROOT,
                            capture_output=True, timeout=15)
    require(result.returncode == 0, "Task digest mismatch or invalid report")

    ev = trial["evidence"]
    require(ev["source"] == "video", "Review an actual video round trip before comparing G1 timing")
    return ev


def evaluation_rows(evaluation):
    """Check the actual scripts/evaluate.py JSON contract, including failure accounting."""
    checkpoint = evaluation.get("checkpoint_sha256")
    require(isinstance(checkpoint, str) and re.fullmatch(SHA256, checkpoint), "Invalid checkpoint hash")
    rows = evaluation.get("per_clip_precise")
    require(isinstance(rows, dict) and 1 <= len(rows) <= 200000
            and type(evaluation.get("evaluated_clips")) is int
            and evaluation["evaluated_clips"] == len(rows), "Inconsistent clip count")
    failed = []
    for name, row in rows.items():
        require(0 < len(name) <= 512 and isinstance(row, dict) and type(row.get("failed")) is bool,
                "Invalid clip")
        total, survived = row.get("full_reference_steps"), row.get("survived_steps")
        require(type(total) is int and type(survived) is int and 0 < survived <= total <= 10000000,
                "Invalid control steps")
        require(all(type(row.get(k)) in (int, float) and 0 <= row[k] <= 1e6
                    for k in ("max_termination_margin", "body_position_rmse_m"))
                and "first_failure_seconds" in row, "Invalid tracking diagnostics")
        failure, margin = row["first_failure_seconds"], row["max_termination_margin"]
        if row["failed"]:
            require(type(failure) in (int, float) and abs(failure - survived / FPS) <= 1e-7
                    and margin >= 1, "Inconsistent G1 failure")
            failed.append(name)
        else:
            require(survived == total and failure is None and margin <= 1, "Incomplete G1 tracking")
    require(type(evaluation.get("n_failed")) is int and evaluation["n_failed"] == len(failed)
            and isinstance(evaluation.get("failed"), list) and len(evaluation["failed"]) == len(failed)
            and all(isinstance(x, str) for x in evaluation["failed"])
            and set(evaluation["failed"]) == set(failed), "Inconsistent failure inventory")
    return rows


def compare_leg(leg, start, end, phases, name, rows):
    require(name in rows, f"Missing selected {leg} G1 clip")
    row = rows[name]
    reference = row["full_reference_steps"] / FPS
    elapsed = end - start
    motion = sum(max(0, min(end, p["endSec"]) - max(start, p["startSec"]))
                 for p in phases if p["kind"] == "motion")
    flags = []
    if row["failed"]:
        flags.append("tracking-failed")
    elif row["max_termination_margin"] > .8:
        flags.append("near-termination")
    if reference > elapsed + 1e-9:
        flags.append("exceeds-window")
    if motion <= 0:
        flags.append("no-visible-motion")
    # A hypothetical common start at real-time speed, never temporal warping.
    failure = row["first_failure_seconds"]
    return {
        "leg": leg, "clipNameSha256": hashlib.sha256(name.encode()).hexdigest(),
        "videoStartSec": start, "videoEndSec": end, "visibleMotionSec": round(motion, 6),
        "referenceSec": reference, "nominalSpareSec": round(elapsed - reference, 6),
        "firstFailureSec": failure,
        "reviewVideoAtSec": round(start + failure, 6) if failure is not None and failure <= elapsed + 1e-9 else None,
        "bodyPositionRmseM": row["body_position_rmse_m"], "maxTerminationMargin": row["max_termination_margin"],
        "findings": flags,
    }


def compare(trial_path, eval_path, outbound, return_clip):
    trial, trial_sha, data = read_json(trial_path, 2)
    ev = trial_evidence(trial, data)
    evaluation, eval_sha, _ = read_json(eval_path, 128)
    rows = evaluation_rows(evaluation)
    legs = [
        compare_leg("outbound", ev["startSec"], ev["handoffSec"], ev["phases"], outbound, rows),
        compare_leg("return", ev["handoffSec"], ev["endSec"], ev["phases"], return_clip, rows),
    ]
    return {
        "schema": "brainsnn.grace.g1-timing.v1", "principal": "Grace", "simulationOnly": True,
        "hardwareCommands": False, "executionAllowed": False, "taskValidated": False,
        "trialId": trial["id"], "planId": trial["planId"], "receiptId": trial["receiptId"],
        "task": ev["task"], "inputSha256": {"video": ev["sha256"], "trial": trial_sha,
            "evaluation": eval_sha, "checkpointReported": evaluation["checkpoint_sha256"]},
        "legs": legs,
        "retestFirst": [leg["leg"] for leg in sorted(legs, key=lambda leg: (
            leg["firstFailureSec"] is None, -leg["maxTerminationMargin"])) if leg["findings"]],
        "scope": "Timing comparison of operator-selected G1 references only. No physical or financial qualification.",
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--trial", required=True, type=Path)
    parser.add_argument("--evaluation", required=True, type=Path)
    parser.add_argument("--outbound", required=True, help="Exact G1 clip name for the outbound leg")
    parser.add_argument("--return-clip", required=True, help="Exact G1 clip name for the return leg")
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    try:
        result = compare(args.trial, args.evaluation, args.outbound, args.return_clip)
        with args.out.open("x", encoding="utf-8") as stream:
            json.dump(result, stream, indent=2, allow_nan=False)
            stream.write("\n")
    except (OSError, ValueError, RecursionError, subprocess.TimeoutExpired) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
