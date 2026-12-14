"""Bounded cross-site history with separate simulation and operator verdicts."""

import httpx
import pytest
from brainsnn import Brain, BrainError

from robotics.intelligence.examples import REQUEST, SCENE
from robotics.intelligence.ledger import Ledger, LedgerError
from robotics.intelligence.service import create_app
from tests.intelligence.test_service import serve


@pytest.fixture
def db():
    ledger = Ledger(":memory:")
    try:
        yield ledger
    finally:
        ledger.close()


def test_sdk_fleet_across_sites_models_and_revisions(db):
    with serve(create_app(db)) as url:
        key = db.provision("lab", 0)
        brain = Brain(api_key=key, base_url=url)
        other = Brain(api_key=db.provision("other", 0), base_url=url)
        assert httpx.get(url + "/v1/fleet", trust_env=False).status_code == 401
        for value in (True, 0, 101, "1&limit=99"):
            with pytest.raises(ValueError):
                brain.fleet(value)
        assert httpx.get(url + "/v1/fleet?limit=101", trust_env=False,
                         headers={"Authorization": "Bearer " + key}).status_code == 422

        arm = brain.connect(robot="tabletop", environment="workshop")
        arm.save_scene(SCENE, expected_revision=0)
        args = {"revision": 1, "start": REQUEST["start"]}
        blocked = arm.plan("pick_and_place", model="direct", idempotency_key="same", **args)
        assert arm.plan("pick_and_place", model="direct", idempotency_key="same", **args)["replayed"]
        arm.plan("pick_and_place", model="auto", **args)
        arm.record(blocked, source="field", status="failed")
        for _ in range(2):
            arm.record(blocked, source="field", status="success", notes="confidential",
                       idempotency_key="correction")
        arm.record(blocked, source="operator", status="intervened")
        arm.record(blocked, source="simulation", status="failed")

        rover = brain.connect(robot="mobile", environment="hall")
        rover.save_scene({"kind": "mobile", "rows": ["......."] * 5, "cell_size_m": 0.5,
                          "origin_m": [0, 0]}, expected_revision=0)
        rover.plan("navigate", revision=1, start=[0.75, 1.25], goal=[2.75, 1.25], radius_m=0.15)
        summary = brain.fleet()
        assert other.fleet()["scanned_plans"] == 0
        assert summary["scanned_plans"] == 3 and not summary["truncated"]
        assert not summary["physical_validated"] and "confidential" not in str(summary)
        groups = {g["model"]: g for g in summary["groups"]}
        assert groups["astar"]["site_id"] == "hall" and groups["astar"]["robot"] == "mobile"
        assert groups["auto"]["simulation"]["passed"] == 1
        assert groups["direct"]["simulation"] == {"passed": 0, "failed": 1, "unchecked": 0}
        assert groups["direct"]["operator_reported"] == {
            "field": {"success": 1}, "operator": {"intervened": 1}, "simulation": {"failed": 1},
        }
        assert brain.fleet(1)["truncated"] and brain.fleet(1)["groups"] == [groups["astar"]]
        arm.save_scene(SCENE, expected_revision=1)
        arm.record(blocked, source="operator", status="failed")
        assert brain.fleet()["stale_excluded"] == 2
        assert brain.fleet()["groups"] == [groups["astar"]]
        db.revoke("lab")
        with pytest.raises(BrainError, match="invalid_key"):
            brain.fleet()


def test_unchecked_proposals_and_bounded_reports(db):
    key = db.provision("sample", 0)
    db.put_site(key, "a", 0, {}, "init")
    for i in range(3):
        row = db.plan(key, "a", 1, {"robot": "panda-libero", "model": "pi05"}, str(i), 0,
                      lambda scene: {"passed": False, "simulation_checked": False, "x": "x" * 3_000_000})
    for i in range(17):
        db.outcome(key, row["plan_id"], {"status": "inconclusive", "source": "field"}, str(i))
    result = db.fleet(key)
    assert result["truncated"] and result["scanned_plans"] == 2
    group, = result["groups"]
    assert group["plans"] == 2 and group["simulation"] == {"passed": 0, "failed": 0, "unchecked": 2}
    assert group["plans_with_truncated_reports"] == 1
    assert group["operator_reported"] == {"field": {"inconclusive": 1}}


def test_fleet_rejects_corrupted_results(db):
    key = db.provision("sample", 0)
    db.put_site(key, "a", 0, {}, "init")
    db.plan(key, "a", 1, {}, "plan", 0, lambda scene: {})
    db._db.execute("DROP TRIGGER immutable_plans_UPDATE")
    db._db.execute("UPDATE plans SET result='{\"passed\":true}'")
    with pytest.raises(LedgerError, match="evidence_digest_mismatch"):
        db.fleet(key)


def test_record_refuses_swapped_plan_ids_and_changed_identity(db):
    with serve(create_app(db)) as url:
        brain = Brain(api_key=db.provision("lab", 0), base_url=url)
        first, second = (brain.connect(robot="tabletop", environment=s) for s in ("a", "b"))
        for robot in (first, second):
            robot.save_scene(SCENE, expected_revision=0)
        left, right = (robot.plan("pick_and_place", revision=1, start=REQUEST["start"])
                       for robot in (first, second))
        for field, replacement in (("plan_id", right["plan_id"]), ("revision", 2),
                                   ("request_sha256", "a" * 64), ("scene_sha256", "b" * 64),
                                   ("robot", "piper")):
            with pytest.raises(ValueError):
                first.record({**left, field: replacement}, status="success", source="field")
        for robot in (first, second):
            assert robot.history()["plans"][0]["outcome_count"] == 0
        first.save_scene(SCENE, expected_revision=1)
        assert first.record(left, status="failed", source="field")["plan_id"] == left["plan_id"]
