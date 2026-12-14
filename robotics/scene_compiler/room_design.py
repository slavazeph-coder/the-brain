"""Compile source-bound room designs as visual proposals and finish quantities."""
from copy import deepcopy
import argparse
import hashlib
import json
import math
from pathlib import Path
import re
import tempfile

from . import component_graph as graph
from .nav2_export import _publish_directory
from .opening_geometry import wall_openings
from .room_glb import MATERIALS, render


SCHEMA = "brainsnn.room-design.draft1"
FIELDS = {
    "finish": {"face", "materialId"},
    "move": {"translationMeters", "yawDegrees"},
    "replace": {"assetId", "sizeMeters"},
    "hide": set(),
}


def check(ok, reason):
    if not ok:
        raise ValueError(reason)


def number(x, lo, hi):
    return type(x) in (int, float) and lo <= x <= hi and math.isfinite(x)


def vector(x, lo, hi):
    return isinstance(x, list) and len(x) == 3 and all(number(v, lo, hi) for v in x)


def token(x):
    return isinstance(x, str) and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}", x)


def binding(scene):
    """Validate a pre-identified metric scene rather than assigning new IDs."""
    check(isinstance(scene, dict) and scene.get("schema") == "brainsnn.scene.v1"
          and scene.get("units") == "m" and "componentGraph" in scene
          and "cloudPointsSha256" in scene, "Need a source-bound metric scene.")
    g = graph.ensure_component_ids(scene)["componentGraph"]
    check(g["namespaceBasis"] == "supplied-source-sha256", "Need original source identity.")
    check(number(scene.get("floor_y"), -1e7, 1e7) and isinstance(scene.get("unknown"), list),
          "Missing floor height or unknown-space list.")
    check(len(scene["unknown"]) <= 65536, "Too many unknown cells for the room renderer.")
    for cell in scene["unknown"]:
        check(vector(cell, -1e7, 1e7) and cell[2] > 0, "Invalid unknown cell.")
    return {"schema": SCHEMA, "sourceSha256": g["sourceSha256"],
            "sceneSha256": graph.scene_sha256(scene), "revision": g["revision"]}


def preview(scene, draft):
    """Compile a design sidecar. Never return a replacement scene or map."""
    base = binding(scene)
    check(isinstance(draft, dict) and set(draft) == set(base) | {"edits"}
          and type(draft["revision"]) is int and all(draft[k] == v for k, v in base.items()),
          "Stale or invalid draft binding.")
    check(len(encode(draft)) <= graph.MAX_EDIT_BYTES, "Draft exceeds size limit.")
    edits = draft["edits"]
    check(isinstance(edits, list) and 1 <= len(edits) <= graph.MAX_EDITS, "Expected 1–32 edits.")
    walls = {x["componentId"]: x for x in scene.get("walls", [])}
    objects = {x["componentId"]: x for x in scene.get("objects", [])}
    floor = next((x for x in objects.values() if x["name"] == "floor_observed"), None)
    finishes, props = {}, {}
    for edit in edits:
        check(isinstance(edit, dict), "Edit must be an object.")
        op, key = edit.get("op"), edit.get("componentId")
        check(isinstance(key, str) and isinstance(op, str) and op in FIELDS
              and {"op", "componentId"} | FIELDS[op] <= set(edit)
              and set(edit) - {"op", "componentId"} - FIELDS[op] <= (
                  {"scale", "angle"} if op == "finish" else set()), "Invalid edit fields.")
        if op == "finish":
            face = edit["face"]
            if key == "floor":
                check(floor is not None and "centre" in floor and face == "top",
                      "Need a placed floor and its top face.")
                key = floor["componentId"]
            else:
                check(key in walls and face in ("+z", "-z"), "Need a local wall face.")
            check(token(edit["materialId"]) and edit["materialId"] in MATERIALS
                  and (key, face) not in finishes, "Unknown material or duplicate finish.")
            scale, angle = edit.get("scale", 1), edit.get("angle", 0)
            check(number(scale, .25, 4) and number(angle, 0, 180), "Invalid finish scale or angle.")
            finishes[key, face] = {"componentId": key, "face": face,
                                   "materialId": edit["materialId"], "scale": scale, "angle": angle}
            continue
        obj = objects.get(key)
        check(obj is not None and obj is not floor and "centre" in obj
              and (obj.get("kind") == "separated" or obj.get("provenance") == "detected"),
              "Expected a placed object candidate, excluding the floor.")
        ops = props.setdefault(key, {})
        check(op not in ops and "hide" not in ops and (op != "hide" or not ops),
              "Duplicate or conflicting object edits.")
        if op == "move":
            check(vector(edit["translationMeters"], -100, 100)
                  and number(edit["yawDegrees"], -360, 360), "Invalid translation or yaw.")
        if op == "replace":
            check(token(edit["assetId"]) and vector(edit["sizeMeters"], .001, 100),
                  "Invalid asset or dimensions.")
        ops[op] = edit

    changes = []
    for key, ops in props.items():
        original = objects[key]
        row = {"componentId": key, "visible": "hide" not in ops}
        if row["visible"]:
            size = list(original["size"])
            centre = list(original["centre"])
            if "replace" in ops:
                swap = ops["replace"]
                row["assetId"] = swap["assetId"]
                centre[1] += (swap["sizeMeters"][1] - size[1]) / 2
                size = list(swap["sizeMeters"])
            move = ops.get("move", {})
            delta = move.get("translationMeters", [0, 0, 0])
            row.update(centre=[a + b for a, b in zip(centre, delta)],
                       size=size, yaw_degrees=move.get("yawDegrees", original.get("yaw_degrees", 0)))
        changes.append(row)

    receipt = {
            **base, "schema": "brainsnn.room-preview.draft1",
            "draftSha256": graph.scene_sha256(draft),
            "mode": "layout-proposal" if changes else "finish-preview",
            "finishes": list(finishes.values()), "objectOverrides": changes,
            "unknown": deepcopy(scene["unknown"]), "newlyClearedCells": [],
            "requiresReplanning": bool(changes), "planningMapProduced": False,
            "metricVerified": False, "clearanceVerified": False, "physicalRobotValidated": False,
            "visualPreviewOnly": True,
            "unplaced": [k for k, obj in objects.items() if "centre" not in obj],
            "requiresReobservation": [change["componentId"] for change in changes],
            "invalidatedForProposal": ["routes", "navigation", "clearance", "fit"] if changes else []}
    receipt["takeoff"] = estimate(scene, receipt)
    return receipt


