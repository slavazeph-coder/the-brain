"""A real SDK proposal paired with authored, explicitly non-hardware telemetry."""

import copy
import json
import subprocess
import sys
from unittest.mock import patch

import pytest

from robotics.intelligence import field
from robotics.intelligence.examples import REQUEST, SCENE
from robotics.intelligence.trial import local_trial
from robotics.localization.contracts import encode, sha


@pytest.fixture(scope="module")
def proposal():
    with (
        patch(
            "robotics.intelligence.ledger._time",
            return_value="2026-01-01T00:00:00.000+00:00",
        ),
        local_trial() as sdk,
    ):
        arm = sdk.connect(robot="piper", environment="workshop")
        arm.save_scene(SCENE, expected_revision=0)
        request = dict(REQUEST, robot="piper", base_m=[0, 0, 0])
        receipt = arm.plan(
            **{k: v for k, v in request.items() if k not in ("robot", "site_id")}
        )
        return request, arm.get_plan(receipt["plan_id"]), arm.scene()


@pytest.fixture
def data(proposal):
    request, receipt, site = copy.deepcopy(proposal)
    device = {
        "variant": "PiPER",
        "serial": "test-serial",
        "firmware": "test-fw",
        "tool": "agilex_piper_finger_origin",
    }
    start = 1767225605000
    cal = {
        "device": device,
        "sensor_id": "camera-1",
        "site_id": "workshop",
        "revision": 1,
        "scene_sha256": site["scene_sha256"],
        "base_m": request["base_m"].copy(),
        "site_from_sensor": [
            [0, -1, 0, 0.1],
            [1, 0, 0, 0.02],
            [0, 0, 1, 0.03],
            [0, 0, 0, 1],
        ],
        "uncertainty_mm": 0.4,
        "valid_from_ms": start - 10000,
        "valid_until_ms": start + 10000,
    }
    result = receipt["result"]
    points = [[*result["start"], 0], *result["actions"]]
    # Inverse of the sensor calibration plus a small known offset.
    samples = [
        {
            "elapsed_ms": i * 50,
            "xyz_m": [y - 0.02 + 0.0005, 0.1 - x, z - 0.03],
            "closed": bool(g),
        }
        for i, (x, y, z, g) in enumerate(points)
    ]
    trace = {
        "origin": "fixture",
        "device": device.copy(),
        "sensor_id": "camera-1",
        "started_ms": start,
        "plan_id": receipt["plan_id"],
        "request_sha256": receipt["request_sha256"],
        "result_sha256": receipt["result_sha256"],
        "samples": samples,
    }
    outcome = {"observer_id": "test-reviewer", "status": "success", "interventions": []}
    return {
        "request": request,
        "receipt": receipt,
        "site": site,
        "calibration": cal,
        "trace": trace,
        "outcome": outcome,
    }


def write(root, data):
    raw = b"Authored sample. No hardware involved."
    (root / "evidence.bin").write_bytes(raw)
    data["trace"]["calibration_sha256"] = sha(encode(data["calibration"]))
    data["outcome"]["trace_sha256"] = sha(encode(data["trace"]))
    data["outcome"]["evidence_sha256"] = sha(raw)
    for name, value in data.items():
        (root / (name + ".json")).write_bytes(encode(value))


def check(root):
    return field.review(root, tolerance_mm=1, jitter_ms=5)


def cli(root):
    return subprocess.run(
        [
            sys.executable,
            "-m",
            "robotics.intelligence.field",
            str(root),
            "--tolerance-mm",
            "1",
            "--jitter-ms",
            "5",
        ],
        check=False,
        capture_output=True,
        text=True,
        timeout=30,
    )


def test_compare_and_cli_without_modifying_inputs(tmp_path, data):
    write(tmp_path, data)
    before = {f.name: f.read_bytes() for f in tmp_path.iterdir()}
    result = cli(tmp_path)
    assert result.returncode == 3, result.stderr
    report = json.loads(result.stdout)
    assert report == check(tmp_path)
    assert report["reasons"] == ["fixture_only"]
    assert report["peak_position_error_mm"] == pytest.approx(0.5)
    assert (
        report["samples"]
        == report["expected_samples"]
        == report["compared_samples"]
        == 57
    )
    assert report["file_sha256"] == {k: sha(v) for k, v in before.items()}
    assert all(
        k not in result.stdout
        for k in ("test-serial", "test-reviewer", "test-fw", "actions", "xyz_m")
    )
    assert before == {f.name: f.read_bytes() for f in tmp_path.iterdir()}


def test_claimed_source_is_never_proof(tmp_path, data):
    # Exercise a claim without persisting it as physical evidence.
    data["trace"]["origin"] = "operator_recording"
    write(tmp_path, data)
    report = check(tmp_path)
    assert report["review"] == "awaiting_human_review"
    assert not report["physical_validated"] and not report["dispatch_allowed"]
    assert not report["reasons"]


