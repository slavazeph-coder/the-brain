# Spatial intent: point, instruct, preview, review

Open `/world/?open=spatial-intent` for the current workspace or `/world/spatial-intent.html` for the local practice bay. The workbench reuses the metric map, object IDs, perspective envelope renderer, conservative route planner, existing geometry review gate and undo stack. Nothing sends hardware commands. A 2D sketch is recorded in the same Y-up metre frame; object annotations resolve to an XYZ anchor.

## Operator workflow

1. Use the active reviewed map, authored service bay, or local World v1 JSON. Select an object on the plan, perspective preview or keyboard selector.
2. Mark a target with a finger or mouse, or enter the centre coordinates. Record the intent using text or device keyboard dictation. Select move, create a dimensioned box, note-object or note-location.
3. Preview the same robot and goal on the original and proposed geometry. Invalid placement, overlaps, unknown-region edits and unreviewed route sources are refused. Complex floor boundaries are intentionally excluded from move proposals. Notes do not change geometry.
4. Export the draft or reproducible review receipt. For the active workspace only, explicitly send the proposed map back to the existing editor. The detached hypothesis is labelled authored, and the editor clears map review. The proposal is not observed geometry, physical clearance or a robot deployment approval.

## Grace/agent handoff (local JSON contract, no external model or API credentials)

The operator can explicitly export `spatial-agent-context.json` containing the normalized map, source digest, metre frame, robot envelope, goal and allowed actions. It contains no capture bytes, credentials or device commands. Share only with a trusted agent. An agent receives that context through the operator's chosen workflow. Return a JSON file with exactly these fields:

```json
{
  "schema": "brainsnn.spatial-intent.v1",
  "sourceSha256": "<digest displayed for the selected map>",
  "instruction": "Move the cabinet out of the aisle.",
  "action": {"kind": "move-object", "objectId": "service-cabinet", "target": {"x": 1.45, "z": 0.3}},
  "sketch": []
}
```

Alternatives: `{"kind":"add-box","objectId":"new-equipment","name":"New equipment","target":{"x":5,"z":4},"width":0.9,"depth":0.6,"height":1.8}` (new ID and bounded dimensions), `{"kind":"note-object","objectId":"service-cabinet"}` or `{"kind":"note-location","target":{"x":1,"z":2}}`. All coordinates are metres; target for a move is the object footprint centre. The agent may not change review state, geometry provenance, robot policy, or issue commands. Import requires the exact map digest. The browser recomputes preview evidence; imported drafts are not executed. Receipts include the source digest, anchor, robot envelope, goal, candidate, both route outcomes and deterministic preview SHA-256. Importing a receipt replays and compares every field. Hashes establish reproducibility, not signer identity. The annotation journal stores up to 24 verified object/location notes per exact map revision after an explicit Save click; it can be reopened, exported, imported or have entries removed. It is local browser storage, not synchronized cloud memory. Imported journals are reverified before replacing saved notes. Exported files can be attached to a project. Server-side annotation persistence and Grace runtime calls are not implemented by this local handoff. The perspective overlay projects the metric floor sketch and object anchors; it does not reconstruct or trace arbitrary 3D surfaces.

No external CAD, Crayon code or proprietary model is copied. This is an independently authored interaction on existing BrainSNN primitives. Move and add-box operations produce a portable, unreviewed World JSON candidate. After human review in the existing editor, normal World Builder exports remain available. Arbitrary CAD solids, freeform 3D surface strokes, hosted natural-language inference and IFC modification remain separate engineering tasks; current proposals are axis-aligned planning envelopes.


## One Space integration

The embedded workbench waits for the real parent map instead of silently substituting a practice map during doorway preload. Standalone users can explicitly take a read-only snapshot of the tab's active space; only the same-origin active Workspace frame can return an unreviewed proposal to its parent. The shared space publishes changed geometry with review flags cleared.