def estimate(scene, proposal):
    """Quantities of selected finishes only, based on modelled face dimensions."""
    surfaces = {item["componentId"]: item for section in ("walls", "objects")
                for item in scene.get(section, [])}
    rows, totals = [], {}
    for finish in proposal["finishes"]:
        target = surfaces[finish["componentId"]]
        length, height, depth = target["size"]
        is_floor = finish["face"] == "top"
        gross = length * (depth if is_floor else height)
        cuts = [] if is_floor else wall_openings(target, scene.get("openings", []))
        deducted = math.fsum(o["widthMeters"] * o["heightMeters"] for o in cuts)
        net = gross - deducted
        check(net > 1e-10, "The selected wall has no remaining finishable area.")
        rows.append({**finish, "kind": "floor-envelope" if is_floor else "wall-face",
                     "grossM2": gross, "openingsM2": deducted, "netM2": net,
                     "openingIds": [hole["componentId"] for hole in cuts]})
        totals.setdefault(finish["materialId"], []).append(net)
    assets = [row for row in proposal["objectOverrides"] if "assetId" in row]
    return {"schema": "brainsnn.room-takeoff.v1", "sceneSha256": proposal["sceneSha256"],
            "draftSha256": proposal["draftSha256"], "surfaces": rows,
            "materialM2": {k: math.fsum(v) for k, v in totals.items()},
            "replacementProxies": [{"assetId": item["assetId"], "componentId": item["componentId"],
                                    "sizeMeters": list(item["size"])} for item in assets],
            "unknownCellCount": len(scene["unknown"]), "floorBasis": "model-envelope-including-unseen",
            "scope": "selected-faces-only-before-waste", "metricVerified": False,
            "purchaseReady": False}


