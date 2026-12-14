"""Neural strategy selection, integrity and paired simulation regression."""

import hashlib
import json
from pathlib import Path

import numpy as np
import pytest

from robotics.intelligence import learned, planner
from robotics.intelligence import learned_study as study

REPORT = Path(__file__).parents[2] / "docs/qualification/intelligence/selector.json"
START = [0.12, 0.10, 0.22]
SCENE = {
    "bounds": [0.6, 0.4, 0.4],
    "pick": [0.15, 0.2, 0.04],
    "place": [0.45, 0.2, 0.04],
    "radius": 0.02,
}


@pytest.mark.parametrize(
    ("boxes", "policy"),
    [
        ([], "direct"),
        ([[0.25, 0.15, 0, 0.30, 0.25, 0.30]], "detour"),
        ([[0.25, 0, 0, 0.30, 0.4, 0.20]], "lift"),
    ],
)
def test_selects_from_observation_only(boxes, policy, monkeypatch):
    scene = {**SCENE, "obstacles": boxes}
    with monkeypatch.context() as m:
        m.setattr(planner, "plan", lambda *_args, **_kwargs: pytest.fail("teacher leakage"))
        m.setattr(planner, "replay", lambda *_args, **_kwargs: pytest.fail("selector invoked replay"))
        assert learned.select(scene, START) == policy
    result = planner.plan(scene, START, policy=policy)
    assert result["passed"] and result["simulation_only"]
    assert planner.replay(scene, START, result["actions"])["passed"]


def test_full_barrier_cannot_be_approved_by_network():
    scene = {**SCENE, "obstacles": [[0.25, 0, 0, 0.30, 0.4, 0.4]]}
    selection = learned.select(scene, START)
    result = planner.plan(scene, START, policy=selection)
    assert not result["passed"]
    assert result["actions"] == [] and result["reason"] == "collision"


def test_feature_order_invariant_and_inputs_validated():
    boxes = [[0.25, 0.15, 0, 0.3, 0.25, 0.3], [0.32, 0, 0.2, 0.33, 0.3, 0.4]]
    scene = {**SCENE, "obstacles": boxes}
    flipped = {**scene, "obstacles": boxes[::-1]}
    np.testing.assert_array_equal(learned.features(scene, START), learned.features(flipped, START))
    with pytest.raises(ValueError):
        learned.select(scene, [True, 0.1, 0.1])
    with pytest.raises(ValueError):
        learned.select({**scene, "radius": float("nan")}, START)
    with pytest.raises(ValueError):
        learned.select({**scene, "winner": "detour"}, START)


def test_integrity_and_shape_checked_before_inference():
    data = learned.WEIGHTS.read_bytes()
    assert hashlib.sha256(data).hexdigest() == learned.VERSION
    with pytest.raises(ValueError, match="weights"):
        learned._decode(data + b" ", learned.VERSION)
    for key, value in [
        ("policies", ["lift", "detour", "direct"]),
        ("scale", [0] * 26),
        ("w1", [[1.0]]),
        ("b2", [0, 0, float("inf")]),
    ]:
        changed = json.dumps({**json.loads(data), key: value}).encode()
        with pytest.raises(ValueError):
            learned._decode(changed, hashlib.sha256(changed).hexdigest())


def test_disjoint_inputs_and_training_reproduces_parameters():
    seen = set()
    for split, (first, count) in {"train": study.TRAIN, **study.HOLDOUT}.items():
        for seed in range(first, first + count):
            x = study._dump(study.scene_from_seed(seed, clutter=split == "clutter"))
            assert x not in seen
            seen.add(x)
    trained = study.train()
    weights = json.loads(learned.WEIGHTS.read_bytes())
    assert trained["training"] == weights["training"]
    assert (
        sum(trained["training"]["labels"].values()) + trained["training"]["auto_refused"]
        == study.TRAIN[1]
    )
    for key in ("mean", "scale", "w1", "b1", "w2", "b2"):
        # Minor variation in BLAS implementations must not mask a changed fit.
        np.testing.assert_allclose(trained[key], weights[key], rtol=0, atol=1.1e-8)


def test_paired_report_reproduces_without_hiding_failures(tmp_path):
    study.evaluate(tmp_path)
    expected = json.loads(REPORT.read_text())
    current = json.loads((tmp_path / "summary.json").read_text())
    assert current["simulation_only"]
    assert expected["model_sha256"] == current["model_sha256"] == learned.VERSION
    for name, split in current["splits"].items():
        fixed = expected["splits"][name]
        cases = (tmp_path / f"{name}.json").read_bytes()
        assert split["cases_sha256"] == hashlib.sha256(cases).hexdigest()
        assert split["cases"] == len(json.loads(cases)) == fixed["cases"]
        assert split["auto_passed_learned_failed"] == fixed["auto_passed_learned_failed"]
        assert split["matches_auto"] == fixed["matches_auto"]
        for policy, metrics in split["strategies"].items():
            assert metrics["passed"] + sum(metrics["failures"].values()) == split["cases"]
            assert metrics["plan_time"]["p95_us"] >= metrics["plan_time"]["p50_us"] > 0.0
            for key in (
                "passed",
                "paired_with_learned",
                "mean_paired_m",
                "learned_on_same_m",
                "failures",
            ):
                assert metrics[key] == fixed["strategies"][policy][key]
