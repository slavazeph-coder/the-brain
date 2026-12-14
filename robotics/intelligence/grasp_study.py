"""Matched, reproducible MuJoCo trial sets. No controller can inspect the case generator."""
from __future__ import annotations

import argparse
import csv
from hashlib import sha256
import json
from pathlib import Path
from statistics import mean

from robotics.embodied.contracts import ABLATIONS, content_hash, normalize_config
from .grasp import POLICIES, _evaluate

PROTOCOL = "brainsnn-grasp-transfer/v1"


def trials():
    """First replay previous cases, then 24 separate deterministic stress cases."""
    # These settings are public, so they cannot be treated as fresh holdouts.
    known = (
        {"seed": 7},
        {"seed": 31, "massKg": .12, "frictionBefore": .7, "frictionAfter": .25,
         "visionEnabled": False, "split": "held-out"},
        {"seed": 47, "massKg": .06, "frictionBefore": .55, "frictionAfter": .18,
         "split": "held-out"},
    )
    for case in known:
        for ablation in ABLATIONS:
            yield "replay", normalize_config(case), ablation

    # Hash-derived values avoid dependencies on RNG versions. Cross three mass
    # bands by four final-friction bands and both vision conditions, no retries.
    for i in range(24):
        bits = sha256(f"{PROTOCOL}/{i}".encode()).digest()
        case = {
            "seed": int.from_bytes(bits[:4], "big") & 0x7fffffff,
            "massKg": round(.03 + .09 * (i // 8 + bits[4] / 256), 4),
            "frictionBefore": round(.45 + .85 * bits[5] / 256, 4),
            "frictionAfter": round(.05 + .15 * ((i // 2) % 4 + bits[6] / 256), 4),
            "disturbanceAtS": round(1 + 2.5 * bits[7] / 256, 3),
            "visionEnabled": bool(i % 2),
            "split": "held-out",
        }
        yield "stress", normalize_config(case), "none"


def summarize(rows):
    summary = {}
    for group in sorted({r["group"] for r in rows}):
        cases = [row["results"] for row in rows if row["group"] == group]
        counts = {}
        for policy in POLICIES:
            reports = [case[policy] for case in cases]
            counts[policy] = {
                "requested": len(cases),
                "errors": sum("error" in r for r in reports),
                "held": sum(r.get("held", False) for r in reports),
                "passed": sum(r.get("passed", False) for r in reports),
                "over_limit": sum(r.get("force_limit_violations", 0) > 0 for r in reports),
            }
        # A drop can look efficient if we average impulse over failures.
        common = [c for c in cases if all(c[p].get("passed") for p in ("fixed", "adaptive"))]
        paired = {"both_passed": len(common)}
        if common:
            for policy in ("fixed", "adaptive"):
                paired[policy] = {name: mean(c[policy][name] for c in common)
                                  for name in ("normal_impulse_ns", "slip_mm", "peak_force_n")}
        summary[group] = {"counts": counts, "paired_means": paired}
    return summary


def run_study():
    cases = list(trials())
    rows = []
    for group, task, ablation in cases:
        results = {}
        for policy in POLICIES:
            try:
                results[policy] = _evaluate(policy, task, ablation)
            except Exception as error:
                results[policy] = {"error": type(error).__name__, "message": str(error)[:300]}
        rows.append({"group": group, "task": task, "ablation": ablation, "results": results})
    return {"schema": PROTOCOL, "origin": "simulated", "physical_robot": False,
            "cases_sha256": content_hash(cases), "summary": summarize(rows), "rows": rows}


def write_trials(report, stream):
    """One compact row per request, including native setup or execution errors."""
    setup = ("seed", "massKg", "frictionBefore", "frictionAfter", "disturbanceAtS", "visionEnabled")
    measured = ("version", "held", "passed", "force_limit_violations", "slip_mm",
                "peak_force_n", "normal_impulse_ns", "trace_sha256", "error")
    out = csv.writer(stream, lineterminator="\n")
    out.writerow(["group", *setup, "ablation", "controller", *measured])
    for row in report["rows"]:
        for controller in POLICIES:
            result = row["results"][controller]
            out.writerow([row["group"], *(row["task"][k] for k in setup), row["ablation"],
                          controller, *(result.get(k) for k in measured)])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--csv", type=Path, help="Optional per-episode summary")
    args = parser.parse_args()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("x", encoding="utf-8") as stream:
        report = run_study()
        json.dump(report, stream, allow_nan=False, sort_keys=True, indent=2)
        stream.write("\n")
    if args.csv:
        args.csv.parent.mkdir(parents=True, exist_ok=True)
        with args.csv.open("x", encoding="utf-8", newline="") as stream:
            write_trials(report, stream)
    print(json.dumps(report["summary"], indent=2))
    return int(any("error" in record for row in report["rows"] for record in row["results"].values()))


if __name__ == "__main__":
    raise SystemExit(main())
