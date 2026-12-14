"""Loopback only. Exercise the pinned client with a synthetic policy peer."""

import json
import os
from contextlib import contextmanager
from importlib.util import find_spec
from threading import Thread

import numpy as np
import pytest

from robotics.arena.workers.arena import checkpoint_manifest, core
from robotics.intelligence import openpi_check, providers


@pytest.fixture
def setup(tmp_path, monkeypatch):
    folder = tmp_path / "fixture"
    folder.mkdir()
    (folder / "test-only.bin").write_bytes(b"no weights in this fixture")
    manifest = tmp_path / "manifest.json"
    content = checkpoint_manifest.contents(folder)
    manifest.write_bytes(checkpoint_manifest.canonical(content))
    revision = checkpoint_manifest.revision(content)
    monkeypatch.setenv("ARENA_CHECKPOINT_REVISION", revision)
    monkeypatch.setenv("ARENA_OPENPI_REVISION", core.OPENPI_REVISION)
    monkeypatch.setenv("ARENA_POLICY_API_KEY", "private-test-key")
    monkeypatch.delenv("ARENA_POLICY_URL", raising=False)
    monkeypatch.setenv("no_proxy", "127.0.0.1")
    output = tmp_path / "report.json"
    args = [
        "--checkpoint",
        str(folder),
        "--manifest",
        str(manifest),
        "--output",
        str(output),
        "--send-synthetic",
    ]
    return args, output, revision


def test_explicit_opt_in_and_configuration_required(setup, monkeypatch, capsys):
    args, output, _ = setup
    with pytest.raises(SystemExit) as err:
        openpi_check.main(args[:-1])
    assert err.value.code == 2
    monkeypatch.setenv("ARENA_POLICY_URL", "ws://operator.invalid")
    with pytest.raises(SystemExit) as err:
        openpi_check.main(args)
    assert err.value.code == 1
    assert not output.exists()
    assert "operator.invalid" not in capsys.readouterr().err
    output.write_text("original")
    with pytest.raises(SystemExit):
        openpi_check.main(args)
    assert output.read_text() == "original"


@pytest.fixture
def wire():
    if os.getenv("BRAINSNN_REQUIRE_OPENPI_WIRE") != "1" and not find_spec(
        "openpi_client"
    ):
        pytest.skip("Install the optional pinned OpenPI client to run the wire checks")
    from openpi_client import msgpack_numpy
    from websockets.exceptions import ConnectionClosed
    from websockets.sync.server import serve

    @contextmanager
    def peer(revision, reply):
        seen = []

        def handle(ws):
            seen.append(ws.request.headers.get("Authorization"))
            ws.send(
                msgpack_numpy.packb(
                    {
                        "brainsnn": {
                            "profileId": core.PROFILE_ID,
                            "checkpoint": core.CHECKPOINT,
                            "checkpointRevision": revision,
                            "config": "pi05_libero",
                            "openpiRevision": core.OPENPI_REVISION,
                            "actionSize": 7,
                        }
                    }
                )
            )
            try:
                payload = ws.recv(timeout=4)
            except ConnectionClosed:
                return
            seen.append(msgpack_numpy.unpackb(payload))
            ws.send(reply if isinstance(reply, str) else msgpack_numpy.packb(reply))

        with serve(handle, "127.0.0.1", 0, compression=None) as server:
            thread = Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                yield f"ws://127.0.0.1:{server.socket.getsockname()[1]}", seen
            finally:
                server.shutdown()
                thread.join(timeout=5)
                assert not thread.is_alive()

    return peer


def test_real_pinned_websocket_client_and_privacy(setup, wire, monkeypatch, capsys):
    args, output, revision = setup
    actions = np.arange(70, dtype=np.float32).reshape(10, 7) / 100
    with wire(revision, {"actions": actions, "server_timing": {"infer_ms": 0.1}}) as (
        url,
        seen,
    ):
        monkeypatch.setenv("ARENA_POLICY_URL", url)
        openpi_check.main(args)
    auth, sent = seen
    assert auth == "Api-Key private-test-key"
    assert set(sent) == {
        "prompt",
        "observation/image",
        "observation/wrist_image",
        "observation/state",
    }
    assert sent["observation/image"].shape == (224, 224, 3)
    assert sent["observation/image"].dtype == np.uint8
    assert sent["observation/image"][0, 0].tolist() == [25, 80, 160]
    assert sent["observation/wrist_image"][0, 0].tolist() == [180, 90, 40]
    np.testing.assert_array_equal(sent["observation/state"], np.zeros(8))
    report = json.loads(output.read_text())
    assert report["local_checkpoint_sha256"] == revision
    assert report["actions_sha256"] == providers.fingerprint(actions[:5].tolist())
    assert report["retained_rows"] == 5 and report["action_width"] == 7
    assert report["server_reported_inference_ms"] == 0.1
    assert not any(
        report[k]
        for k in [
            "gpu_verified",
            "remote_weights_independently_verified",
            "simulation_checked",
            "hardware_dispatch",
            "physical_validated",
        ]
    )
    captured = capsys.readouterr()
    exposed = captured.out + captured.err + output.read_text()
    for value in (
        "private-test-key",
        sent["prompt"],
        url,
        "test-only.bin",
        '"actions"',
    ):
        assert value not in exposed


