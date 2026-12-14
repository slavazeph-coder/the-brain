"""Live HTTP integration of the installed SDK with native inference, not a mock API."""

import base64
import csv
import json
import socket
import threading
import time
from contextlib import contextmanager
from io import BytesIO, StringIO

import httpx
import numpy as np
import pytest
import uvicorn
from brainsnn import Brain, BrainError
from PIL import Image

from robotics.intelligence import examples, providers
from robotics.intelligence.engine import Engine
from robotics.intelligence.ledger import Ledger
from robotics.intelligence.service import create_app
from robotics.intelligence.vision import check_overhead


@contextmanager
def serve(app):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        url = f"http://127.0.0.1:{sock.getsockname()[1]}"
        server = uvicorn.Server(
            uvicorn.Config(
                app, log_level="error", access_log=False, proxy_headers=False
            )
        )
        thread = threading.Thread(
            target=server.run, kwargs={"sockets": [sock]}, daemon=True
        )
        thread.start()
        try:
            for _ in range(300):
                if server.started:
                    break
                if not thread.is_alive():
                    break
                time.sleep(0.01)
            assert server.started
            yield url
        finally:
            server.should_exit = True
            thread.join(timeout=6)
            assert not thread.is_alive()


@pytest.fixture(scope="module")
def service(tmp_path_factory):
    db = Ledger(tmp_path_factory.mktemp("test") / "lab.db")
    with serve(create_app(db, price_microusd=7)) as origin:
        yield db, origin
    db.close()


@pytest.fixture
def clients(service, request):
    db, origin = service
    key = db.provision(request.node.name[:64], 700)
    brain = Brain(base_url=origin, api_key=key)
    robot = brain.connect(robot="tabletop", environment="workshop")
    robot.save_scene(examples.SCENE, expected_revision=0)
    return brain, robot, key, origin


def run(robot, **extra):
    return robot.plan(
        examples.REQUEST["task"], revision=1, start=examples.REQUEST["start"], **extra
    )


def test_installed_sdk_end_to_end(clients):
    brain, robot, _, _ = clients
    assert brain.models()["hardware_dispatch"] is False
    receipt = run(robot, idempotency_key="test1")
    replay = run(robot, idempotency_key="test1")
    assert replay["replayed"] and receipt["plan_id"] == replay["plan_id"]
    assert receipt["result"]["policy"] == "detour"
    assert receipt["result"]["grasp"]["held"]
    assert receipt["result"]["passed"]
    assert robot.get_plan(receipt["plan_id"])["result"] == receipt["result"]
    assert robot.simulate(receipt)["same_verdict"]
    assert (
        robot.record(receipt, status="success", source="simulation")["source"]
        == "operator-reported"
    )
    assert robot.history()["plans"][0]["outcome_count"] == 1
    assert brain.usage()["spent_microusd"] == 7
    assert (
        next(iter(csv.DictReader(StringIO(brain.usage_csv()))))["plan_id"]
        == receipt["plan_id"]
    )
    assert run(robot, model="learned")["result"]["weights_sha256"]
    assert not run(robot, model="direct")["result"]["passed"]
    failed = run(robot, controller="snn")
    assert failed["result"]["reason"] == "grasp_failed"
    assert robot.simulate(failed)["passed"] is False
    assert robot.simulate(run(robot, model="direct"))["recomputed"] is False
    robot.save_scene({**examples.SCENE, "obstacles": []}, expected_revision=1)
    assert robot.scene(1)["current"] is False
    assert not robot.get_plan(receipt["plan_id"])["current"]
    for operation in (
        lambda: run(robot, idempotency_key="test1"),
        lambda: robot.simulate(receipt),
    ):
        with pytest.raises(BrainError, match="stale_revision"):
            operation()


def test_tamper_and_permissions(clients):
    brain, robot, key, origin = clients
    r = run(robot)
    actions = r["result"]["actions"]
    actions[0][0] = 7.0
    with pytest.raises(ValueError, match="changed"):
        robot.simulate(r)
    refusal = run(robot, model="replay", actions=[[0.1, 0.2, 0.3, 0]])
    assert not refusal["result"]["passed"]
    with pytest.raises(BrainError, match="invalid_request"):
        run(robot, dispatch=True)
    with pytest.raises(ValueError):
        brain.connect(robot="unknown", environment="workshop")
    with pytest.raises(ValueError):
        Brain(api_key=key, base_url="http://example.org")
    with httpx.Client(base_url=origin, trust_env=False) as c:
        assert c.get("/v1/models").status_code == 401
        assert c.get("/v1/health", headers={"Host": "outside.test"}).status_code == 400
        assert (
            c.get("/v1/health", headers={"Origin": "https://outside.test"}).status_code
            == 403
        )
        assert c.get("/v1/health", headers={"Origin": origin}).status_code == 200
        assert c.get("/lab/").status_code == 200
        assert c.get("/openapi.json").json()["paths"]["/v1/plans"]["post"]["security"]
        assert c.post("/v1/policy", json={}).status_code == 404
        for bad in ['{"x":NaN}', '{"x":1,"x":2}', '{"x":1e900}', '{"x":"\\ud800"}']:
            assert (
                c.post(
                    "/v1/plans",
                    content=bad,
                    headers={"Content-Type": "application/json"},
                ).status_code
                == 400
            )
        assert (
            c.post(
                "/v1/plans",
                content=" " * 2_200_001,
                headers={"Content-Type": "application/json"},
            ).status_code
            == 413
        )
        err = c.post(
            "/v1/plans",
            json={"debug_secret": key},
            headers={"Authorization": "Bearer " + key},
        )
        assert err.status_code == 422 and key not in err.text