def encode(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("ascii")


def _decode(data):
    def unique(pairs):
        check(len(pairs) == len(dict(pairs)), "Duplicate JSON key.")
        return dict(pairs)
    value = json.loads(data.decode("utf-8"), object_pairs_hook=unique)
    encode(value)  # Reject NaN, infinity and overflowing exponents before using any records.
    return value


def _read(path, limit):
    path = Path(path)
    check(not path.is_symlink() and path.is_file(), "Expected a regular local file.")
    with path.open("rb") as f:
        data = f.read(limit + 1)
    check(0 < len(data) <= limit, "Empty or oversized file.")
    return data


def read_json(path, limit):
    return _decode(_read(path, limit))


def room_input(scene):
    """Provide the Python binding before JS parses and rounds any JSON numbers."""
    return {"schema": "brainsnn.room-input.v1", "binding": binding(scene),
            "sceneCanonical": encode(scene).decode("ascii"), "scene": deepcopy(scene)}


def _room_bytes(scene):
    raw = encode(room_input(scene))
    check(len(raw) <= graph.MAX_SCENE_BYTES, "Room input exceeds the 16 MiB browser budget.")
    return raw


def write_room_input(scene_path, target, *, expected_scene_sha=None):
    """Optional worker artifact. Never replace a previous output."""
    target = Path(target)
    try:
        source = _read(scene_path, graph.MAX_SCENE_BYTES)
        if expected_scene_sha is not None:
            check(hashlib.sha256(source).hexdigest() == expected_scene_sha, "Final scene digest changed.")
        raw = _room_bytes(_decode(source))
        with target.open("xb") as stream:
            stream.write(raw)
        return {"written": True, "bytes": len(raw), "sha256": hashlib.sha256(raw).hexdigest()}
    except (OSError, ValueError, RuntimeError, OverflowError) as exc:
        return {"written": False, "reason": f"Room input skipped ({type(exc).__name__})."}


def _scene(data):
    value = _decode(data)
    if isinstance(value, dict) and value.get("schema") == "brainsnn.room-input.v1":
        check(encode(value) == _room_bytes(value.get("scene")), "Room envelope differs from its scene.")
        return value["scene"], True
    return value, False


def bundle(scene_bytes, draft_bytes):
    """Derive all outputs from the same admitted immutable input snapshots."""
    check(len(scene_bytes) <= graph.MAX_SCENE_BYTES and len(draft_bytes) <= graph.MAX_EDIT_BYTES,
          "Input exceeds size limit.")
    scene, wrapped = _scene(scene_bytes)
    draft = _decode(draft_bytes)
    result = preview(scene, draft)
    files = {"source-scene.json": scene_bytes, "draft.json": draft_bytes,
             "proposal.json": encode(result), "proposal.glb": render(scene, result),
             "room-input.json": _room_bytes(scene), "takeoff.json": encode(result["takeoff"])}
    if wrapped:
        files["source-room-input.json"] = scene_bytes
        files["source-scene.json"] = encode(scene)
    manifest = {"schema": "brainsnn.room-bundle.v1", "binding": binding(scene),
                "draftSha256": result["draftSha256"], "visualPreviewOnly": True,
                "files": {name: {"sha256": hashlib.sha256(raw).hexdigest(), "bytes": len(raw)}
                          for name, raw in files.items()}}
    files["manifest.json"] = encode(manifest)
    return files


def write_bundle(scene_path, draft_path, target):
    target = Path(target).absolute()
    if target.exists() or target.is_symlink():
        raise FileExistsError("Use a fresh directory for each room proposal.")
    scene = _read(scene_path, graph.MAX_SCENE_BYTES)
    draft = _read(draft_path, graph.MAX_EDIT_BYTES)
    files = bundle(scene, draft)
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".room-", dir=target.parent) as temporary:
        staging = Path(temporary) / "bundle"
        staging.mkdir()
        for name, data in files.items():
            (staging / name).write_bytes(data)
        check(scene == _read(scene_path, graph.MAX_SCENE_BYTES)
              and draft == _read(draft_path, graph.MAX_EDIT_BYTES), "Input changed during export.")
        _publish_directory(staging, target)
    return hashlib.sha256(files["manifest.json"]).hexdigest()


def verify(target, digest):
    """Require the saved external digest and replay even the emitted binary GLB."""
    target = Path(target)
    check(not target.is_symlink() and target.is_dir(), "Expected a room bundle directory.")
    check(hashlib.sha256(_read(target / "manifest.json", 65536)).hexdigest() == digest,
          "Manifest digest mismatch.")
    original = "source-room-input.json" if (target / "source-room-input.json").exists() else "source-scene.json"
    files = bundle(_read(target / original, graph.MAX_SCENE_BYTES),
                   _read(target / "draft.json", graph.MAX_EDIT_BYTES))
    check(set(files) == {p.name for p in target.iterdir()}, "Unexpected bundle inventory.")
    for name, data in files.items():
        check(_read(target / name, len(data)) == data, f"Replay mismatch for {name}.")
    return digest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("scene", type=Path, help="Metric scene.json or room-input.json, or bundle directory for verification")
    parser.add_argument("draft", type=Path, nargs="?", help="Bound room design draft")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--room", type=Path, help="New room-input.json for the browser")
    mode.add_argument("--out", type=Path, help="New directory for a compiled draft")
    mode.add_argument("--verify", metavar="SHA256", help="Reproduce an export using its manifest digest")
    args = parser.parse_args()
    try:
        if args.verify is not None:
            check(args.draft is None, "Verify uses the retained inputs.")
            print("Verified", verify(args.scene, args.verify))
        elif args.out:
            check(args.draft is not None, "Provide a draft for export.")
            print(write_bundle(args.scene, args.draft, args.out))
        else:
            source, _ = _scene(_read(args.scene, graph.MAX_SCENE_BYTES))
            if args.room:
                check(args.draft is None, "Room input uses the original scene only.")
                raw = _room_bytes(source)
                with args.room.open("xb") as stream:
                    stream.write(raw)
            else:
                result = (preview(source, read_json(args.draft, graph.MAX_EDIT_BYTES))
                          if args.draft else {**binding(source), "edits": []})
                print(json.dumps(result, allow_nan=False, indent=2))
    except (ValueError, OSError, RuntimeError, OverflowError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
