"""Trained local selector for the simulated Cartesian planner's three strategies.

The classifier never produces motion or approves a path. Its output goes into
planner.plan(scene, start, policy=...), including that planner's replay checks.
"""

from __future__ import annotations

import hashlib
import json
import math
from functools import lru_cache
from pathlib import Path

import numpy as np

from .planner import validate_start

POLICIES = ("direct", "lift", "detour")
SCHEMA = "brainsnn.tabletop-selector.v1"
WEIGHTS = Path(__file__).with_name("learned.weights.json")
VERSION = "f8a5b31efd355ed2b015812fd60eacbe60b0cab51bc6e997928b7c164876d2cf"
_INPUTS = 26
HIDDEN = 16


def _leg(a: list, b: list, scene: dict) -> list[float]:
    """Approximate obstruction from box projections alone."""
    x, y = (0, 1) if abs(b[0] - a[0]) >= abs(b[1] - a[1]) else (1, 0)
    radius, bounds = scene["radius"], scene["bounds"]
    dx, dy = b[x] - a[x], b[y] - a[y]
    length = math.hypot(dx, dy)
    height = max(a[2], min(bounds[2] - radius, b[2] + 0.04))
    # Project box footprints onto the cross-track axis of this leg. The network
    # sees aggregate obstruction and side margins, never search or replay data.
    peak = -0.1
    rise = left = right = blocked = 0.0
    gap = bounds[y]
    for box in scene["obstacles"]:
        if (
            box[x] - radius > max(a[x], b[x])
            or box[x + 3] + radius < min(a[x], b[x])
            or box[2] > height + radius
        ):
            continue
        t1 = (box[x] - radius - a[x]) / dx if dx else 0.0
        t2 = (box[x + 3] + radius - a[x]) / dx if dx else 0.0
        mid1 = a[y] + dy * max(0.0, min(1.0, t1))
        mid2 = a[y] + dy * max(0.0, min(1.0, t2))
        low = max(mid1, mid2) - box[y] + radius
        high = box[y + 3] - min(mid1, mid2) + radius
        overlap = min(low, high, box[5] + radius - height)
        peak = max(peak, overlap)
        if overlap >= 0.0:
            blocked += 1.0
            rise = max(rise, box[5] + radius - height)
            left, right = max(left, low), max(right, high)
            gap = min(gap, max(box[y], bounds[y] - box[y + 3]) - 2 * radius)
    around = math.hypot(0.5 * length, min(left, right)) - 0.5 * length
    return [
        length,
        abs(dy),
        height,
        peak,
        rise,
        min(left, right),
        around - rise,
        float(gap < 0),
        gap if blocked else 0.0,
        float(blocked > 0),
        math.log1p(blocked),
        float(height + rise > bounds[2] - radius),
    ]


def features(scene: dict, start: list) -> np.ndarray:
    """Describe the observed geometry without teacher labels or random IDs."""
    validate_start(scene, start)
    return np.array(
        [
            scene["radius"],
            math.log1p(len(scene["obstacles"])),
            *_leg(start, scene["pick"], scene),
            *_leg(scene["pick"], scene["place"], scene),
        ],
        dtype=np.float64,
    )


def _decode(data: bytes, expected_sha256: str) -> tuple[np.ndarray, ...]:
    if hashlib.sha256(data).hexdigest() != expected_sha256:
        raise ValueError("Unexpected tabletop selector weights")
    obj = json.loads(data)
    if obj["schema"] != SCHEMA or obj["policies"] != list(POLICIES):
        raise ValueError("Unexpected tabletop selector contract")
    shapes = [(_INPUTS,), (_INPUTS,), (_INPUTS, HIDDEN), (HIDDEN,), (HIDDEN, 3), (3,)]
    arrays = []
    for param, shape in zip(("mean", "scale", "w1", "b1", "w2", "b2"), shapes):
        arr = np.asarray(obj[param], dtype=np.float64)
        if arr.shape != shape or not np.isfinite(arr).all():
            raise ValueError(f"Invalid tabletop selector {param}")
        arr.setflags(write=False)
        arrays.append(arr)
    if (arrays[1] <= 0).any():
        raise ValueError("Selector scales must be positive")
    return tuple(arrays)


@lru_cache(maxsize=1)
def _model() -> tuple[np.ndarray, ...]:
    return _decode(WEIGHTS.read_bytes(), VERSION)


def select(scene: dict, start: list) -> str:
    """Choose one strategy for simulation. No implicit retries or promotion."""
    x = features(scene, start)
    mean, scale, w1, b1, w2, b2 = _model()
    hidden = np.tanh((x - mean) / scale @ w1 + b1)
    return POLICIES[int(np.argmax(hidden @ w2 + b2))]
