# Compile a room design

Use a **metric World Builder scene** to compare finishes or furniture layouts. The compiler produces a separate visual model, material quantities and a reproducible review record. The capture, original component graph, measurements and maps stay unchanged.

## Open a capture or the example

1. Start with a [walkthrough](world-slamer-v2.md) and check the capture and scale. A raw, unscaled PLY cannot identify wall faces or establish room dimensions. Supply the scale-referenced, multiview [Arena handoff](../robotics/scene_compiler/README.md) to the scene compiler.
2. Download the scene job's `room-input.json` and keep the original `scene.json`. The worker publishes the room input when a metric component graph, file slot and size budget are available. If absent, use the first command below on the final scene.
3. In [World Builder's object studio](https://www.brainsnn.com/world/objects.html), open the room input, select a finish or adjust furniture and export the design draft. Use the draft with the original scene or the same room input. A different scene revision requires a new draft.

Run from the repository root. Export to a new directory on Linux with Python 3.12. Rendering the proposal uses the standard library and BrainSNN source. The original capture and scene compilation have separate dependencies.

```bash
python -m robotics.scene_compiler.room_design scene.json --room room-input.json
python -m robotics.scene_compiler.room_design room-input.json draft.json --out design-01
```

The second command prints the manifest SHA-256. Keep this digest separately and pass it to `python -m robotics.scene_compiler.room_design design-01 --verify DIGEST`. This checks the file inventory and regenerates each output from the retained inputs. Use the same code revision and numerical and compression runtimes for exact replay. A hash can identify changed bytes but cannot authenticate an operator or establish field accuracy.

## Try the authored room locally

The included room has two walls, a sofa, a table and an unseen area below the table. The fixture uses authored dimensions and a synthetic source digest. The following commands require no capture or worker.

```bash
ROOM=brainsnn-r3f-app/src/world/example-room.json
python -m robotics.scene_compiler.room_design "$ROOM" > draft-example.json
python - <<'PY'
import json
from pathlib import Path
p = Path("draft-example.json")
draft = json.loads(p.read_text())
draft["edits"] = [
    {"op": "finish", "componentId": "1e58a1e1-5f8b-59c8-afb0-4abe8cb7525b",
     "face": "+z", "materialId": "paint-sage"},
    {"op": "finish", "componentId": "floor", "face": "top",
     "materialId": "oak-natural", "scale": 1.4, "angle": 90},
    {"op": "replace", "componentId": "1ca44213-a0ce-598c-a63c-9306a0367bd7",
     "assetId": "compact-table", "sizeMeters": [1.04, .42, .48]}
]
p.write_text(json.dumps(draft))
PY
DIGEST=$(python -m robotics.scene_compiler.room_design "$ROOM" draft-example.json --out example-design)
python -m robotics.scene_compiler.room_design example-design --verify "$DIGEST"
```

Expect 14.58 m² for one wall face, 22.68 m² for the floor envelope, one table replacement, 32 unchanged unknown cells and no cleared cells.

## Draft and review contract

`brainsnn.room-input.v1` carries the original scene, its canonical JSON and the draft header. Keep Python's canonical bytes when validating the digest in JavaScript. Numeric representations can change on a second serialization. The `brainsnn.room-design.draft1` header binds the source point digest, complete scene digest and component revision. Provide 1–32 edits within 64 KiB. Extra fields, duplicate or contradictory operations, invalid inputs and stale bindings fail the whole draft.

| Operation | Fields after componentId | Interpretation |
| --- | --- | --- |
| finish | face, materialId, optional scale and angle | Select a wall UUID and local +z or -z. The reserved key floor and face top resolve to the floor_observed UUID. Scale spans 0.25–4 and rotation spans 0–180°. |
| move | translationMeters, yawDegrees | Apply world XYZ translation up to 100 m per axis and absolute yaw from −360 to 360°. Positive yaw turns local X toward world Z. |
| replace | assetId, sizeMeters | Use local XYZ dimensions in metres. Preserve the bottom elevation before applying a move. |
| hide | none | Omit the object from the proposed render. Any other operation on the same object conflicts. |

Only placed, separated or detected furniture candidates can change. Confirm movability on site. The [Studio material list](../brainsnn-r3f-app/public/world/object-finishes.mjs) defines 11 supported swatches. The GLB uses matching tints, roughness and repeat periods with local illustrative texture patterns. The three Studio catalogue items use compound geometry at the matching dimensions. Other asset IDs or dimensions produce box proxies. There are no network asset requests.

- `proposal.glb` contains separate component faces, opening cuts, closed reference door leaves, editable proxy geometry and orange unknown-cell overlays. Each face node carries its component and source identities. This rendering uses modelled surfaces and illustrative finishes. It does not reconstruct hidden textures.
- `takeoff.json` records area per selected face and per material before waste. Hosted rectangular holes reduce each selected wall face. The floor envelope includes unseen areas. Reveals, coats, waste, labour and prices require separate estimates.
- `proposal.json` records overrides, unplaced objects, review flags and untouched unknown cells. Furniture changes require replanning and reobservation of vacated regions. No collision check, navigation map, robot command or physical clearance approval is generated.
- `source-scene.json`, `draft.json`, `room-input.json` and `manifest.json` retain the evidence and hashes. If given a room input, the export also keeps its exact bytes in `source-room-input.json`. Treat these files as private project data.

The browser envelope is limited to 16 MiB and 65,536 unknown cells. Studio also enforces its own object count and dimension limits. A large model may need to be prepared as smaller rooms. Publication uses the existing no-replace Linux directory export. Run `python -m unittest tests.scene_compiler.test_room_design tests.scene_compiler.test_scene_usd` for the draft, GLB readback, replay and worker handoff checks.
