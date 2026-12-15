from copy import deepcopy
from pathlib import Path
import json
import hashlib
import math
import struct
import tempfile
import unittest

from robotics.scene_compiler import component_graph as graph
from robotics.scene_compiler.room_design import (binding, preview, read_json, write_room_input,
                                                room_input, bundle, write_bundle, verify, encode)


EXAMPLE = Path(__file__).resolve().parents[2] / "brainsnn-r3f-app/src/world/example-room.json"


def read_glb(data):
    magic, version, size, n, kind = struct.unpack_from("<4sIII4s", data)
    assert (magic, version, size, kind) == (b"glTF", 2, len(data), b"JSON")
    doc = json.loads(data[20:20+n])
    assert struct.unpack_from("<I4s", data, 20+n) == (len(data)-28-n, b"BIN\0")
    binary = data[28+n:]
    rows = []
    for node in doc["nodes"]:
        prim, = doc["meshes"][node["mesh"]]["primitives"]
        acc = doc["accessors"][prim["attributes"]["POSITION"]]
        view = doc["bufferViews"][acc["bufferView"]]
        start = view["byteOffset"]
        points = list(struct.iter_unpack("<3f", binary[start:start+view["byteLength"]]))
        assert len(points) == acc["count"]
        mat = doc["materials"][prim["material"]]
        rows.append((node["extras"], mat["name"], points))
    return doc, rows