def test_mobile_revision_and_outcome(clients):
    brain, _, _, _ = clients
    robot = brain.connect(robot="mobile", environment="hall")
    scene = {
        "kind": "mobile",
        "rows": [".......", "...#...", "...?...", ".......", "......."],
        "cell_size_m": 0.5,
        "origin_m": [0, 0],
    }
    robot.save_scene(scene, expected_revision=0)
    req = {"start": [0.75, 1.25], "goal": [2.75, 1.25], "radius_m": 0.15}
    receipt = robot.plan("navigate", revision=1, **req)
    assert receipt["result"]["distance_m"] > 2
    assert robot.simulate(receipt)["same_verdict"]
    robot.save_scene(dict(scene, rows=["...?..."] * 5), expected_revision=1)
    assert (
        robot.plan("navigate", revision=2, **req)["result"]["reason"] == "no_grid_route"
    )


def marker_frame(shift=0, ambiguous=False):
    image = np.zeros((200, 300, 3), dtype=np.uint8)
    image[95:105, 70 + shift : 80 + shift, 0] = 255
    image[95:105, 220:230, 2] = 255
    if ambiguous:
        image[95:105, 81:85, 0] = 255
    out = BytesIO()
    Image.fromarray(image).save(out, format="PNG")
    return out.getvalue()


def test_marker_change_and_freshness(clients):
    brain, robot, _, _ = clients
    timestamp = lambda: time.time_ns() // 1_000_000
    with pytest.raises(BrainError, match="invalid_scene"):
        run(robot, frame=marker_frame(), captured_at_ms=1)
    assert brain.usage()["plans"] == 0
    assert run(robot, frame=marker_frame(), captured_at_ms=timestamp())["result"][
        "passed"
    ]
    verdict = run(robot, frame=marker_frame(15), captured_at_ms=timestamp())["result"]
    assert verdict["reason"] == "scene_changed" and not verdict["actions"]
    assert "frame_sha256" in verdict["vision"]
    assert base64.b64encode(marker_frame(15)).decode() not in json.dumps(verdict)
    with pytest.raises(ValueError):
        check_overhead(
            base64.b64encode(marker_frame(ambiguous=True)).decode(), examples.SCENE
        )


def test_hybrid_two_services():
    db = Ledger(":memory:")
    secret = "a" * 40
    with serve(create_app(db, worker_secret=secret)) as peer_url:
        peer = providers.Peer(peer_url, secret)
        with serve(create_app(db, Engine(peer=peer))) as url:
            robot = Brain(base_url=url, api_key=db.provision("local", 0)).connect(
                robot="tabletop", environment="bench"
            )
            robot.save_scene(examples.SCENE, expected_revision=0)
            with pytest.raises(BrainError, match="invalid_request"):
                run(robot, model="hybrid")
            result = run(robot, model="hybrid", share_geometry=True)["result"]
            assert result["passed"] and result["peer_policy"] == "detour"
            assert result["proposal_sha256"] and result["policy"] == "hybrid"
    db.close()


def test_untrusted_peer(monkeypatch):
    from fastapi import FastAPI

    app = FastAPI()

    @app.post("/v1/policy")
    def unsafe(payload: dict):
        return {
            "actions": [[1, 1, 1, 1]],
            "schema": "brainsnn-proposal/v1",
            "input_sha256": providers.fingerprint(payload),
            "dt": 0.05,
            "policy": "lift",
            "passed": True,
        }

    with serve(app) as url:
        result = providers.Peer(url, "b" * 32).plan(
            examples.SCENE, examples.REQUEST["start"]
        )
        assert not result["passed"] and not result["actions"]
    with pytest.raises(ValueError):
        providers.Peer("http://server.invalid", "a" * 40)


