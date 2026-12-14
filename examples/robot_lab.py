"""Exercise the real HTTP and SQLite paths. Creates a fresh private sample site."""

import os
import secrets

from brainsnn import Brain

brain = Brain(
    api_key=os.environ["BRAINSNN_API_KEY"],
    base_url=os.getenv("BRAINSNN_URL", "http://127.0.0.1:8765"),
)
robot = brain.connect(robot="tabletop", environment="workshop-" + secrets.token_hex(4))
site = robot.save_scene(
    {
        "bounds": [0.60, 0.40, 0.40],
        "pick": [0.15, 0.2, 0.04],
        "place": [0.45, 0.2, 0.04],
        "obstacles": [[0.25, 0.11, 0, 0.3, 0.29, 0.18]],
        "radius": 0.02,
    },
    expected_revision=0,
)
for model in ["direct", "learned", "auto"]:
    receipt = robot.plan(
        "Move the print to the tray",
        revision=site["revision"],
        start=[0.12, 0.1, 0.22],
        model=model,
        controller="adaptive",
    )
    result = robot.simulate(receipt)
    print(
        model,
        receipt["plan_id"],
        receipt["result"]["policy"],
        result["reason"],
        len(result["actions"]),
        "simulated steps",
    )
    robot.record(
        receipt,
        source="simulation",
        status="success" if result["passed"] else "failed",
        notes=result["reason"],
    )
print(
    robot.site_id,
    len(robot.history()["plans"]),
    "proposals",
    brain.usage()["spent_microusd"],
    "estimated micro-USD across tenant",
)
