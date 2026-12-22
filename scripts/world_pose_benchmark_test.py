"""Authored contract tests. No inference, human data, network, or extra dependencies."""
from contextlib import redirect_stdout
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

if __package__:
    from . import world_pose_benchmark as b, world_pose_bind as binder
else:
    import world_pose_benchmark as b, world_pose_bind as binder


class PoseBenchmarkTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.paths = b.example(Path(directory.name) / "example")
        self.cap, self.pose, self.labels = [b.read(p)[0] for p in self.paths]

    def score(self, motion=None):
        for path, data in zip(self.paths[1:], (self.pose, self.labels)):
            path.write_text(json.dumps(data), encoding="utf-8")
        return b.benchmark(*self.paths, motion)

    def test_authored_cli_reproducible(self):
        out = io.StringIO()
        with redirect_stdout(out):
            b.main([str(path) for path in self.paths])
        report = json.loads(out.getvalue())
        self.assertEqual(report, self.score())
        self.assertEqual(report["predictionSchema"], b.EXAMPLE)
        self.assertTrue(report["simulationOnly"])
        self.assertFalse(report["fieldQualified"] or report["hardwareCommandsAllowed"])
        self.assertEqual(report["overall"]["pck"], .9)
        self.assertEqual(report["overall"]["visible"], 10)
        self.assertEqual(report["byJoint"]["RightHand"]["meanErrorPx"], 5)
        left = report["byJoint"]["LeftHand"]
        self.assertEqual((left["withheld"], left["occluded"]), (1, 2))
        self.assertEqual(left["recovery"]["medianMs"], 100)
        with self.assertRaises(FileExistsError):
            b.example(self.paths[0].parent)

    def test_native_contract_and_raw_scores(self):
        self.pose.update(schema=b.NATIVE, checkpointStrict=True, configSha256="3"*64,
                         resolvedConfigSha256="4"*64, checkpointSha256="5"*64)
        report = self.score()
        self.assertEqual(report["checkpointSha256"], "5"*64)
        self.assertEqual(report["byJoint"]["LeftHand"]["pck"], .75)
        self.pose["checkpointStrict"] = False
        with self.assertRaisesRegex(ValueError, "model binding"):
            self.score()

    def test_missing_outside_low_confidence_and_large_error(self):
        self.labels["frames"][0]["joints"]["RightHand"] = "outside"
        self.pose["frames"][1]["keypoints"][10] = [640, 120]
        self.pose["frames"][2]["scores"][10] = .39
        self.pose["frames"][3]["keypoints"][10] = [55, 120]
        self.pose["frames"][4]["scores"][10] = .4
        self.pose["frames"][4]["keypoints"][10] = [280, 130]  # exactly .1 * 200
        right = self.score()["byJoint"]["RightHand"]
        self.assertEqual((right["outside"], right["visible"], right["correct"],
                          right["withheld"], right["missed"]), (1, 5, 2, 2, 3))

    def test_recovery_interrupted_then_immediate(self):
        self.labels["frames"][4]["joints"]["LeftHand"] = "occluded"
        recovery = self.score()["byJoint"]["LeftHand"]["recovery"]
        self.assertEqual(recovery, dict(reappearances=2, recovered=1, unrecovered=1,
                                        medianMs=0, worstMs=0))
        self.labels["frames"][4]["joints"]["LeftHand"] = "outside"
        recovery = self.score()["byJoint"]["LeftHand"]["recovery"]
        self.assertEqual((recovery["reappearances"], recovery["unrecovered"],
                          recovery["medianMs"]), (1, 1, None))

    def test_hidden_joint_not_a_perfect_score(self):
        for frame in self.labels["frames"]:
            frame["joints"]["LeftHand"] = "occluded"
        left = self.score()["byJoint"]["LeftHand"]
        self.assertIsNone(left["pck"])
        self.assertIsNone(left["meanErrorPx"])
        for frame in self.labels["frames"]:
            frame["joints"]["RightHand"] = "outside"
        with self.assertRaisesRegex(ValueError, "no visible"):
            self.score()

    def test_receipt_pairing(self):
        for obj, key, bad in ((self.labels, "sourceSha256", "a"*64),
                              (self.pose, "cameraId", "B"),
                              (self.labels["frames"][2], "frameSha256", "b"*64),
                              (self.pose["frames"][2], "index", 1),
                              (self.pose["frames"][2], "videoTimeS", .21),
                              (self.labels, "frames", self.labels["frames"][1:])):
            with self.subTest(key=key), patch.dict(obj, {key: bad}), self.assertRaises(ValueError):
                self.score()
        # Even a change in capture serialization invalidates both bindings.
        with self.paths[0].open("a") as stream:
            stream.write(" ")
        with self.assertRaisesRegex(ValueError, "capture binding"):
            self.score()

    def test_joint_and_threshold_validation(self):
        for obj, key, bad in (
                (self.labels["jointMap"], "LeftHand", 10),
                (self.labels["jointMap"], "LeftHand", 133),
                (self.labels["jointMap"], "LeftHand", False),
                (self.labels, "syntheticOnly", False),
                (self.labels, "singleSubject", 1),
                (self.labels, "minPoseScore", 0),
                (self.labels, "pckFraction", .21),
                (self.labels["frames"][0], "joints", {}),
                (self.labels["frames"][0], "personScalePx", 10000),
                (self.labels["frames"][0]["joints"], "LeftHand", [5, 480]),
                (self.labels["frames"][0]["joints"], "LeftHand", "unknown"),
                (self.pose["frames"][1], "keypoints", [[0, 0]]*132),
                (self.pose["frames"][1], "scores", [float("nan")]*133)):
            with self.subTest(key=key), patch.dict(obj, {key: bad}), self.assertRaises(ValueError):
                self.score()

    def test_json_budget_and_duplicate_keys(self):
        with patch.object(b, "MAX_JSON", 128), self.assertRaisesRegex(ValueError, "budget"):
            self.score()
        self.paths[0].write_text('{"x":1,"x":2}', encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "duplicate"):
            b.benchmark(*self.paths)

    def projected_capture(self):
        root = self.paths[0].parent
        motion_path, scene_path = root / "motion.json", root / "projection.json"
        motion = dict(schema="brainsnn.human-motion.v1", simulationOnly=True,
                      sourceSha256="2"*64, jointNames=["RightHand", "LeftHand"], rateHz=20,
                      jointsM=[[[.2+.05*i, .7, 2], [-1+.05*i, .9, 2]] for i in range(11)])
        motion_path.write_text(json.dumps(motion), encoding="utf-8")
        self.project_labels(motion_path)
        scene = dict(schema="brainsnn.human-projection.v1", simulationOnly=True, singleSubject=True,
                     sourceSha256=self.cap["sourceSha256"], motionSha256=b.read(motion_path)[1],
                     width=640, height=480, rateHz=20, motionStartFrame=0,
                     projectionPx=self.labels["projectionPx"], frames=[])
        for i in range(11):
            scene["frames"].append(dict(index=i, videoTimeS=i/20, personScalePx=200,
                                        joints=self.labels["frames"][i//2]["joints"]))
        for i, frame in enumerate(self.cap["frames"]):
            # Bytes check receipt pairing only. No image decoding or inference here.
            frame.update(file=f"{i:06d}.jpg", sourceIndex=2*i)
            (root / frame["file"]).write_bytes(f"authored {i}".encode())
        self.paths[0].write_text(json.dumps(self.cap), encoding="utf-8")
        self.pose["captureSha256"] = b.read(self.paths[0])[1]
        scene_path.write_text(json.dumps(scene), encoding="utf-8")
        return self.paths[0], scene_path, motion_path

    def test_bind_subsampled_render_to_capture_and_score(self):
        capture, projection, motion = self.projected_capture()
        output = capture.with_name("bound.json")
        binder.main([str(p) for p in (capture, projection, motion, output)])
        self.labels = b.read(output)[0]
        self.assertEqual(self.labels["projectionSha256"], b.read(projection)[1])
        self.assertEqual(self.labels["frames"][2]["joints"]["LeftHand"], "occluded")
        result = self.score(motion)
        self.assertEqual(result["overall"]["pck"], .9)
        self.assertEqual(result["byJoint"]["LeftHand"]["recovery"]["medianMs"], 100)

    def test_bind_refuses_unpaired_render(self):
        capture, projection, motion = self.projected_capture()
        original = b.read(projection)[0]
        for obj, key, bad in ((original, "sourceSha256", "a"*64),
                              (original, "motionSha256", "b"*64),
                              (original, "width", 320), (original, "rateHz", 5),
                              (original["frames"][2], "index", 0),
                              (original["frames"][2], "videoTimeS", .12),
                              (original["frames"][2], "joints", {"LeftHand": "occluded"})):
            with self.subTest(key=key), patch.dict(obj, {key: bad}), self.assertRaises(ValueError):
                projection.write_text(json.dumps(original), encoding="utf-8")
                binder.bind(capture, projection, motion)
        projection.write_text(json.dumps(original), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "threshold"):
            binder.bind(capture, projection, motion, fraction=.9)
        with patch.dict(self.cap["frames"][2], {"videoTimeS": .21}):
            capture.write_text(json.dumps(self.cap), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "sampling"):
                binder.bind(capture, projection, motion)
        capture.write_text(json.dumps(self.cap), encoding="utf-8")
        (capture.parent / "000001.jpg").write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError, "decoded frame"):
            binder.bind(capture, projection, motion)

    def test_breath_bridge_to_projection(self):
        try:
            import numpy as np
        except ImportError:
            self.skipTest("NumPy is needed for the separate motion bridge")
        if __package__:
            from . import world_human_bridge as bridge
        else:
            import world_human_bridge as bridge
        # Authored BREATH-shaped motion at 30 Hz, evaluated on the 10 Hz fixture.
        directory = self.paths[0].parent
        worlds = np.tile(np.eye(4), (17, 3, 1, 1))
        for i in range(16):
            worlds[i+1, 1, :3, 3] = [.2+i/30, .7, 2]
            worlds[i+1, 2, :3, 3] = [-1+i/30, .9, 2]
        np.savez(directory/"body.npz", worlds=worlds, names=["Hips", "RightHand", "LeftHand"],
                 clip_start=1, clip=np.arange(16), bind=np.array([[0., 0, 0], [0., 1.7, 0]]))
        path = directory/"motion.json"
        path.write_bytes(bridge.encode(bridge.breath(directory/"body.npz")))
        self.project_labels(path)
        self.assertEqual(self.score(path)["overall"]["pck"], .9)

    def project_labels(self, path):
        self.labels.update(motionSha256=b.read(path)[1], motionStartFrame=0,
                           projectionPx=[[200, 0, 200, 0], [0, -200, 200, 0], [0, 0, 1, 0]])
        for frame in self.labels["frames"]:
            for k, value in frame["joints"].items():
                if isinstance(value, list):
                    frame["joints"][k] = "visible"

    def test_fixed_camera_projection(self):
        motion = dict(schema="brainsnn.human-motion.v1", simulationOnly=True,
                      sourceSha256="2"*64, jointNames=["RightHand", "LeftHand"], rateHz=10,
                      jointsM=[[[.2+.1*i, .7, 2], [-1+.1*i, .9, 2]] for i in range(6)])
        path = self.paths[0].with_name("motion.json")
        path.write_text(json.dumps(motion), encoding="utf-8")
        self.project_labels(path)
        self.assertEqual(self.score(path)["overall"]["pck"], .9)
        self.assertAlmostEqual(self.score(path)["byJoint"]["RightHand"]["meanErrorPx"], 5)
        with self.assertRaisesRegex(ValueError, "motion file"):
            self.score()
        for obj, key, bad in ((self.labels, "motionStartFrame", 1),
                              (self.labels, "projectionPx", [[0]*4]*3),
                              (self.labels, "motionSha256", "f"*64),
                              (self.labels["frames"][0]["joints"], "LeftHand", "outside")):
            with self.subTest(key=key), patch.dict(obj, {key: bad}), self.assertRaises(ValueError):
                self.score(path)


if __name__ == "__main__":
    unittest.main()
