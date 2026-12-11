"""Portable episode contracts and trace-derived measurements; standard library only."""
from __future__ import annotations

import copy
import hashlib
import json
import math
import re
from typing import Any

EPISODE_SCHEMA = "brainsnn-embodied-episode/v1"
STUDY_SCHEMA = "brainsnn-embodied-study/v1"
FRAME_ID = "embodied-fixture-z-up"
MAX_FRAMES = 2001
MAX_EPISODES = 48
ABLATIONS = ("none", "no-touch", "no-proprioception", "no-vision")
CONTROLLERS = ("feedback", "snn", "cl-sdk")
DEFAULT_CONFIG = {
    "id": "compliant-grasp", "seed": 7, "durationS": 4.0,
    "controlDtS": 0.02, "massKg": 0.08, "frictionBefore": 0.8,
    "frictionAfter": 0.35, "disturbanceAtS": 2.0, "maxGripN": 8.0,
    "visionEnabled": True, "forceLimitN": 8.0, "minObjectHeightM": 0.055,
    "split": "development",
}


def number(value: Any, low: float, high: float, name: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or not low <= value <= high:
        raise ValueError(f"{name} must be finite in [{low}, {high}]")
    return float(value)


def integer(value: Any, low: int, high: int, name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
        raise ValueError(f"{name} must be an integer in [{low}, {high}]")
    return value


def vector(value: Any, length: int, low: float, high: float, name: str) -> list[float]:
    if not isinstance(value, list) or len(value) != length:
        raise ValueError(f"{name} needs {length} numbers")
    return [number(v, low, high, name) for v in value]


def bounded_json(value: Any, depth: int = 0) -> None:
    """Reject unbounded or non-JSON metadata before serialization or UI import."""
    if depth > 12:
        raise ValueError("Metadata nesting exceeds limit")
    if value is None or isinstance(value, bool):
        return
    if isinstance(value, str):
        if len(value) > 8192 or "\x00" in value:
            raise ValueError("Metadata string exceeds limit")
    elif isinstance(value, (int, float)):
        number(value, -1e15, 1e15, "metadata value")
    elif isinstance(value, list):
        if len(value) > 4096:
            raise ValueError("Metadata array exceeds limit")
        for item in value:
            bounded_json(item, depth + 1)
    elif isinstance(value, dict):
        if len(value) > 128 or not all(isinstance(k, str) and len(k) <= 128 for k in value):
            raise ValueError("Invalid metadata object")
        for item in value.values():
            bounded_json(item, depth + 1)
    else:
        raise ValueError("Metadata is not JSON")


def normalize_config(value: dict | None = None) -> dict:
    if value is not None and not isinstance(value, dict):
        raise ValueError("Task configuration must be an object")
    raw = value or {}
    if set(raw) - set(DEFAULT_CONFIG):
        raise ValueError("Unknown task configuration: " + ", ".join(sorted(set(raw) - set(DEFAULT_CONFIG))))
    c = {**DEFAULT_CONFIG, **raw}
    if c["id"] != "compliant-grasp":
        raise ValueError("Unsupported task ID")
    c["seed"] = integer(c["seed"], 0, 2**31 - 1, "seed")
    for key, low, high in (
        ("durationS", 0.5, 10), ("controlDtS", 0.005, 0.05),
        ("massKg", 0.03, 0.3), ("frictionBefore", 0.05, 1.5),
        ("frictionAfter", 0.05, 1.5), ("maxGripN", 0.1, 12),
        ("forceLimitN", 0.1, 30), ("minObjectHeightM", 0.03, 0.09),
    ):
        c[key] = number(c[key], low, high, key)
    c["disturbanceAtS"] = number(c["disturbanceAtS"], 0.1, c["durationS"], "disturbanceAtS")
    steps = c["durationS"] / c["controlDtS"]
    if not math.isclose(steps, round(steps), abs_tol=1e-8) or round(steps) + 1 > MAX_FRAMES:
        raise ValueError("Duration must be a bounded whole number of control intervals")
    if not isinstance(c["visionEnabled"], bool) or c["split"] not in ("development", "held-out"):
        raise ValueError("Invalid visionEnabled or task split")
    return c


def validate_observation(obs: Any) -> dict:
    if not isinstance(obs, dict):
        raise ValueError("Observation must be an object")
    number(obs.get("tS"), 0, 10.000001, "observation.tS")
    for key in ("normalForceN", "shearForceN"):
        vector(obs.get(key), 2, 0, 10000, key)
    vector(obs.get("slipMps"), 2, -100, 100, "slipMps")
    joints = obs.get("jointPositionRad")
    if not isinstance(joints, list) or not 1 <= len(joints) <= 64:
        raise ValueError("Invalid jointPositionRad")
    for item in joints:
        number(item, -100, 100, "jointPositionRad")
    taxels = obs.get("taxelPositionsM")
    if not isinstance(taxels, list) or len(taxels) != 2:
        raise ValueError("Exactly two registered tactile positions are required")
    for point in taxels:
        vector(point, 3, -100, 100, "taxelPositionsM")
    vector(obs.get("objectPositionM"), 3, -100, 100, "objectPositionM")
    vector(obs.get("objectVelocityMps"), 3, -100, 100, "objectVelocityMps")
    if not isinstance(obs.get("objectVisible"), bool):
        raise ValueError("objectVisible must be boolean")
    integer(obs.get("contactCount"), 0, 100000, "contactCount")
    if "frameId" in obs and obs["frameId"] != FRAME_ID:
        raise ValueError("Observation coordinate frame differs")
    if "fingerPointsM" in obs:
        fingers = obs["fingerPointsM"]
        if not isinstance(fingers, list) or len(fingers) != 2:
            raise ValueError("Invalid finger geometry")
        for points in fingers:
            if not isinstance(points, list) or not 2 <= len(points) <= 64:
                raise ValueError("Invalid finger samples")
            for point in points:
                vector(point, 3, -100, 100, "finger point")
    if "objectQuaternionWxyz" in obs:
        q = vector(obs["objectQuaternionWxyz"], 4, -1.0001, 1.0001, "object quaternion")
        if abs(math.sqrt(sum(x * x for x in q)) - 1) > 1e-4:
            raise ValueError("Invalid object rotation")
    if "supportPositionM" in obs:
        vector(obs["supportPositionM"], 3, -100, 100, "support position")
    if "geometry" in obs:
        geometry = obs["geometry"]
        if not isinstance(geometry, dict) or set(geometry) != {"pads"}:
            raise ValueError("Invalid observation geometry")
        pads = geometry["pads"]
        if not isinstance(pads, list) or len(pads) != 2:
            raise ValueError("Exactly two pad geometries are required")
        for side, pad in zip(("left", "right"), pads):
            if not isinstance(pad, dict) or set(pad) != {"side", "positionM", "quaternionWxyz", "sizeM"} or pad["side"] != side:
                raise ValueError("Invalid pad geometry fields or side order")
            vector(pad["positionM"], 3, -100, 100, "pad position")
            vector(pad["sizeM"], 3, .000001, 10, "pad size")
            q = vector(pad["quaternionWxyz"], 4, -1.0001, 1.0001, "pad quaternion")
            if abs(math.sqrt(sum(x * x for x in q)) - 1) > 1e-4:
                raise ValueError("Invalid pad rotation")
    bounded_json(obs)
    return obs


def initial_neural(kind: str) -> dict:
    if kind not in CONTROLLERS:
        raise ValueError("Unsupported controller")
    return {"kind": kind, "observedAtS": 0.0,
            "features": {"normalN": 0.0, "slipMps": 0.0, "bendRad": 0.0,
                         "forceAvailable": False, "proprioceptionAvailable": False,
                         "visionAvailable": False},
            "targetForceN": 1.0, "spikes": [], "counts": {"increase": 0, "decrease": 0}}


def compute_metrics(frames: list[dict], task: dict, runtime: dict, *, completed: bool) -> dict:
    """Definitions deliberately mirror the browser implementation.

    Integrals are right-hand rectangular sums of post-step observations. A force
    limit is evaluated per pad. Holding requires every recorded sample after
    support withdrawal to meet the height threshold and both pads to carry load
    in the final sample. This is a declared simulation task judge.
    """
    if not frames:
        return {"frameCount": 0, "durationS": 0.0, "contactFraction": 0.0,
                "bilateralContactFraction": 0.0, "peakNormalForceN": 0.0,
                "peakGripN": 0.0, "normalImpulseNs": 0.0,
                "slipDistanceM": 0.0, "forceLimitViolations": 0,
                "neuralSpikeCount": 0, "controlUpdates": 0,
                "finalObjectHeightM": None, "minimumObjectHeightM": None,
                "heldAfterRelease": False, "dropped": False,
                "postReleaseSamples": 0, "maxObservationAgeS": 0.0}
    rows = frames[1:]
    contact = bilateral = spikes = violations = 0
    impulse = distance = max_age = 0.0
    peak_force = peak_grip = 0.0
    release = runtime.get("supportWithdrawalS", [0.7, 0.9])[1]
    after = []
    for index, row in enumerate(frames):
        force = row["observation"]["normalForceN"]
        peak_force = max(peak_force, *force)
        peak_grip = max(peak_grip, row["action"]["gripN"])
        spikes += len(row["neural"]["spikes"])
        if index:
            dt = row["tS"] - frames[index - 1]["tS"]
            active = [x >= 0.01 for x in force]
            contact += int(any(active))
            bilateral += int(all(active))
            violations += int(max(force) > task["forceLimitN"])
            impulse += sum(force) * dt
            distance += sum(abs(x) for x in row["observation"]["slipMps"]) / 2 * dt
            max_age = max(max_age, row["tS"] - row["neural"]["observedAtS"])
        if row["tS"] >= release - 1e-9:
            after.append(row)
    heights = [r["observation"]["objectPositionM"][2] for r in frames]
    dropped = any(r["observation"]["objectPositionM"][2] < task["minObjectHeightM"] for r in after)
    held = bool(completed and after and not dropped and
                all(x >= 0.01 for x in frames[-1]["observation"]["normalForceN"]))
    return {"frameCount": len(frames), "durationS": frames[-1]["tS"],
            "contactFraction": contact / len(rows) if rows else 0.0,
            "bilateralContactFraction": bilateral / len(rows) if rows else 0.0,
            "peakNormalForceN": peak_force, "peakGripN": peak_grip,
            "normalImpulseNs": impulse, "slipDistanceM": distance,
            "forceLimitViolations": violations, "neuralSpikeCount": spikes,
            "controlUpdates": len(rows), "finalObjectHeightM": heights[-1],
            "minimumObjectHeightM": min(heights), "heldAfterRelease": held,
            "dropped": dropped, "postReleaseSamples": len(after),
            "maxObservationAgeS": max_age}


def _equivalent(a: Any, b: Any) -> bool:
    if isinstance(a, bool) or isinstance(b, bool) or a is None or b is None:
        return a is b
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return math.isfinite(a) and math.isfinite(b) and math.isclose(a, b, abs_tol=1e-8, rel_tol=1e-8)
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(_equivalent(a[k], b[k]) for k in a)
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(_equivalent(x, y) for x, y in zip(a, b))
    return a == b


def validate_episode(value: Any) -> dict:
    if not isinstance(value, dict) or value.get("schema") != EPISODE_SCHEMA or value.get("origin") != "simulated":
        raise ValueError("Unsupported embodied episode")
    allowed = {"schema", "origin", "runtime", "task", "controller", "frames", "metrics", "evidence", "status", "failure", "initialObservation", "siteBinding"}
    if set(value) - allowed:
        raise ValueError("Unknown episode fields")
    task = normalize_config(value.get("task"))
    runtime = value.get("runtime")
    if not isinstance(runtime, dict) or runtime.get("engine") not in ("mujoco", "sorosimpp"):
        raise ValueError("Unsupported physics engine")
    if runtime.get("frameId") != FRAME_ID or runtime.get("units") != "metres":
        raise ValueError("Unsupported physics coordinate frame or units")
    for flag in ("physicsExecuted", "policyExecuted"):
        if not isinstance(runtime.get(flag), bool):
            raise ValueError("Execution flags must be explicit")
    status = value.get("status")
    if status not in ("completed", "failed"):
        raise ValueError("Invalid episode status")
    if status == "completed" and (value.get("failure") is not None or not runtime["physicsExecuted"] or not runtime["policyExecuted"]):
        raise ValueError("Completed episode requires physics and policy execution")
    if status == "failed":
        failure = value.get("failure")
        if not isinstance(failure, dict) or not all(isinstance(failure.get(k), str) and 0 < len(failure[k]) <= 500 for k in ("stage", "type", "message")):
            raise ValueError("Failed episode must retain failure details")
    if runtime["physicsExecuted"]:
        if not isinstance(runtime.get("version"), str) or not runtime["version"] or not re.fullmatch(r"[a-f0-9]{64}", str(runtime.get("modelSha256", ""))):
            raise ValueError("Native execution needs engine version and model hash")
        number(runtime.get("integrationDtS"), 1e-6, 0.05, "integrationDtS")
    if "supportWithdrawalS" in runtime:
        withdrawal = vector(runtime["supportWithdrawalS"], 2, 0, 10, "support withdrawal")
        if withdrawal[0] >= withdrawal[1]:
            raise ValueError("Invalid support withdrawal interval")
    if "objectSizeM" in runtime:
        vector(runtime["objectSizeM"], 3, .0001, 10, "object size")
    if "modelXml" in runtime:
        if not isinstance(runtime["modelXml"], str) or hashlib.sha256(runtime["modelXml"].encode()).hexdigest() != runtime.get("modelSha256"):
            raise ValueError("Physics model hash differs from retained source")
    if "modelBundle" in runtime:
        if content_hash(runtime["modelBundle"]) != runtime.get("modelSha256"):
            raise ValueError("Physics model hash differs from retained bundle")
    controller = value.get("controller")
    if not isinstance(controller, dict) or controller.get("kind") not in CONTROLLERS or controller.get("ablation") not in ABLATIONS:
        raise ValueError("Unsupported controller or ablation")
    if controller.get("biological") is not False or any(runtime.get(k, False) is not False for k in ("biological", "physicalRobot", "calibratedHardware")):
        raise ValueError("Portable simulation cannot claim biological or hardware execution")
    evidence = value.get("evidence")
    expected = {"physics": "native-simulation" if runtime["physicsExecuted"] else "not-executed",
                "biological": False, "physicalRobot": False,
                "controllerLearning": "fixed-rule-adaptation" if controller["kind"] != "cl-sdk" else "sdk-control-only"}
    if evidence != expected:
        raise ValueError("Unsupported execution or learning claim")
    frames = value.get("frames")
    if not isinstance(frames, list) or len(frames) > MAX_FRAMES:
        raise ValueError("Invalid frame count")
    if status == "completed" and len(frames) != round(task["durationS"] / task["controlDtS"]) + 1:
        raise ValueError("Completed episode does not span the declared duration")
    for index, frame in enumerate(frames):
        if not isinstance(frame, dict) or set(frame) - {"seq", "tS", "observation", "neural", "action", "spatial"}:
            raise ValueError("Invalid frame")
        if integer(frame.get("seq"), 0, MAX_FRAMES - 1, "frame.seq") != index:
            raise ValueError("Frame sequence is not contiguous")
        t = number(frame.get("tS"), 0, task["durationS"] + 1e-7, "frame.tS")
        if not math.isclose(t, index * task["controlDtS"], abs_tol=1e-7):
            raise ValueError("Frame clock does not match control intervals")
        obs = validate_observation(frame.get("observation"))
        if not math.isclose(t, obs["tS"], abs_tol=1e-8):
            raise ValueError("Observation clock mismatch")
        action = frame.get("action")
        if not isinstance(action, dict) or set(action) != {"gripN"}:
            raise ValueError("Invalid action")
        number(action["gripN"], 0, task["maxGripN"], "gripN")
        neural = frame.get("neural")
        if not isinstance(neural, dict) or neural.get("kind") != controller["kind"]:
            raise ValueError("Neural source mismatch")
        previous_t = frames[index - 1]["tS"] if index else 0
        if not math.isclose(number(neural.get("observedAtS"), 0, t, "observedAtS"), previous_t, abs_tol=1e-8):
            raise ValueError("Action must consume the preceding observation")
        spikes = neural.get("spikes")
        if not isinstance(spikes, list) or len(spikes) > 2048:
            raise ValueError("Unbounded neural events")
        for spike in spikes:
            if not isinstance(spike, dict):
                raise ValueError("Invalid spike")
            integer(spike.get("channel"), 0, 1023, "channel")
            number(spike.get("tMs"), previous_t * 1000 - 1e-6, t * 1000 + 1e-6, "spike.tMs")
            if spike.get("polarity") not in ("increase", "decrease", "sensory-on", "sensory-off", "recorded"):
                raise ValueError("Invalid spike polarity")
        bounded_json(frame)
    if "siteBinding" in value:
        from .site_frames import bind_points, validate_binding
        binding = value["siteBinding"]
        validate_binding(binding)
        for frame in frames:
            expected_spatial = bind_points(frame["observation"]["taxelPositionsM"],
                observation_frame=runtime["frameId"], observation_timestamp_ns=round(frame["tS"] * 1e9),
                observation_clock_id="embodied-sim-" + str(task["seed"]), site_binding=binding)
            if not _equivalent(frame.get("spatial"), expected_spatial):
                raise ValueError("Spatial receipt differs from retained site binding")
    elif any("spatial" in frame for frame in frames):
        raise ValueError("Spatial receipt needs its retained site binding")
    measured = compute_metrics(frames, task, runtime, completed=status == "completed")
    if not _equivalent(value.get("metrics"), measured):
        raise ValueError("Episode metrics differ from recorded trace")
    bounded_json(runtime)
    bounded_json(controller)
    return value


def compare_episodes(episodes: list[dict]) -> list[dict]:
    """Pair by complete task/model identity; failures stay visible in the result."""
    groups: dict[str, dict] = {}
    for index, episode in enumerate(episodes):
        identity = {"task": episode["task"], "engine": episode["runtime"]["engine"],
                    "modelSha256": episode["runtime"].get("modelSha256"),
                    "ablation": episode["controller"]["ablation"]}
        key = json.dumps(identity, sort_keys=True, separators=(",", ":"))
        group = groups.setdefault(key, {"indices": {}, "identity": identity})
        kind = episode["controller"]["kind"]
        if kind in group["indices"]:
            raise ValueError("Duplicate controller in a matched trial")
        group["indices"][kind] = index
    pairs = []
    for group in groups.values():
        indices = group["indices"]
        if "feedback" not in indices or "snn" not in indices:
            continue
        base, snn = (episodes[indices[k]] for k in ("feedback", "snn"))
        complete = base["status"] == snn["status"] == "completed"
        pairs.append({"feedbackIndex": indices["feedback"], "snnIndex": indices["snn"],
                      "comparable": complete,
                      "reason": None if complete else "A matched execution failed; no performance delta is claimed.",
                      "heldDifference": int(snn["metrics"]["heldAfterRelease"]) - int(base["metrics"]["heldAfterRelease"]) if complete else None,
                      "peakForceDifferenceN": snn["metrics"]["peakNormalForceN"] - base["metrics"]["peakNormalForceN"] if complete else None,
                      "slipDistanceDifferenceM": snn["metrics"]["slipDistanceM"] - base["metrics"]["slipDistanceM"] if complete else None})
    return pairs


def validate_study(value: Any) -> dict:
    if not isinstance(value, dict) or value.get("schema") != STUDY_SCHEMA or value.get("origin") != "simulated":
        raise ValueError("Unsupported embodied study")
    if set(value) != {"schema", "origin", "protocol", "episodes", "pairs"}:
        raise ValueError("Unknown study fields")
    episodes = value.get("episodes")
    if not isinstance(episodes, list) or not 1 <= len(episodes) <= MAX_EPISODES:
        raise ValueError("Invalid study size")
    for episode in episodes:
        validate_episode(episode)
    if not _equivalent(value.get("pairs"), compare_episodes(episodes)):
        raise ValueError("Study comparison differs from episodes")
    bounded_json(value.get("protocol"))
    return value


def canonical_bytes(value: Any) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("utf-8")


def content_hash(value: Any) -> str:
    return hashlib.sha256(canonical_bytes(value)).hexdigest()