@pytest.mark.parametrize(
    "mutate",
    [
        lambda d: d["calibration"]["device"].update(serial="other"),
        lambda d: d["trace"].update(sensor_id="other"),
        lambda d: d["calibration"].update(uncertainty_mm=0),
        lambda d: d["calibration"].update(base_m=[0.01, 0, 0]),
        lambda d: d["calibration"].update(revision=2),
        lambda d: d["calibration"]["site_from_sensor"][2].__setitem__(2, -1),
        lambda d: d["calibration"].update(
            valid_until_ms=d["trace"]["started_ms"] + 2799
        ),
        lambda d: d["trace"].update(started_ms=d["trace"]["started_ms"] - 5500),
        lambda d: d["trace"]["samples"][1].update(elapsed_ms=0),
        lambda d: d["trace"]["samples"][2].update(closed=0),
        lambda d: d["outcome"].update(
            interventions=[{"elapsed_ms": 2850, "kind": "stop"}]
        ),
        lambda d: d["outcome"].update(status="approved"),
        lambda d: d["site"].update(current=False),
        lambda d: d["site"]["scene"].update(obstacles=[]),
        lambda d: d["receipt"].update(current=False),
        lambda d: d["receipt"].update(plan_id="p_" + "0" * 32),
        lambda d: d["trace"].update(request_sha256="f" * 64),
        lambda d: d["request"].update(controller="snn"),
        lambda d: d["receipt"]["result"]["actions"][1].__setitem__(0, 0),
    ],
)
def test_invalid_binding_or_measurement(tmp_path, data, mutate):
    mutate(data)
    write(tmp_path, data)
    with pytest.raises(ValueError):
        check(tmp_path)


@pytest.mark.parametrize(
    "change", [{"variant": "PiPER-H"}, {"tool": "third-party-hand"}]
)
def test_wrong_arm_even_with_matching_calibration_and_trace(tmp_path, data, change):
    for name in ("calibration", "trace"):
        data[name]["device"].update(**change)
    write(tmp_path, data)
    with pytest.raises(ValueError, match="base PiPER"):
        check(tmp_path)


def test_false_reach_claim_rehashed(tmp_path, data):
    receipt = data["receipt"]
    receipt["result"]["reach"]["link_collisions_checked"] = True
    data["trace"]["result_sha256"] = receipt["result_sha256"] = field.fingerprint(
        receipt["result"]
    )
    write(tmp_path, data)
    with pytest.raises(ValueError, match="Native proposal differs"):
        check(tmp_path)


def test_interrupted_and_unreliable_trace_preserves_all_objections(tmp_path, data):
    data["trace"]["origin"] = "operator_recording"
    data["trace"]["samples"].pop()
    data["trace"]["samples"][5].update(elapsed_ms=258, closed=True)
    data["trace"]["samples"][7]["xyz_m"][0] += 0.01
    data["outcome"].update(
        status="failed", interventions=[{"elapsed_ms": 305, "kind": "manual_assist"}]
    )
    write(tmp_path, data)
    report = check(tmp_path)
    assert report["worst_index"] == 7 and report["peak_clock_error_ms"] == 8
    assert report["samples"] == 56 and report["interventions"] == 1
    assert report["grip_mismatches"] == 1
    assert set(report["reasons"]) == {
        "clock_mismatch",
        "position_mismatch",
        "grip_state_mismatch",
        "intervention",
        "reported_failed",
        "sample_count_mismatch",
    }


def test_declared_uncertainty_consumes_tolerance(tmp_path, data):
    data["calibration"].update(uncertainty_mm=0.7)
    write(tmp_path, data)
    assert "position_mismatch" in check(tmp_path)["reasons"]
    for distance, jitter in [(float("nan"), 1), (1, 25), (0, 1), (1, True)]:
        with pytest.raises(ValueError):
            field.review(tmp_path, tolerance_mm=distance, jitter_ms=jitter)


def test_raw_bytes_and_duplicate_keys_are_checked(tmp_path, data):
    write(tmp_path, data)
    (tmp_path / "evidence.bin").write_bytes(b"Other evidence")
    with pytest.raises(ValueError, match="digest"):
        check(tmp_path)
    write(tmp_path, data)
    trace = tmp_path / "trace.json"
    trace.write_bytes(trace.read_bytes() + b" ")
    with pytest.raises(ValueError, match="digest"):
        check(tmp_path)
    write(tmp_path, data)
    outcome = tmp_path / "outcome.json"
    outcome.write_bytes(b'{"status":"failed",' + outcome.read_bytes()[1:])
    result = cli(tmp_path)
    assert result.returncode == 2 and not result.stdout
    assert "test-serial" not in result.stderr and "Traceback" not in result.stderr
