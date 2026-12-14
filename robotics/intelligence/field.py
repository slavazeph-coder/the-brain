"""Read-only comparison of PiPER tool measurements against a saved simulation."""

from __future__ import annotations

import argparse
import itertools
import json
import math
import time
from datetime import datetime
from pathlib import Path
from typing import Annotated, Literal

from pydantic import Field

from robotics.localization import contracts as geo

from .contracts import Contract, Piper
from .engine import Engine
from .planner import DT, MAX_STEPS, validate_scene
from .providers import fingerprint

Id = Annotated[str, Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$")]
Digest = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]
Stamp = Annotated[int, Field(gt=0, lt=2**53)]
Point = Annotated[list[float], Field(min_length=3, max_length=3)]
STEP_MS = int(DT * 1000)


class Device(Contract):
    variant: Literal["PiPER", "PiPER-H"]
    serial: Id
    firmware: Id
    tool: Id


class Calibration(Contract):
    device: Device
    sensor_id: Id
    site_id: Id
    revision: Stamp
    scene_sha256: Digest
    base_m: Point
    site_from_sensor: list[list[float]]
    uncertainty_mm: float = Field(gt=0)
    valid_from_ms: Stamp
    valid_until_ms: Stamp


class Sample(Contract):
    elapsed_ms: int = Field(ge=0, lt=2**53)
    xyz_m: Point
    closed: bool


class Trace(Contract):
    origin: Literal["fixture", "operator_recording"]
    device: Device
    sensor_id: Id
    calibration_sha256: Digest
    plan_id: str = Field(pattern=r"^p_[0-9a-f]{32}$")
    request_sha256: Digest
    result_sha256: Digest
    started_ms: Stamp
    samples: list[Sample] = Field(min_length=1, max_length=MAX_STEPS + 1)


class Intervention(Contract):
    elapsed_ms: int = Field(ge=0, lt=2**53)
    kind: Literal["stop", "manual_assist", "restart", "other"]


class Observation(Contract):
    observer_id: Id
    trace_sha256: Digest
    evidence_sha256: Digest
    status: Literal["success", "failed", "intervened", "inconclusive"]
    interventions: list[Intervention] = Field(max_length=256)


def _require(condition, message):
    if not condition:
        raise ValueError(message)


def _reproduce(site, receipt, request, trace, cal):
    """Recompute the whole supported proposal. Ignore only the timing measurement."""
    req = Piper.model_validate(request)
    _require(
        req.model != "hybrid"
        and req.frame is None
        and req.captured_at_ms is None
        and req.reuse_grasp_from is None,
        "Expected a local PiPER proposal with a fresh grip trial and no camera data",
    )
    _require(
        isinstance(site, dict)
        and isinstance(receipt, dict)
        and receipt.get("current") is True
        and site.get("current") is True
        and receipt.get("robot") == "piper"
        and receipt.get("model") == req.model
        and receipt.get("plan_id") == trace.plan_id
        and receipt.get("request_sha256")
        == trace.request_sha256
        == fingerprint(req.model_dump()),
        "Expected the matching current PiPER plan",
    )
    scene = validate_scene(site.get("scene"))
    _require(
        type(site.get("revision")) is type(receipt.get("revision")) is int
        and req.site_id == cal.site_id == site.get("site_id") == receipt.get("site_id")
        and req.revision == cal.revision == site["revision"] == receipt["revision"]
        and cal.scene_sha256
        == site.get("scene_sha256")
        == receipt.get("scene_sha256")
        == fingerprint(scene)
        == fingerprint(site["scene"])
        and cal.base_m == req.base_m,
        "Site, revision, scene or arm base mismatch",
    )
    created = datetime.fromisoformat(receipt["created_at"])
    _require(
        created.tzinfo and round(created.timestamp() * 1000) <= trace.started_ms,
        "Capture predates proposal",
    )
    result = receipt["result"]
    _require(
        isinstance(result, dict)
        and result.get("passed") is True
        and fingerprint(result) == receipt.get("result_sha256") == trace.result_sha256,
        "Failed or changed proposal",
    )
    replay = Engine().compute(scene, req)
    replay["latency_ms"] = geo.number(result["latency_ms"], "latency", 0, 1e9)
    _require(fingerprint(replay) == trace.result_sha256, "Native proposal differs")
    return [[*result["start"], 0], *result["actions"]]


