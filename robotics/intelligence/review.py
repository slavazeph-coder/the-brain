"""Offline review of a Robot Lab ‘Save JSON’ export. Input only via stdin."""
from __future__ import annotations

from datetime import datetime
from hashlib import sha256
from importlib.resources import files
import json
from pathlib import Path
import re
import sys

if __name__ == "__main__" and not __package__:
    # The stdio bridge starts this fixed file with Python isolated mode.
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from robotics.embodied.contracts import content_hash, normalize_config
from robotics.intelligence import grasp, planner

MAX_BYTES = 512 * 1024
RECEIPT = {"site_id", "revision", "model", "robot", "plan_id", "current", "replayed",
           "created_at", "cost_microusd", "scene_sha256", "request_sha256",
           "result_sha256", "result"}
REQUEST = {"site_id", "revision", "task", "robot", "start", "mass_kg", "friction",
           "model", "controller"}


def _require(condition):
    if not condition:
        raise ValueError("Unsupported or inconsistent Robot Lab export")


def _pairs(items):
    obj = dict(items)
    _require(len(items) == len(obj))
    return obj


def _number(x, low, high):
    _require(type(x) in (int, float) and low <= x <= high)
    return float(x)


def _request(raw, scene):
    # Restrict to the exact local form. No peer, URLs, prompts or frame payloads.
    _require(type(raw) is dict and raw.keys() == REQUEST)
    _require(raw["robot"] == "tabletop" and raw["task"] == "Move the print to the tray")
    _require(raw["model"] in (*planner.POLICIES, "auto", "learned"))
    _require(raw["controller"] in grasp.POLICIES)
    _require(type(raw["revision"]) is int and 0 < raw["revision"] < 2**53)
    _require(isinstance(raw["site_id"], str) and
             re.fullmatch("[A-Za-z0-9][A-Za-z0-9_-]{0,63}", raw["site_id"]))
    return dict(raw, start=planner.validate_start(scene, raw["start"]),
                mass_kg=_number(raw["mass_kg"], .03, .3), friction=_number(raw["friction"], .05, 1.5),
                frame=None, captured_at_ms=None, max_age_ms=3000, actions=None, share_geometry=False)


def _grip(sample, req):
    """Validate the recorded summary without claiming to have the trace."""
    m, f = req["mass_kg"], req["friction"]
    task = normalize_config({"massKg": m, "frictionBefore": f, "frictionAfter": f})
    _require(type(sample) is dict)
    for key in ("model_sha256", "source_sha256", "trace_sha256"):
        _require(type(sample[key]) is str and re.fullmatch("[0-9a-f]{64}", sample[key]))
    _require(type(sample["version"]) is str and re.fullmatch(r"[0-9]{1,4}(\.[0-9]{1,4}){2}", sample["version"]))
    violations, held, dropped = (sample[k] for k in ("force_limit_violations", "held", "dropped"))
    _require(type(violations) is int and 0 <= violations <= 200)
    _require(type(held) is bool and type(dropped) is bool and not (held and dropped))
    peak = _number(sample["peak_force_n"], 0, 10000)
    _require((peak > task["forceLimitN"]) == (violations > 0))
    spikes = sample["spikes"]
    _require(type(spikes) is int and 0 <= spikes <= 200 * 2048)
    _require(req["controller"] == "snn" or spikes == 0)
    return {
        "schema": "brainsnn-grasp-screen/v1", "origin": "simulated", "physical_robot": False,
        "fixture": task["id"], "engine": "mujoco", "controller": req["controller"], "ablation": "none",
        "mass_kg": m, "friction_before": f, "friction_after": f, "duration_s": task["durationS"],
        "sample_dt_s": task["controlDtS"], "samples": 201, "task_sha256": content_hash(task),
        "min_height_m": task["minObjectHeightM"], "force_limit_n": task["forceLimitN"],
        "peak_force_n": peak, "peak_command_n": _number(sample["peak_command_n"], 0, task["maxGripN"]),
        "slip_mm": _number(sample["slip_mm"], 0, 400001),
        "normal_impulse_ns": _number(sample["normal_impulse_ns"], 0, 80001),
        "held": held, "dropped": dropped, "force_limit_violations": violations,
        "passed": held and violations == 0, "spikes": spikes,
        **{k: sample[k] for k in ("version", "source_sha256", "model_sha256", "trace_sha256")},
    }


