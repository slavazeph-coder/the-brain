"""Reproducible CPU imitation learning and paired tabletop simulation study.

python -m robotics.intelligence.learned_study train --out output/selector
python -m robotics.intelligence.learned_study evaluate --out output/assessment
"""

from __future__ import annotations

import argparse
import collections
import hashlib
import json
import math
import platform
import random
import statistics
import time
from pathlib import Path

import numpy as np

from . import learned, planner

TRAIN = (23085, 1536)
HOLDOUT = {"in_family": (50353, 256), "clutter": (92341, 96)}
INIT_SEED = 23921
EPOCHS = 320


def scene_from_seed(seed: int, *, clutter: bool = False) -> tuple[dict, list]:
    """Procedural metric tabletops. The clutter split is never used for fitting."""
    rng = random.Random(seed)
    u = rng.uniform
    width, depth, ceiling = u(0.52, 0.78), u(0.34, 0.52), u(0.27, 0.48)
    radius = u(0.012, 0.024)
    if clutter:
        width, depth, ceiling = u(0.80, 1.10), u(0.40, 0.65), u(0.24, 0.40)
        radius = u(0.025, 0.035)
    pick = [width * u(0.11, 0.22), depth * u(0.22, 0.78), radius + u(0.01, 0.045)]
    place = [width * u(0.78, 0.89), depth * u(0.22, 0.78), radius + u(0.01, 0.045)]
    start = [width * u(0.09, 0.25), depth * u(0.16, 0.84), ceiling * u(0.45, 0.80)]

    boxes = []
    for _ in range(rng.randint(3, 6) if clutter else rng.choice([0, 1, 1, 1, 2, 2])):
        x = u(0.38, 0.62) * width
        half = u(0.02, 0.06) * width
        y = u(0.18, 0.82) * depth
        size = u(0.03, 0.48) * depth
        z = u(0.025, ceiling)
        boxes.append([x - half, max(0.0, y - size), 0.0, x + half, min(depth, y + size), z])
    if clutter and rng.random() < 0.15:
        boxes.append([width * 0.42, 0.0, 0.0, width * 0.46, depth, ceiling])
    if rng.random() < 0.5:
        pick, place = place, pick
        start[0] = width - start[0]
    if rng.random() < 0.24:
        start[0] = width - start[0]
    if rng.random() < 0.5:
        width, depth = depth, width
        for p in [pick, place, start, *boxes]:
            p[0], p[1] = p[1], p[0]
            if len(p) == 6:
                p[3], p[4] = p[4], p[3]
    return {
        "bounds": [width, depth, ceiling],
        "pick": pick,
        "place": place,
        "obstacles": boxes,
        "radius": radius,
    }, start


def _dump(obj) -> bytes:
    return (json.dumps(obj, sort_keys=True, separators=(",", ":"), allow_nan=False) + "\n").encode()


def _fit(x: np.ndarray, labels: np.ndarray) -> dict:
    """Full batch cross entropy with Adam. All statistics come from training rows."""
    gen = np.random.default_rng(INIT_SEED)
    mean, scale = x.mean(axis=0), np.maximum(x.std(axis=0), 0.025)
    x = (x - mean) / scale
    n, d = x.shape
    h = learned.HIDDEN
    w1 = gen.normal(0.0, math.sqrt(2 / (d + h)), (d, h))
    w2 = gen.normal(0.0, math.sqrt(2 / (h + 3)), (h, 3))
    b1, b2 = np.zeros(h), np.zeros(3)
    params = {"w1": w1, "b1": b1, "w2": w2, "b2": b2}
    m = [np.zeros_like(p) for p in params.values()]
    v = [np.zeros_like(p) for p in params.values()]
    y = np.eye(3)[labels]
    for step in range(1, EPOCHS + 1):
        hidden = np.tanh(x @ w1 + b1)
        logits = hidden @ w2 + b2
        probs = np.exp(logits - logits.max(axis=1, keepdims=True))
        delta = (probs / probs.sum(axis=1, keepdims=True) - y) / n
        dh = delta @ w2.T * (1 - hidden**2)
        gradients = (x.T @ dh, dh.sum(axis=0), hidden.T @ delta, delta.sum(axis=0))
        for i, (p, grad) in enumerate(zip(params.values(), gradients)):
            m[i] = 0.9 * m[i] + 0.1 * grad
            v[i] = 0.999 * v[i] + 0.001 * grad**2
            p -= 0.025 * m[i] / (1 - 0.9**step) / (np.sqrt(v[i] / (1 - 0.999**step)) + 1e-8)
    arrays = dict(mean=mean, scale=scale, **params)
    return {key: arr.round(8).tolist() for key, arr in arrays.items()}