def review(directory: Path, *, tolerance_mm: float, jitter_ms: int) -> dict:
    """Read an evidence directory without network, robot or database access."""
    directory = Path(directory)
    tolerance = geo.number(tolerance_mm, "tolerance in mm", 0)
    _require(
        tolerance > 0 and type(jitter_ms) is int and 0 <= 2 * jitter_ms < STEP_MS,
        "Invalid comparison tolerance",
    )
    files = {}

    def load(name):
        raw = geo.read_file(directory / name, 4 * 1024 * 1024)
        files[name] = geo.sha(raw)
        return geo.decode(raw)

    cal = Calibration.model_validate(load("calibration.json"))
    trace = Trace.model_validate(load("trace.json"))
    observed = Observation.model_validate(load("outcome.json"))
    files["evidence.bin"] = geo.sha(
        geo.read_file(directory / "evidence.bin", 64 * 1024 * 1024)
    )
    _require(
        trace.calibration_sha256 == files["calibration.json"]
        and observed.trace_sha256 == files["trace.json"]
        and observed.evidence_sha256 == files["evidence.bin"],
        "Evidence digest mismatch",
    )
    _require(
        trace.device == cal.device and trace.sensor_id == cal.sensor_id,
        "Device or tracker changed",
    )
    _require(
        cal.device.variant == "PiPER"
        and cal.device.tool == "agilex_piper_finger_origin",
        "Only the base PiPER closed-finger origin is modeled",
    )
    matrix = geo.rigid(cal.site_from_sensor)
    elapsed = [s.elapsed_ms for s in trace.samples]
    _require(
        elapsed[0] == 0 and all(a < b for a, b in itertools.pairwise(elapsed)),
        "Non-monotonic or missing initial timestamp",
    )
    _require(
        cal.valid_from_ms <= trace.started_ms
        and trace.started_ms + elapsed[-1]
        <= min(cal.valid_until_ms, time.time_ns() // 1_000_000),
        "Capture outside calibration window or in the future",
    )
    _require(
        all(e.elapsed_ms <= elapsed[-1] for e in observed.interventions),
        "Intervention outside capture",
    )
    reference = _reproduce(
        load("site.json"), load("receipt.json"), load("request.json"), trace, cal
    )

    errors, clock_errors, grip_mismatches = [], [], 0
    for index, (sample, target) in enumerate(zip(trace.samples, reference)):
        point = geo.transform(matrix, geo.vector(sample.xyz_m, 3, "sensor position"))
        errors.append(1000 * math.dist(point, target[:3]))
        clock_errors.append(abs(sample.elapsed_ms - index * STEP_MS))
        grip_mismatches += sample.closed != bool(target[3])
    reasons = []
    if len(trace.samples) != len(reference):
        reasons.append("sample_count_mismatch")
    if max(clock_errors) > jitter_ms:
        reasons.append("clock_mismatch")
    if max(errors) + cal.uncertainty_mm > tolerance:
        reasons.append("position_mismatch")
    if grip_mismatches:
        reasons.append("grip_state_mismatch")
    if observed.interventions or observed.status == "intervened":
        reasons.append("intervention")
    if observed.status != "success":
        reasons.append("reported_" + observed.status)
    if trace.origin == "fixture":
        reasons.append("fixture_only")

    return {
        "schema": "brainsnn-piper-field-review/v1",
        "origin": trace.origin,
        "plan_id": trace.plan_id,
        "request_sha256": trace.request_sha256,
        "result_sha256": trace.result_sha256,
        "site_id": cal.site_id,
        "revision": cal.revision,
        "scene_sha256": cal.scene_sha256,
        "variant": trace.device.variant,
        "device_sha256": fingerprint(trace.device.model_dump()),
        "file_sha256": files,
        "bundle_sha256": fingerprint(files),
        "tolerance_mm": tolerance,
        "jitter_ms": jitter_ms,
        "samples": len(trace.samples),
        "expected_samples": len(reference),
        "compared_samples": len(errors),
        "peak_position_error_mm": max(errors),
        "worst_index": errors.index(max(errors)),
        "uncertainty_mm": cal.uncertainty_mm,
        "peak_clock_error_ms": max(clock_errors),
        "grip_mismatches": grip_mismatches,
        "reported_status": observed.status,
        "interventions": len(observed.interventions),
        "review": "needs_follow_up" if reasons else "awaiting_human_review",
        "hardware_identity_verified": False,
        "current_site_verified": False,
        "reasons": reasons,
        "physical_validated": False,
        "dispatch_allowed": False,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--tolerance-mm", type=float, required=True)
    parser.add_argument("--jitter-ms", type=int, required=True)
    args = parser.parse_args()
    try:
        report = review(
            args.directory, tolerance_mm=args.tolerance_mm, jitter_ms=args.jitter_ms
        )
    except (
        OSError,
        ValueError,
        KeyError,
        TypeError,
        OverflowError,
        RecursionError,
        ImportError,
        RuntimeError,
    ):
        parser.error("Invalid, unsupported or unreproducible PiPER evidence")
    print(json.dumps(report, allow_nan=False))
    return 3 if report["reasons"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