def test_openpi_adapter_contract_and_missing_runtime(clients, monkeypatch):
    from robotics.arena.workers.arena import runtime

    brain, _, _, _ = clients
    robot = brain.connect(robot="panda-libero", environment="libero")
    scene = {"kind": "libero", "episode": "fixture"}
    robot.save_scene(scene, expected_revision=0)
    buf = BytesIO()
    Image.new("RGB", (224, 224)).save(buf, "PNG")
    content = buf.getvalue()
    request = {
        "task": "Move the cube",
        "revision": 1,
        "model": "pi05",
        "share_observation": True,
        "state": [0.0] * 8,
        "agentview": content,
        "wrist": content,
        "captured_at_ms": time.time_ns() // 1_000_000,
    }
    with pytest.raises(BrainError, match="unavailable"):
        robot.plan(**request)
    assert brain.usage()["plans"] == 0

    class Fixture:
        closed = False
        output = np.zeros((10, 7))

        def infer(self, obs):
            assert obs["observation/image"].shape == (224, 224, 3)
            assert obs["observation/state"].shape == (8,)
            return {"actions": self.output}

        def close(self):
            self.closed = True

    fixture = Fixture()
    monkeypatch.setattr(runtime, "connect_policy", lambda settings: fixture)
    provider = providers.OpenPI(
        runtime.Settings("", "", checkpoint_revision="sha256:" + "4" * 64)
    )
    req = providers.Panda(
        robot="panda-libero",
        site_id="lab",
        **{
            **request,
            "agentview": base64.b64encode(content).decode(),
            "wrist": base64.b64encode(content).decode(),
        },
    )
    result = Engine(openpi=provider).compute(scene, req)
    assert fixture.closed and len(result["actions"]) == 5 and not result["passed"]
    fixture.output[0, 0] = np.inf
    with pytest.raises(RuntimeError):
        provider.infer(req)


def test_recordings_keep_provenance():
    data = [
        json.loads(x)
        for x in json.loads(
            examples.OUTPUT.read_text()
            .splitlines()[1]
            .split(" = ", 1)[1]
            .removesuffix(";")
        )
    ]
    assert len(data) == len(examples.RUNS)
    for row in data:
        record = row["receipt"]
        for obj, key in (
            (record["result"], "result_sha256"),
            (row["scene"], "scene_sha256"),
        ):
            assert providers.fingerprint(obj) == record[key]
        req = examples.Tabletop(**row["request"])
        assert providers.fingerprint(req.model_dump()) == record["request_sha256"]
        actual = Engine().compute(row["scene"], req)
        expected = record["result"]
        assert actual["actions_sha256"] == expected["actions_sha256"]
        assert actual["reason"] == expected["reason"]
        assert actual["grasp"]["source_sha256"] == expected["grasp"]["source_sha256"]


def test_replan_requires_same_grip_and_site(clients):
    brain, robot, _, _ = clients
    base = run(robot)
    previous = base["plan_id"]
    result = robot.plan(
        "pick_and_place", start=[0.17, 0.1, 0.22], revision=1, reuse_grasp_from=previous
    )
    assert result["result"]["actions_sha256"] != base["result"]["actions_sha256"]
    assert result["result"]["grasp"] == base["result"]["grasp"]
    assert result["result"]["grasp_reused_from"] == previous
    assert robot.simulate(result)["same_verdict"]
    failed = run(robot, controller="snn")
    assert not run(robot, controller="snn", reuse_grasp_from=failed["plan_id"])[
        "result"
    ]["passed"]
    for bad in ({"mass_kg": 0.14}, {"friction": 0.5}, {"controller": "fixed"}):
        with pytest.raises(BrainError, match="invalid_scene"):
            run(robot, reuse_grasp_from=previous, **bad)
    with pytest.raises(BrainError, match="invalid_scene"):
        run(robot, reuse_grasp_from=result["plan_id"])
    other = brain.connect(robot="tabletop", environment="other-site")
    other.save_scene(examples.SCENE, expected_revision=0)
    with pytest.raises(BrainError, match="invalid_scene"):
        run(other, reuse_grasp_from=previous)
    assert brain.usage()["plans"] == 4


def test_piper_position_check_including_start(clients):
    brain, _, _, _ = clients
    arm = brain.connect(robot="piper", environment="workshop")
    record = run(arm, base_m=[0, 0, 0])
    assert record["result"]["reach"]["checked"] == 57
    assert record["result"]["reach"]["passed"]
    assert not record["result"]["reach"]["link_collisions_checked"]
    assert arm.simulate(record)["same_verdict"]
    bad = run(arm, base_m=[1, 1, 1])
    assert not bad["result"]["passed"]
    assert bad["result"]["reason"] == "position_ik_unresolved"
    assert not arm.simulate(bad)["passed"]