def _check(record, native):
    _require(type(record) is dict and record.keys() == {"label", "request", "scene", "receipt"})
    _require(type(record["label"]) is str and 1 <= len(record["label"]) <= 120)
    scene = planner.validate_scene(record["scene"])
    req = _request(record["request"], scene)
    receipt = record["receipt"]
    _require(type(receipt) is dict and receipt.keys() == RECEIPT)
    for key in ("site_id", "revision", "model", "robot"):
        _require(type(receipt[key]) is type(req[key]) and receipt[key] == req[key])
    _require(type(receipt["current"]) is bool and type(receipt["replayed"]) is bool)
    _require(type(receipt["cost_microusd"]) is int and 0 <= receipt["cost_microusd"] < 2**53)
    _require(re.fullmatch("p_[a-f0-9]{32}", receipt["plan_id"]))
    _require(datetime.fromisoformat(receipt["created_at"]).tzinfo is not None)
    _require(receipt["scene_sha256"] == content_hash(record["scene"]) == content_hash(scene))
    _require(receipt["request_sha256"] == content_hash(req))
    result = receipt["result"]
    _require(type(result) is dict and receipt["result_sha256"] == content_hash(result))
    grip = _grip(result["grasp"], req)
    policy, extra = req["model"], {}
    if policy == "learned":
        policy = result["policy"]
        _require(policy in planner.POLICIES)
        weights = files("robotics.intelligence").joinpath("learned.weights.json")
        extra["weights_sha256"] = sha256(weights.read_bytes()).hexdigest()
    route = planner.plan(scene, req["start"], policy=policy)
    combined = route["passed"] and grip["passed"]
    expected = {
        **route, **extra, "schema": "brainsnn-proposal-result/v1", "robot": "tabletop",
        "simulation_only": True, "simulation_checked": True, "hardware_dispatch": False,
        "physical_validated": False, "task": "pick_and_place", "motion_passed": route["passed"],
        "passed": combined, "reason": "grasp_failed" if route["passed"] and not combined else route["reason"],
        "grasp": grip, "action_space": "xyz_m_open0_closed1", "actions_sha256": content_hash(route["actions"]),
        "captured_at_ms": None, "vision": None, "latency_ms": _number(result["latency_ms"], 0, 1e9),
        **{k: req[k] for k in ("start", "controller", "mass_kg", "friction", "model")},
    }
    _require(receipt["result_sha256"] == content_hash(expected))
    if native:
        if req["model"] == "learned":
            from robotics.intelligence.learned import select
            _require(select(scene, req["start"]) == policy)
        rerun = grasp.simulate_grasp(req["controller"], req["mass_kg"], req["friction"])
        _require(content_hash(grip) == content_hash(rerun))

    return {
        "schema": "brainsnn-robot-review/v1", "simulationOnly": True, "dispatchAllowed": False,
        "physicalValidated": False, "issuerAuthenticated": False, "currentSiteVerified": False,
        "revision": req["revision"], "resultSha256": receipt["result_sha256"],
        "sceneSha256": receipt["scene_sha256"], "requestSha256": receipt["request_sha256"],
        "passed": combined, "reason": expected["reason"], "model": req["model"],
        "learnedSelectionRecomputed": native and req["model"] == "learned",
        "motion": {**{k: route[k] for k in ("policy", "passed", "reason", "distance_m",
                                             "duration_s", "min_clearance_m", "candidates",
                                             "failed_step", "obstacle_index") if k in route},
                   "recomputed": True, "actionCount": len(route["actions"])},
        "grasp": {**{k: grip[k] for k in ("controller", "passed", "held", "dropped", "slip_mm",
                                           "peak_force_n", "force_limit_violations", "trace_sha256")},
                  "recomputed": native, "fixture": grip["fixture"]},
    }


def review(record_json: str, *, native: bool = False) -> dict:
    """Never echo arbitrary user content, paths, requests or credentials."""
    try:
        _require(type(native) is bool and type(record_json) is str)
        _require(0 < len(record_json.encode("utf-8")) <= MAX_BYTES)
        return _check(json.loads(record_json, object_pairs_hook=_pairs), native)
    except (ValueError, TypeError, KeyError, RecursionError, OverflowError):
        raise ValueError("Unsupported or inconsistent Robot Lab export") from None


def main():
    try:
        _require(sys.argv[1:] in ([], ["--native"]))
        text = sys.stdin.buffer.read(MAX_BYTES + 1).decode("utf-8")
        report = review(text, native=bool(sys.argv[1:]))
        print(json.dumps(report, allow_nan=False))
        return 0
    except ValueError:
        print("Unsupported or inconsistent Robot Lab export", file=sys.stderr)
        return 1
    except (RuntimeError, ImportError, OSError):
        print("Local review runtime unavailable", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