@pytest.mark.parametrize("problem", ["manifest", "identity", "client", "proxy"])
def test_refuse_before_transmitting_images(setup, wire, monkeypatch, problem):
    args, output, revision = setup
    if problem == "identity":
        revision = "sha256:" + "a" * 64
    elif problem == "manifest":
        (output.parent / "fixture" / "test-only.bin").write_bytes(b"changed")
    elif problem == "client":
        monkeypatch.setitem(providers._WIRE_FILES, "base_policy.py", "0" * 64)
    elif problem == "proxy":
        monkeypatch.setenv("no_proxy", "example.invalid")
        monkeypatch.setenv("ws_proxy", "http://127.0.0.1:1")
    with wire(revision, {}) as (url, seen):
        monkeypatch.setenv("ARENA_POLICY_URL", url)
        with pytest.raises(SystemExit) as err:
            openpi_check.main(args)
    assert err.value.code == 1 and not output.exists()
    assert seen == (["Api-Key private-test-key"] if problem == "identity" else [])


@pytest.mark.parametrize(
    "response",
    [
        "private-model-diagnostic",
        {"actions": np.zeros((5, 7))},
        {"actions": np.zeros((4, 7)), "server_timing": {"infer_ms": 2.0}},
        {"actions": np.zeros((5, 8)), "server_timing": {"infer_ms": 2.0}},
        {"actions": np.zeros((5, 7)), "server_timing": {"infer_ms": float("nan")}},
        {"actions": np.full((5, 7), np.inf), "server_timing": {"infer_ms": 1.0}},
    ],
)
def test_invalid_response_has_no_success_receipt(
    setup, wire, monkeypatch, response, capsys
):
    args, output, revision = setup
    with wire(revision, response) as (url, seen):
        monkeypatch.setenv("ARENA_POLICY_URL", url)
        with pytest.raises(SystemExit) as err:
            openpi_check.main(args)
    assert len(seen) == 2 and err.value.code == 1
    assert not output.exists()
    captured = capsys.readouterr()
    assert not captured.out and "private-model-diagnostic" not in captured.err


def test_sdk_wire_and_no_unearned_task_success(setup, wire, monkeypatch):
    import time

    from brainsnn import Brain, BrainError

    from robotics.intelligence.engine import Engine
    from robotics.intelligence.ledger import Ledger
    from robotics.intelligence.service import create_app
    from tests.intelligence.test_service import serve

    _, _, revision = setup
    db = Ledger(":memory:")
    key = db.provision("lab", 500)
    reply = {"actions": np.ones((8, 7)), "server_timing": {"infer_ms": 1.5}}
    try:
        with wire(revision, reply) as (url, seen):
            monkeypatch.setenv("ARENA_POLICY_URL", url)
            engine = Engine(openpi=providers.OpenPI.configured())
            with serve(create_app(db, engine, price_microusd=10)) as base:
                client = Brain(api_key=key, base_url=base)
                robot = client.connect(robot="panda-libero", environment="libero")
                robot.save_scene(
                    {"kind": "libero", "episode": "fixture"}, expected_revision=0
                )
                request = {
                    "task": "place the bowl",
                    "revision": 1,
                    "model": "pi05",
                    "agentview": openpi_check._image((0, 0, 42)),
                    "wrist": openpi_check._image((8, 9, 10)),
                    "state": [0.0] * 8,
                    "captured_at_ms": time.time_ns() // 1_000_000,
                    "max_age_ms": 30000,
                    "idempotency_key": "first",
                }
                with pytest.raises(BrainError, match="invalid_request"):
                    robot.plan(**request, share_observation=False)
                assert not seen and not client.usage()["plans"]
                receipt = robot.plan(**request, share_observation=True)
                result = receipt["result"]
                assert result["checkpoint"] == revision
                assert result["server_reported_inference_ms"] == 1.5
                assert result["reason"] == "requires_libero_rollout"
                assert not result["passed"] and not result["simulation_checked"]
                assert not result["hardware_dispatch"]
                assert robot.plan(**request, share_observation=True)["replayed"]
                with pytest.raises(BrainError, match="requires_libero_rollout"):
                    robot.simulate(receipt)
                assert len(seen) == 2 and client.usage()["spent_microusd"] == 10
    finally:
        db.close()