def train() -> dict:
    first, count = TRAIN
    inputs, labels = [], []
    fingerprint = hashlib.sha256()
    for seed in range(first, first + count):
        scene, start = scene_from_seed(seed)
        result = planner.plan(scene, start, policy="auto")
        winner = result["policy"] if result["passed"] else None
        fingerprint.update(_dump([scene, start, winner]))
        if winner is not None:
            inputs.append(learned.features(scene, start))
            labels.append(learned.POLICIES.index(winner))
    return dict(
        schema=learned.SCHEMA,
        policies=learned.POLICIES,
        training={
            "first_seed": first,
            "generated": count,
            "epochs": EPOCHS,
            "initial_seed": INIT_SEED,
            "labels": dict(collections.Counter(learned.POLICIES[i] for i in labels)),
            "auto_refused": count - len(inputs),
            "labelled_scenes_sha256": fingerprint.hexdigest(),
        },
        **_fit(np.vstack(inputs), np.array(labels)),
    )


def _timing(samples_ns: list[int]) -> dict:
    p95 = sorted(samples_ns)[math.ceil(0.95 * len(samples_ns)) - 1]
    return {"p50_us": round(statistics.median(samples_ns) / 1000, 2), "p95_us": round(p95 / 1000, 2)}


def _measure(first: int, count: int, *, clutter: bool) -> tuple[dict, list]:
    methods = ["auto", "learned", *learned.POLICIES]
    timings = collections.defaultdict(list)
    cases = []
    for seed in range(first, first + count):
        scene, start = scene_from_seed(seed, clutter=clutter)
        results = {}
        # Rotate call order to distribute cache warm-up across approaches.
        offset = seed % len(methods)
        for method in methods[offset:] + methods[:offset]:
            begin = time.perf_counter_ns()
            policy = method
            if method == "learned":
                policy = learned.select(scene, start)
                timings["selector"].append(time.perf_counter_ns() - begin)
            result = planner.plan(scene, start, policy=policy)
            timings[method].append(time.perf_counter_ns() - begin)
            results[method] = {
                k: result[k] for k in ("policy", "passed", "reason", "distance_m", "duration_s")
            }
        # A successful model plan must be reproducible as a standalone strategy.
        if results["learned"] != results[results["learned"]["policy"]]:
            raise ValueError("Selected strategy failed independent reproduction")
        cases.append({"seed": seed, "scene": scene, "start": start, "strategies": results})
    strategies = [r["strategies"] for r in cases]
    summary = {}
    for method in methods:
        passed = [r for r in strategies if r[method]["passed"]]
        paired = [r for r in passed if r["learned"]["passed"]]
        summary[method] = {
            "passed": len(passed),
            "plan_time": _timing(timings[method]),
            "failures": dict(
                collections.Counter(r[method]["reason"] for r in strategies if not r[method]["passed"])
            ),
            "paired_with_learned": len(paired),
            "mean_paired_m": round(statistics.mean(r[method]["distance_m"] for r in paired), 6)
            if paired
            else None,
            "learned_on_same_m": round(statistics.mean(r["learned"]["distance_m"] for r in paired), 6)
            if paired
            else None,
        }
    return {
        "first_seed": first,
        "cases": count,
        "strategies": summary,
        "selector_time": _timing(timings["selector"]),
        "matches_auto": sum(
            r["auto"]["passed"] and r["auto"]["policy"] == r["learned"]["policy"] for r in strategies
        ),
        "auto_passed_learned_failed": [
            c["seed"]
            for c in cases
            if c["strategies"]["auto"]["passed"] and not c["strategies"]["learned"]["passed"]
        ],
        "cases_sha256": hashlib.sha256(_dump(cases)).hexdigest(),
    }, cases


def evaluate(out: Path) -> None:
    # Load weights before timing the warm selector. Keep selection and verification
    # in the reported end-to-end planning time for every learned run.
    learned.select(*scene_from_seed(TRAIN[0]))
    sources = [Path(learned.__file__), Path(planner.__file__), Path(__file__)]
    report = {
        "schema": "brainsnn.tabletop-selector-study.v1",
        "simulation_only": True,
        "model_sha256": learned.VERSION,
        "training": json.loads(learned.WEIGHTS.read_bytes())["training"],
        "source_sha256": {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in sources},
        "python": platform.python_version(),
        "numpy": np.__version__,
        "machine": platform.machine(),
        "splits": {},
    }
    for name, (first, count) in HOLDOUT.items():
        record, cases = _measure(first, count, clutter=name == "clutter")
        (out / f"{name}.json").write_bytes(_dump(cases))
        report["splits"][name] = record
    (out / "summary.json").write_text(
        json.dumps(report, indent=2, allow_nan=False) + "\n", encoding="utf-8"
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["train", "evaluate"])
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=False)
    if args.mode == "train":
        data = _dump(train())
        (args.out / learned.WEIGHTS.name).write_bytes(data)
        print(hashlib.sha256(data).hexdigest())
    else:
        evaluate(args.out)


if __name__ == "__main__":
    main()
