"""Record fresh examples with the same typed input, storage, and native engines as the API."""

import json
from pathlib import Path

from .contracts import Tabletop
from .engine import Engine, validate_scene
from .ledger import Ledger

SCENE = {
    "bounds": [0.60, 0.40, 0.40],
    "pick": [0.15, 0.2, 0.04],
    "place": [0.45, 0.2, 0.04],
    "obstacles": [[0.25, 0.11, 0, 0.3, 0.29, 0.18]],
    "radius": 0.02,
}
REQUEST = {
    "site_id": "workshop",
    "revision": 1,
    "task": "Move the print to the tray",
    "robot": "tabletop",
    "start": [0.12, 0.1, 0.22],
    "mass_kg": 0.12,
    "friction": 0.25,
}
RUNS = [
    ("Shortest clear route", "auto", "adaptive"),
    ("Straight through barrier", "direct", "adaptive"),
    ("Learned route", "learned", "adaptive"),
    ("Grip lost", "auto", "snn"),
    ("Fixed grip", "detour", "fixed"),
]
OUTPUT = (
    Path(__file__).resolve().parents[2]
    / "brainsnn-r3f-app/public/platform/robot-lab/runs.js"
)


def record():
    ledger = Ledger(":memory:")
    engine = Engine()
    records = []
    try:
        key = ledger.provision("sample", 0)
        scene = ledger.put_site(key, "workshop", 0, validate_scene(SCENE), "create")[
            "scene"
        ]
        for i, (label, model, controller) in enumerate(RUNS):
            request = dict(REQUEST, model=model, controller=controller)
            req = Tabletop(**request)
            receipt = ledger.plan(
                key,
                "workshop",
                1,
                req.model_dump(),
                str(i),
                0,
                lambda scene, req=req: engine.compute(scene, req),
            )
            records.append(
                {"label": label, "scene": scene, "request": request, "receipt": receipt}
            )
    finally:
        ledger.close()
    return records


if __name__ == "__main__":
    records = record()
    rows = [
        json.dumps(record, allow_nan=False, separators=(",", ":")) for record in records
    ]
    OUTPUT.write_text(
        "// Captured by python -m robotics.intelligence.examples\n"
        "window.BRAINSNN_RUNS_RAW = " + json.dumps(rows) + ";\n"
        "window.BRAINSNN_RUNS = window.BRAINSNN_RUNS_RAW.map(raw => JSON.parse(raw));\n",
        encoding="utf8",
    )
    for row in records:
        print(row["label"], row["receipt"]["result"]["reason"])
