"""A local trial must work without a key, persistent account or hosted model."""

import csv
import json
import subprocess
import sys
from pathlib import Path
from urllib.parse import unquote, urlsplit

import pytest
from brainsnn import BrainError

from robotics.intelligence.review import review
from robotics.intelligence.trial import local_trial
from robotics.intelligence.portable import portable_html


def test_single_command_trial(tmp_path, monkeypatch):
    db = tmp_path / "untouched.sqlite"
    db.write_bytes(b"keep")
    monkeypatch.setenv("BRAINSNN_PEER_URL", "disabled")
    monkeypatch.setenv("BRAINSNN_WORKER_TOKEN", "disabled")
    monkeypatch.setenv("BRAINSNN_API_KEY", "disabled")
    result = subprocess.run(
        [
            sys.executable,
            "-m",
            "robotics.intelligence",
            "--db",
            str(db),
            "trial",
            "--output",
            str(tmp_path / "fresh recordings"),
        ],
        text=True,
        capture_output=True,
        check=True,
        timeout=60,
    )
    path = Path(unquote(urlsplit(result.stdout.strip()).path))
    assert path.parent.parent == tmp_path / "fresh recordings"
    assert db.read_bytes() == b"keep"
    assert {p.name for p in path.parent.iterdir()} == {
        path.name,
        "usage.csv",
        "fleet.json",
    }
    assert "bsnn_" not in result.stdout + result.stderr
    assert all("bsnn_" not in p.read_text() for p in path.parent.iterdir())
    page = path.read_text()
    assert "data-recording-only" in page
    assert 'id="signup"' not in page and 'id="key"' not in page
    assert "fetch(" not in page and "checkout.stripe.com" not in page
    rows = json.loads(
        page.split("window.BRAINSNN_RUNS_RAW = ", 1)[1].split(";\n", 1)[0]
    )
    with (path.parent / "usage.csv").open(newline="") as file:
        items = list(csv.DictReader(file))
    assert len(rows) == len(items) == 5
    assert [json.loads(row)["receipt"]["plan_id"] for row in rows] == [
        item["plan_id"] for item in items
    ]
    assert {review(row)["reason"] for row in rows} == {
        "collision",
        "grasp_failed",
        "ok",
    }
    fleet = json.loads((path.parent / "fleet.json").read_text())
    assert fleet["scanned_plans"] == 5 and not fleet["truncated"]
    assert sum(g["simulation"]["passed"] for g in fleet["groups"]) == 3
    assert sum(g["simulation"]["failed"] for g in fleet["groups"]) == 2


def test_trial_stops_on_exception_and_does_not_enable_remote(monkeypatch):
    monkeypatch.setenv("BRAINSNN_PEER_URL", "disabled")
    with pytest.raises(RuntimeError, match="leave"):
        with local_trial() as client:
            models = client.models()
            assert not models["tabletop"]["hybrid_configured"]
            assert not models["panda-libero"]["configured"]
            raise RuntimeError("leave")
    with pytest.raises(BrainError, match="transport_error"):
        client.usage()


def test_embedded_data_does_not_open_a_script_element():
    row = {"label": "</script><script>assert(false)</script>"}
    page = portable_html([row])
    assert row["label"] not in page
    rows = json.loads(
        page.split("window.BRAINSNN_RUNS_RAW = ", 1)[1].split(";\n", 1)[0]
    )
    assert json.loads(rows[0]) == row
