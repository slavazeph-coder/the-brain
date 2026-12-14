"""Measure localhost SDK-to-receipt cost on a disposable SQLite site, including physics."""

from __future__ import annotations

import argparse
import hashlib
import json
import platform
import socket
from collections import Counter
from math import ceil
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event, Thread
from time import perf_counter

import mujoco
import numpy
import uvicorn
from brainsnn import Brain

from .examples import REQUEST, SCENE
from .ledger import Ledger
from .service import create_app


def timing(times):
    values = sorted(times)
    return {
        f"p{n}_ms": round(values[ceil(len(values) * n / 100) - 1], 3)
        for n in (50, 95, 99)
    }


def sample(brain, count):
    robot = brain.connect(robot="tabletop", environment="benchmark")
    site = robot.save_scene(SCENE, expected_revision=0)
    samples = []
    reused = []
    for i in range(count + 1):
        start = perf_counter()
        plan = robot.plan(
            REQUEST["task"],
            revision=site["revision"],
            start=REQUEST["start"],
            controller="adaptive",
            model="auto",
        )
        elapsed = (perf_counter() - start) * 1000
        result = plan["result"]
        samples.append(
            {
                "sdk_ms": round(elapsed, 3),
                "engine_ms": result["latency_ms"],
                "reason": result["reason"],
                "actions_sha256": result["actions_sha256"],
            }
        )
        if i:
            # Same path, new request. Only the fixture result can be reused.
            start = perf_counter()
            second = robot.plan(
                REQUEST["task"],
                revision=site["revision"],
                start=REQUEST["start"],
                controller="adaptive",
                model="auto",
                reuse_grasp_from=plan["plan_id"],
            )
            elapsed = (perf_counter() - start) * 1000
            candidate = second["result"]
            if (
                candidate["grasp_reused_from"] != plan["plan_id"]
                or candidate["grasp"] != result["grasp"]
                or candidate["actions_sha256"] != result["actions_sha256"]
                or candidate["passed"] != result["passed"]
            ):
                raise RuntimeError("Paired simulation mismatch")
            reused.append(round(elapsed, 3))
    if brain.usage()["plans"] != count * 2 + 1:
        raise RuntimeError("Incomplete record")
    warm = samples[1:]
    return {
        "schema": "brainsnn-loopback/v1",
        "measurement": "single-client loopback HTTP + SQLite + proposal + separate MuJoCo grip check",
        "simulation_only": True,
        "gpu": False,
        "machine": platform.machine(),
        "python": platform.python_version(),
        "numpy": numpy.__version__,
        "mujoco": mujoco.__version__,
        "model": "auto",
        "controller": "adaptive",
        "scene_sha256": site["scene_sha256"],
        "warm_count": count,
        "replan_reusing_grip_sdk": timing(reused),
        "replan_reusing_grip_sdk_ms": reused,
        "first_call": samples[0],
        "warm_sdk": timing([row["sdk_ms"] for row in warm]),
        "warm_engine": timing([row["engine_ms"] for row in warm]),
        "warm_outcomes": dict(Counter(row["reason"] for row in warm)),
        "source_sha256": {
            f.name: hashlib.sha256(f.read_bytes()).hexdigest()
            for f in sorted(Path(__file__).parent.glob("*.py"))
            if f.name
            in {
                "service.py",
                "engine.py",
                "grasp.py",
                "planner.py",
                "ledger.py",
                "benchmark.py",
                "contracts.py",
            }
        },
        "warm": warm,
    }


def measure(count):
    with TemporaryDirectory() as directory, socket.socket() as sock:
        db = Ledger(Path(directory) / "benchmark.sqlite")
        key = db.provision("benchmark", 0)
        sock.bind(("127.0.0.1", 0))
        url = f"http://127.0.0.1:{sock.getsockname()[1]}"
        config = uvicorn.Config(
            create_app(db), access_log=False, proxy_headers=False, log_level="error"
        )
        server = uvicorn.Server(config)
        thread = Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
        thread.start()
        try:
            for _ in range(500):
                if server.started:
                    break
                if not thread.is_alive():
                    break
                Event().wait(0.01)
            if not server.started:
                raise RuntimeError("Local server could not start")
            return sample(Brain(api_key=key, base_url=url), count)
        finally:
            server.should_exit = True
            thread.join(timeout=10)
            db.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--count", type=int, default=50)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if not 10 <= args.count <= 500:
        parser.error("Use 10 to 500 requests")
    if args.output.exists():
        parser.error("Choose a new report path")
    report = measure(args.count)
    args.output.parent.mkdir(exist_ok=True, parents=True)
    with args.output.open("x") as f:
        json.dump(report, f, indent=2, allow_nan=False)
        f.write("\n")
    print(report["warm_sdk"], report["warm_outcomes"])


if __name__ == "__main__":
    main()