class TestRoomDesign(unittest.TestCase):
    def setUp(self):
        example = json.loads(EXAMPLE.read_text())
        self.scene = example["scene"]
        self.draft = {**example["binding"], "edits": [
            {"op": "finish", "componentId": self.scene["walls"][0]["componentId"],
             "face": "+z", "materialId": "paint-sage"},
            {"op": "finish", "componentId": "floor", "face": "top", "materialId": "oak-natural"},
            {"op": "replace", "componentId": self.scene["objects"][2]["componentId"],
             "assetId": "compact-table", "sizeMeters": [1.04, .42, .48]}]}
        self.paint, self.floor, self.swap = self.draft["edits"]
        self.table = self.scene["objects"][2]["componentId"]
        self.move = dict(op="move", componentId=self.table, translationMeters=[.4, 0, 0],
                         yawDegrees=10)
        self.hide = dict(op="hide", componentId=self.table)

    def run_edits(self, *edits):
        return preview(self.scene, {**self.draft, "edits": list(edits)})

    def reject(self, *edits):
        with self.assertRaises(ValueError):
            self.run_edits(*edits)

    def test_fixture_matches_upstream(self):
        self.assertEqual(graph.ensure_component_ids(self.scene), self.scene)
        self.assertEqual(binding(self.scene), {k: v for k, v in self.draft.items() if k != "edits"})

    def test_finish_only(self):
        out = self.run_edits(self.paint, self.floor)
        self.assertEqual(out["mode"], "finish-preview")
        self.assertFalse(out["requiresReplanning"])
        self.assertEqual(out["finishes"][1]["componentId"], self.scene["objects"][0]["componentId"])
        self.assertEqual(out["objectOverrides"], [])

    def test_move_and_replace(self):
        swap = {**self.swap, "sizeMeters": [1.04, .50, .48]}
        out = self.run_edits(self.move, swap)
        row, = out["objectOverrides"]
        self.assertEqual(row["assetId"], "compact-table")
        self.assertEqual(row["yaw_degrees"], 10)
        self.assertEqual(row["centre"], [3.1, .25, 2.03])
        self.assertEqual(out["objectOverrides"], self.run_edits(swap, self.move)["objectOverrides"])
        self.assertTrue(out["requiresReplanning"])

    def test_hide_keeps_unknown(self):
        out = self.run_edits(self.hide)
        self.assertEqual(out["unknown"], self.scene["unknown"])
        self.assertEqual(out["newlyClearedCells"], [])
        self.assertTrue(out["requiresReplanning"])
        self.assertFalse(out["objectOverrides"][0]["visible"])
        for flag in ("planningMapProduced", "metricVerified", "clearanceVerified",
                     "physicalRobotValidated"):
            self.assertIs(out[flag], False)

    def test_no_alias_or_mutation(self):
        source, draft = deepcopy(self.scene), deepcopy(self.draft)
        out = preview(self.scene, self.draft)
        out["objectOverrides"][0]["size"][1] = 7
        out["unknown"][0][0] = 10
        self.assertEqual((source, draft), (self.scene, self.draft))

    def test_stale_after_real_graph_edit(self):
        edited = graph.apply_edits(self.scene, {**self.draft, "schema": graph.EDIT_SCHEMA,
            "edits": [dict(op="label", componentId=self.table, label="Side table")]})
        with self.assertRaises(ValueError):
            preview(edited, self.draft)
        self.assertEqual(binding(edited)["revision"], 1)

    def test_stale_header(self):
        for key, value in [("sourceSha256", "0"*64), ("sceneSha256", "0"*64), ("revision", 1),
                           ("revision", False), ("schema", "bogus")]:
            with self.subTest(key=key), self.assertRaises(ValueError):
                preview(self.scene, {**self.draft, key: value})

    def test_tampered_graph(self):
        self.scene["objects"][2]["centre"][0] += .1
        with self.assertRaises(ValueError):
            binding(self.scene)

    def test_nonmetric_or_missing_graph(self):
        for key, value in [("units", "arbitrary"), ("componentGraph", None), ("unknown", None)]:
            with self.assertRaises(ValueError):
                binding({**self.scene, key: value})

    def test_invalid_targets(self):
        for row in [{**self.move, "componentId": self.scene["objects"][0]["componentId"]},
                    {**self.hide, "componentId": self.paint["componentId"]},
                    {**self.paint, "componentId": self.table}, {**self.floor, "face": "-z"},
                    {**self.paint, "face": "top"}, {**self.swap, "componentId": "unknown"}]:
            self.reject(row)

    def test_invalid_data(self):
        for row in [{**self.move, "yawDegrees": float("nan")},
                    {**self.move, "translationMeters": [0, False, 0]},
                    {**self.swap, "sizeMeters": [1, -1, 1]},
                    {**self.swap, "assetId": "../../path"},
                    {**self.floor, "materialId": "https://url"},
                    {**self.hide, "clearanceVerified": True}]:
            self.reject(row)

    def test_conflicts_reject_batch(self):
        self.reject()
        self.reject(self.paint, self.paint)
        self.reject(self.move, self.move)
        self.reject(self.hide, self.swap)
        self.reject(self.move, self.hide)
        self.reject(*([self.paint]*33))

    def test_json_reader(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "bad.json"
            path.write_text('{"op":"move", "op":"hide"}')
            for limit in [2, 1000]:
                with self.assertRaises(ValueError):
                    read_json(path, limit)

    def test_browser_fixture_matches_full_envelope(self):
        self.assertEqual(room_input(self.scene), json.loads(EXAMPLE.read_text()))

    def test_room_input_can_drive_and_replay_bundle(self):
        with tempfile.TemporaryDirectory() as work:
            d, out = Path(work)/"draft", Path(work)/"run"
            d.write_bytes(encode(self.draft))
            digest = write_bundle(EXAMPLE, d, out)
            self.assertEqual(verify(out, digest), digest)
            self.assertEqual((out/"source-room-input.json").read_bytes(), EXAMPLE.read_bytes())
            envelope = room_input(self.scene)
            envelope["sceneCanonical"] += " "
            with self.assertRaises(ValueError):
                bundle(encode(envelope), d.read_bytes())

    def test_accurate_wall_cut_and_floor_finish_readback(self):
        from robotics.scene_compiler.component_graph import attach_component_ids
        raw = deepcopy(self.scene)
        raw.pop("componentGraph")
        for x in raw["objects"] + raw["walls"]:
            x.pop("componentId")
        raw["openings"] = [dict(id="entrance", kind="door", reviewed=True, hostWall="wall_1",
                                offsetMeters=.5, widthMeters=1., heightMeters=2., sillMeters=0.),
                           dict(id="window", kind="opening", reviewed=True, hostWall="wall_1",
                                offsetMeters=3., widthMeters=1.5, heightMeters=1., sillMeters=.8)]
        scene = attach_component_ids(raw)
        files = bundle(encode(scene), encode({**self.draft, **binding(scene)}))
        quantities = json.loads(files["takeoff.json"])
        self.assertAlmostEqual(quantities["surfaces"][0]["openingsM2"], 3.5)
        self.assertAlmostEqual(quantities["materialM2"]["paint-sage"], 5.4*2.7-3.5)
        self.assertAlmostEqual(quantities["materialM2"]["oak-natural"], 5.4*4.2)
        doc, rows = read_glb(files["proposal.glb"])
        self.assertTrue(any(tag["componentKind"] == "door" for tag, _, _ in rows))
        self.assertEqual(len({n["name"] for n in doc["nodes"]}), len(doc["nodes"]))
        self.assertEqual([tag["face"] for tag, mat, _ in rows if mat == "oak-natural"], ["top"])
        painted, = [(tag, pts) for tag, mat, pts in rows if mat == "paint-sage"]
        self.assertEqual(painted[0]["face"], "+z")
        points = painted[1]
        area = 0.
        for i in range(0, len(points), 3):
            (a,b,_), (c,d,_), (e,f,_) = points[i:i+3]
            area += abs((c-a)*(f-b) - (e-a)*(d-b))/2
        self.assertAlmostEqual(area, 5.4*2.7-3.5, places=5)

    def test_catalogue_rotation_and_unknown_cells(self):
        for asset, size in [("compact-table", [1.04, .42, .48]), ("lounge-chair", [.8,.78,.78]),
                            ("small-sofa", [1.8,.85,.9]), ("local-id", [1., 1., .5])]:
            swap = dict(self.swap, assetId=asset, sizeMeters=size)
            data = bundle(encode(self.scene), encode({**self.draft, "edits": [
                dict(self.move, yawDegrees=90), swap]}))
            doc, rows = read_glb(data["proposal.glb"])
            self.assertTrue(doc["extras"]["requiresReplanning"])
            pts = [p for tag, _, ps in rows if tag["componentId"] == self.table for p in ps]
            self.assertGreater(len(pts), 36 if asset != "local-id" else 0)
            for xyz, dim, center in zip(zip(*pts), size[::-1], [3.1, size[1]/2, 2.03]):
                self.assertAlmostEqual(max(xyz)-min(xyz), dim, places=5)
                self.assertAlmostEqual((min(xyz)+max(xyz))/2, center, places=5)
        hidden = bundle(encode(self.scene), encode({**self.draft, "edits": [self.hide]}))
        _, rows = read_glb(hidden["proposal.glb"])
        self.assertFalse(any(tag["componentId"] == self.table for tag, _, _ in rows))
        overlay, = [pts for tag, _, pts in rows if tag["provenance"] == "unknown"]
        self.assertEqual(len(overlay), len(self.scene["unknown"]) * 6)

    def test_material_transforms_and_bounds(self):
        self.reject(dict(self.paint, materialId="unlisted"))
        for arg in [dict(scale=0), dict(angle=181), dict(angle=True), dict(scale=4.1)]:
            self.reject(dict(self.floor, **arg))
        self.assertEqual(self.run_edits(dict(self.floor, angle=180))["finishes"][0]["angle"], 180)
        draft = {**self.draft, "edits": [dict(self.floor, scale=2, angle=90)]}
        data = bundle(encode(self.scene), encode(draft))["proposal.glb"]
        doc, _ = read_glb(data)
        self.assertEqual(doc["images"][0]["mimeType"], "image/png")
        self.assertIn(b"\x89PNG", data)
        prim, = [p for m in doc["meshes"] for p in m["primitives"] if "TEXCOORD_0" in p["attributes"]]
        attr = doc["accessors"][prim["attributes"]["TEXCOORD_0"]]
        offset = doc["bufferViews"][attr["bufferView"]]["byteOffset"]
        u, v = struct.unpack_from("<ff", data, offset + 28 + struct.unpack_from("<I", data, 12)[0])
        # First floor vertex is (0, 0, 4.2) in Studio's floor-relative frame.
        self.assertAlmostEqual(u, -4.2 / 2.88, places=6)
        self.assertAlmostEqual(v, 0, places=6)

    def test_studio_uvs_on_rotated_split_wall_with_nonzero_floor(self):
        scene = {"schema": "brainsnn.scene.v1", "units": "m", "floor_y": 7.5,
                 "cloudPointsSha256": "f"*64, "unknown": [],
                 "objects": [{"name": "floor_observed", "centre": [4., 7.49, -3.],
                              "size": [10., .02, 10.]}],
                 "walls": [{"name": "wall_1", "centre": [4., 9., -3.], "yaw_degrees": 30,
                            "size": [6., 3., .1]}],
                 "openings": [{"id": "window", "kind": "opening", "reviewed": True,
                               "hostWall": "wall_1", "offsetMeters": 1., "widthMeters": 2.,
                               "heightMeters": 1., "sillMeters": 1.}]}
        scene = graph.attach_component_ids(scene)
        draft = {**binding(scene), "edits": [
            dict(self.paint, componentId=scene["walls"][0]["componentId"], face=side,
                 materialId="tile-porcelain", scale=1.5, angle=60) for side in ("+z", "-z")]}
        data = bundle(encode(scene), encode(draft))["proposal.glb"]
        doc, _ = read_glb(data)
        binary = data[28 + struct.unpack_from("<I", data, 12)[0]:]

        def vectors(attr, fmt):
            view = doc["bufferViews"][doc["accessors"][attr]["bufferView"]]
            start = view["byteOffset"]
            return list(struct.iter_unpack(fmt, binary[start:start+view["byteLength"]]))

        textured = [m["primitives"][0]["attributes"] for m in doc["meshes"]
                    if "TEXCOORD_0" in m["primitives"][0]["attributes"]]
        self.assertEqual(len(textured), 2)
        for attrs in textured:
            points = vectors(attrs["POSITION"], "<fff")
            uvs = vectors(attrs["TEXCOORD_0"], "<ff")
            self.assertEqual(len(uvs), 4*6)  # Left, sill, lintel and right.
            for (x, y, z), (u, v) in zip(points, uvs, strict=True):
                # Studio rotates room coordinates by the inverse 30° yaw.
                # Its V origin is the floor plane and not the wall centre.
                along = (math.sqrt(3)*x + z)/2
                height = y - 7.5
                self.assertAlmostEqual(u, (along - math.sqrt(3)*height)/3.6, places=6)
                self.assertAlmostEqual(v, (math.sqrt(3)*along + height)/3.6, places=6)

    def test_bundle_replay_and_no_replace(self):
        with tempfile.TemporaryDirectory() as work:
            p = Path(work)
            s, d, out = p/"scene", p/"draft", p/"bundle"
            s.write_text(json.dumps(self.scene, indent=1))
            d.write_bytes(encode(self.draft))
            digest = write_bundle(s, d, out)
            self.assertEqual(verify(out, digest), digest)
            self.assertEqual(s.read_bytes(), (out/"source-scene.json").read_bytes())
            with self.assertRaises(FileExistsError):
                write_bundle(s, d, out)
            with self.assertRaises(ValueError):
                verify(out, "f"*64)
            (out/"proposal.glb").write_bytes(b"glTF")
            with self.assertRaises(ValueError):
                verify(out, digest)
            d.write_bytes(encode({**self.draft, "revision": 3}))
            with self.assertRaises(ValueError):
                write_bundle(s, d, p/"invalid")
            self.assertFalse((p/"invalid").exists())
            self.assertFalse(write_room_input(s, p/"input", expected_scene_sha="a"*64)["written"])
            record = write_room_input(s, p/"input")
            self.assertEqual(record["sha256"], hashlib.sha256((p/"input").read_bytes()).hexdigest())
            self.assertFalse(write_room_input(s, p/"input")["written"])


if __name__ == "__main__":
    unittest.main()
