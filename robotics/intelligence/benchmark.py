"""Measure localhost SDK-to-receipt cost on a disposable SQLite site, including physics."""

from __future__ import annotations

import argparse
import hashlib
import json
import platform
from collections import Counter
from math import ceil
from pathlib import Path
from time import perf_counter

import mujoco
import numpy

from .examples import REQUEST, SCENE
from .trial import local_trial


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
                "trial.py",
                "contracts.py",
            }
        },
        "warm": warm,
    }


def measure(count):
    with local_trial() as brain:
        return sample(brain, count)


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
