"""Review original exports, exercise offline limits, and challenge self-rehashed claims."""
import json
from pathlib import Path
import subprocess
import sys

import pytest

from robotics.embodied.contracts import content_hash
from robotics.intelligence import review


ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "brainsnn-r3f-app/public/platform/robot-lab/runs.js"
RUNS = json.loads(SOURCE.read_text(encoding="utf-8").split(
    "window.BRAINSNN_RUNS_RAW = ", 1)[1].split(";\n", 1)[0])


@pytest.mark.parametrize("raw", RUNS, ids=[json.loads(r)["label"] for r in RUNS])
def test_published_rows_replay_including_failure(raw):
    original = json.loads(raw)["receipt"]["result"]
    result = review.review(raw)
    assert result["passed"] == original["passed"]
    assert result["reason"] == original["reason"]
    assert result["motion"]["passed"] == original["motion_passed"]
    assert result["grasp"]["held"] == original["grasp"]["held"]
    assert result["grasp"]["recomputed"] is False
    assert result["simulationOnly"] is True
    assert result["issuerAuthenticated"] is result["currentSiteVerified"] is False
    assert result["dispatchAllowed"] is result["physicalValidated"] is False
    assert "actions" not in result["motion"] and "request" not in result
    if original["reason"] == "collision":
        assert result["motion"]["actionCount"] == 0 and "failed_step" in result["motion"]
    if original["reason"] == "grasp_failed":
        assert result["motion"]["passed"] and result["grasp"]["dropped"]


def test_native_verification_and_no_silent_fallback(monkeypatch):
    raw = next(row for row in RUNS if json.loads(row)["request"]["model"] == "learned")
    report = review.review(raw, native=True)
    assert report["learnedSelectionRecomputed"] and report["grasp"]["recomputed"]
    tampered = json.loads(raw)
    receipt = tampered["receipt"]
    receipt["result"]["grasp"]["trace_sha256"] = "a" * 64
    receipt["result_sha256"] = content_hash(receipt["result"])
    changed = json.dumps(tampered)
    assert not review.review(changed)["grasp"]["recomputed"]
    with pytest.raises(ValueError):
        review.review(changed, native=True)

    def missing(*_):
        raise RuntimeError("no simulation runtime")

    monkeypatch.setattr(review.grasp, "simulate_grasp", missing)
    assert review.review(raw)["motion"]["recomputed"]
    with pytest.raises(RuntimeError):
        review.review(raw, native=True)


@pytest.mark.parametrize("key", ["scene_sha256", "request_sha256", "result_sha256",
                                  "site_id", "model", "robot", "revision", "created_at", "plan_id"])
def test_unbound_receipt_refused(key):
    record = json.loads(RUNS[0])
    record["receipt"][key] = True if key == "revision" else "a" * 64
    with pytest.raises(ValueError):
        review.review(json.dumps(record))


@pytest.mark.parametrize("mutate", [
    lambda result: result.update(hardware_dispatch=True),
    lambda result: result.update(physical_validated=True),
    lambda result: result.update(simulation_only=1),
    lambda result: result.update(simulation_checked=False),
    lambda result: result.update(vision={"current": True}),
    lambda result: result.update(task="new task"),
    lambda result: result["grasp"].update(physical_robot=True),
    lambda result: result["grasp"].update(force_limit_violations=4),
    lambda result: result["grasp"].update(friction_before=.7),
    lambda result: result["grasp"].update(held=True, dropped=True),
    lambda result: result["grasp"].update(held=False, dropped=True, passed=False),
    lambda result: result["candidates"][0].update(passed=True),
    lambda result: result["actions"][0].__setitem__(1, .1),
])
def test_rehashed_contradictions_rejected(mutate):
    record = json.loads(RUNS[0])
    receipt = record["receipt"]
    result = receipt["result"]
    mutate(result)
    result["actions_sha256"] = content_hash(result["actions"])
    receipt["result_sha256"] = content_hash(result)
    with pytest.raises(ValueError):
        review.review(json.dumps(record))


def test_preserve_raw_numeric_types_and_profile():
    record = json.loads(RUNS[0])
    assert record["scene"]["obstacles"][0][2] == 0.0
    record["scene"]["obstacles"][0][2] = 0
    with pytest.raises(ValueError):
        review.review(json.dumps(record))
    record = json.loads(RUNS[0])
    record["request"]["model"] = "hybrid"
    record["request"]["share_geometry"] = True
    with pytest.raises(ValueError):
        review.review(json.dumps(record))


def test_closed_json_and_isolated_cli():
    raw = RUNS[0]
    for bad in (raw.replace('"label":', '"label":"dup","label":', 1),
                raw.replace('"mass_kg":0.12', '"mass_kg":NaN', 1),
                " " * review.MAX_BYTES + raw, str(SOURCE), '{"path":"/anywhere"}'):
        with pytest.raises(ValueError):
            review.review(bad)
    standalone = [sys.executable, "-ISB", review.__file__]
    res = subprocess.run(standalone, input=raw, text=True, capture_output=True, check=True, timeout=10)
    assert json.loads(res.stdout) == review.review(raw)
    invalid = subprocess.run(standalone + [str(SOURCE)], input="private", text=True,
                             capture_output=True, timeout=10)
    assert invalid.returncode == 1 and "private" not in invalid.stderr and not invalid.stdout


def test_native_exports_replay_across_blas_dispatch():
    """The same fixture must replay even when NumPy selects another dot kernel."""
    import os
    import platform

    env = dict(os.environ, OPENBLAS_NUM_THREADS="1")
    if platform.machine().lower() in ("amd64", "x86_64"):
        # The generic x86-64 kernel uses no AVX-512-specific arithmetic. Never
        # require advanced instructions on runners without them.
        env["OPENBLAS_CORETYPE"] = "Prescott"
    rerun = subprocess.run(
        [sys.executable, "-c", (
            "import json, sys\n"
            "from robotics.intelligence.review import review\n"
            "print(json.dumps([review(row, native=True) for row in json.load(sys.stdin)]))"
        )],
        cwd=ROOT, input=json.dumps(RUNS), env=env,
        check=True, capture_output=True, text=True, timeout=45,
    )
    assert json.loads(rerun.stdout) == [review.review(row, native=True) for row in RUNS]


def test_app_only_robot_review_package(tmp_path):
    """Railway builds with only brainsnn-r3f-app and a standard-library Python."""
    import runpy
    import shutil
    import zipfile

    mcp = ROOT / "brainsnn-r3f-app/mcp-server"
    sources = list(runpy.run_path(mcp / "package_reviewer.py")["files"]())
    packaged = shutil.copy(mcp / "robot-review.pyz", tmp_path)
    with zipfile.ZipFile(packaged) as archive:
        assert [(f.filename, archive.read(f)) for f in archive.infolist()] == sources, (
            "Regenerate with python brainsnn-r3f-app/mcp-server/package_reviewer.py"
        )

    def run(raw, *extra):
        return subprocess.run([sys.executable, "-ISB", packaged, *extra], input=raw,
                              text=True, capture_output=True, cwd=tmp_path, timeout=10)

    for raw in RUNS:
        result = run(raw)
        assert result.returncode == 0, result.stderr
        assert json.loads(result.stdout) == review.review(raw)
    tampered = json.loads(RUNS[0])
    tampered["receipt"]["result"]["hardware_dispatch"] = True
    assert run(json.dumps(tampered)).returncode == 1
    assert run(RUNS[0], "--native").returncode == 2
