"""Offline synthetic contract tests. No upstream solver, renderer or data."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import numpy as np

import world_human_bridge as bridge


# A miniature simulated SCORE crossing. Markers are in the actor's clip frame.
JOINTS = {
    "Hips": (0, .98, 0), "Head": (0, 1.65, 0), "LeftArm": (.21, 1.41, 0),
    "LeftForeArm": (.22, 1.15, .01), "LeftHand": (.22, .89, .03), "LeftUpLeg": (.1, .94, 0),
    "LeftLeg": (.1, .52, .01), "LeftFoot": (.1, .07, -.01),
}
JOINTS.update({k.replace("Left", "Right"): (-x, y, z) for k, (x, y, z) in JOINTS.items()
               if k.startswith("Left")})


def crossing(folder):
    body = {"segments": {n: n for n in JOINTS}, "mass": {"height": 1.74}, "muscles": 2}
    scene = folder / "sim_bodies.json"
    scene.write_bytes(bridge.encode({"rate": 30, "bodies": {"walker": body}}))
    frames = []
    for i in range(31):
        stride = np.sin(2 * np.pi * i / 30)
        poses = []
        for name, (x, y, z) in JOINTS.items():
            swing = (-0.24 if name.endswith("Hand") else 0.28 if name.endswith("Foot") else 0)
            poses.append([x, y, z + .04 * i + np.sign(x) * swing * stride, 0, 0, 0, 1])
        frames.append({"poses": poses, "activations": [.1, .3]})
    measures = folder / "walker.json"
    measures.write_bytes(bridge.encode(frames))
    return scene, measures


def rig_file(folder):
    # Only exercises shape and FK, not an anatomically valid solver mesh.
    names = ["Root", *JOINTS, "HeadEnd", "LeftToeEnd", "RightToeEnd",
             "Spine", "Spine1", "Spine2", "Neck", "Neck1", "LeftShoulder",
             "RightShoulder", "LeftToeBase", "RightToeBase"]
    bind = np.repeat(np.eye(4)[None], 27, axis=0)
    local = np.repeat(bind[None], 31, axis=0)
    local[:, 0, 0, 3] = 0.5
    local[:, 1, 2, 3] = np.arange(31) * 0.04
    path = folder / "rig.npz"
    np.savez(path, names=names, parents=[-1] + list(range(26)), bind=bind,
             points=[[0., 0, 0], [0, 1.75, 0], [1, 0, 0]], faces=[[0, 1, 2]],
             weights=np.eye(3, 27), clip_walking=local)
    return path


class BridgeTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)

    def test_score_crossing_cli(self):
        scene, measures = crossing(self.folder)
        out = self.folder / "motion.json"
        args = [sys.executable, bridge.__file__, "score", "--scene", scene, "--measures", measures,
                "--actor", "walker", "--out", out]
        subprocess.run(args, check=True)
        clip = json.loads(out.read_text())
        self.assertEqual(clip, bridge.score(scene, "walker", measures))
        self.assertEqual(clip["schema"], "brainsnn.human-motion.v1")
        self.assertEqual(clip["speedMps"], 1.2)
        self.assertEqual(clip["pathM"][-1], [0, 1.2])
        self.assertEqual(clip["jointsM"][0][1], [0, 1.65, 0])
        self.assertEqual(clip["durationS"], 1)
        self.assertEqual(clip["motor"], dict(experimental=True, meanActivation=.2, peakActivation=.3))
        self.assertTrue(clip["simulationOnly"])
        self.assertFalse(clip["solverVerified"])
        self.assertEqual(clip["inputSha256"]["measures"], hashlib.sha256(measures.read_bytes()).hexdigest())
        self.assertNotEqual(subprocess.run(args, capture_output=True).returncode, 0)
        self.assertEqual(json.loads(out.read_text()), clip)

    def test_fit_preserves_path_and_drops_forces_and_identifiers(self):
        scene, measures = crossing(self.folder)
        base = bridge.score(scene, "walker", measures)
        clip = self.folder / "crossing.json"
        clip.write_bytes(bridge.encode(dict(base, authoredExample=True)))
        profile = self.folder / "profile.json"
        for source, data in [("SCORE", {"body": {"height_m": 1.58}}), ("BREATH", {"height_m": 1.58})]:
            profile.write_bytes(bridge.encode(dict(data, name="private", garments=[{"name": "coat"}])))
            result = bridge.fit(clip, profile)
            self.assertTrue(result["authoredExample"])
            self.assertIsNone(result["motor"])
            self.assertEqual(result["profile"]["source"], source)
            self.assertEqual(result["profile"]["garments"], ["coat"])
            self.assertEqual(result["pathM"], base["pathM"])
            self.assertEqual(result["heightM"], 1.58)
            self.assertAlmostEqual(result["jointsM"][0][0][1], .98 * 1.58 / 1.74, places=5)
            self.assertNotIn("private", json.dumps(result))
        profile.write_bytes(bridge.encode(dict(height_m=1.8, garments=[{"name": "../path"}])))
        with self.assertRaisesRegex(ValueError, "garment"):
            bridge.fit(clip, profile)

    def test_bad_measurements(self):
        scene, measures = crossing(self.folder)
        frames = json.loads(measures.read_text())
        for bad in [1.1, -.1, float("nan"), True, "0.2"]:
            frames[0]["activations"][0] = bad
            measures.write_text(json.dumps(frames))
            with self.assertRaises(ValueError):
                bridge.score(scene, "walker", measures)
        frames[0]["activations"][0] = 0
        frames[0]["poses"][0][-1] = 3
        measures.write_text(json.dumps(frames))
        with self.assertRaisesRegex(ValueError, "quaternions"):
            bridge.score(scene, "walker", measures)

    def test_breath_lead_in_and_in_place_walk(self):
        path = self.folder / "body.npz"
        worlds = np.tile(np.eye(4), (92, len(JOINTS), 1, 1))
        worlds[61:, :, :3, 3] = list(JOINTS.values())
        np.savez_compressed(path, clip_start=61, clip=["walking"] * 31, worlds=worlds,
                            names=list(JOINTS), bind=[[0., 0, 0], [0., 1.74, 0]])
        clip = bridge.breath(path)
        self.assertIsNone(clip["motor"])
        self.assertIsNone(clip["speedMps"])
        self.assertEqual(clip["heightM"], 1.74)
        self.assertEqual(len(clip["jointsM"]), 31)
        self.assertEqual(clip["jointsM"][0][0][1], .98)

    def test_reject_pickled_arrays(self):
        bad = self.folder / "bad.npz"
        np.savez(bad, worlds=np.array([{"bad": True}], dtype=object))
        with self.assertRaisesRegex(ValueError, "type"):
            bridge.breath(bad)

    def test_prepare_and_import_motor(self):
        out = self.folder / "prepared"
        bridge.prepare(rig_file(self.folder), "walking", 70, out)
        job = json.loads((out / "job.json").read_text())
        self.assertEqual(job["body"], "commercial")
        with np.load(out / "targets.npz", allow_pickle=False) as data:
            self.assertEqual(data["world"].shape, (31, 23, 4, 4))
            self.assertEqual(data["world"][1, 1, 2, 3], .04)
            self.assertEqual(data["world"][1, 1, 0, 3], .5)
            self.assertEqual(data["ground"].shape, (2, 3, 3))
        result = out / "out.json"
        actor = {"rides": {n: n for n in job["people"][0]["segments"]}, "muscles": ["a", "b"],
                 "frames": [{"activations": [.6, .9]}] * 31}
        run = {"rate": 30, "people": {job["people"][0]["name"]: actor}}
        result.write_bytes(bridge.encode(run))
        clip = bridge.motor(out, result)
        self.assertEqual(clip["speedMps"], 1.2)
        self.assertEqual(clip["motor"]["meanActivation"], .75)
        self.assertEqual(clip["jointsM"][0][0][0], .5)
        self.assertEqual(clip["pathM"][0], [0, 0])
        # An otherwise compatible result from another mass must not attach.
        other = self.folder / "alternative"
        bridge.prepare(self.folder / "rig.npz", "walking", 74, other)
        with self.assertRaisesRegex(ValueError, "actor"):
            bridge.motor(other, result)
        actor["frames"].pop()
        result.write_bytes(bridge.encode(run))
        with self.assertRaisesRegex(ValueError, "timeline"):
            bridge.motor(out, result)
        (out / "job.json").write_text(json.dumps(job, indent=2))
        with self.assertRaisesRegex(ValueError, "changed"):
            bridge.motor(out, result)


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--example":
        with tempfile.TemporaryDirectory() as root:
            scene, measures = crossing(Path(root))
            with Path(sys.argv[2]).open("xb") as stream:
                stream.write(bridge.encode(dict(bridge.score(scene, "walker", measures), authoredExample=True)))
    else:
        unittest.main()
