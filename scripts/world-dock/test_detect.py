"""Offline adapter tests. No model downloads or PyTorch imports."""
from importlib.util import find_spec
import json
from pathlib import Path
from shutil import which
import subprocess
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest

import detect


def config():
    return dict(
        viewId="camera-1", width=160, height=96, dock=dict(width=12, depth=8, bays=[]),
        controls=[[i % 3, i // 3, int(i == 4), 10*i, 6*i] for i in range(6)],
        tracks=[dict(id=kind + "-1", kind=kind, length=2, width=1, height=1,
                     model=[[i/20, i%2/4, 0] for i in range(n)]) for kind, n in detect.COUNTS.items()],
    )


class Prediction:
    def __init__(self, *labels):
        self.data = {"class_name": labels}
        self.xy = [[[20+i, 12+i] for i in range(15)] for _ in labels]
        self.keypoint_confidence = [[.8]*15 for _ in labels]
        self.visible = [[True]*15 for _ in labels]

    def __len__(self):
        return len(self.xy)


class AdapterTests(unittest.TestCase):
    def test_geometry_is_bounded_and_previous_provenance_dropped(self):
        raw = dict(config(), origin="authored", frames=[{"t": 10}], videoSha256="old")
        checked = detect.setup(raw)
        self.assertEqual(set(checked), {"width","height","tracks","viewId","controls","holdouts","dock"})
        raw["holdouts"] = raw["controls"][:1]
        self.assertRaises(ValueError, detect.setup, raw)
        for k, v in [("width", 4097), ("controls", []), ("tracks", raw["tracks"][:1]*2)]:
            self.assertRaises(ValueError, detect.setup, dict(config(), **{k: v}))

    def test_model_checks(self):
        tracks = config()["tracks"]
        for names, sizes in [(["person"], [17]), (["forklift", "pallet"], [7, 15]), (["pallet"], [7])]:
            model = SimpleNamespace(class_names=names, model_config=SimpleNamespace(num_keypoints_per_class=sizes))
            self.assertRaises(ValueError, detect.check_model, model, tracks)

    def test_filter_padding_and_interruptions(self):
        first = Prediction("pallet", "forklift")
        first.xy[0][2] = [float("nan"), 0]
        first.keypoint_confidence[0][3] = .01
        first.visible[0][4] = False
        model = SimpleNamespace(class_names=["forklift", "pallet"],
                                model_config=SimpleNamespace(num_keypoints_per_class=[15, 7]),
                                predict=lambda rgb, threshold: rgb)
        frames = [(0, first), (.1, Prediction("pallet", "forklift", "forklift")),
                  (.2, Prediction("forklift")), (.3, Prediction("forklift", "pallet"))]
        record = detect.collect(model, detect.setup(config()), frames, "a"*64, "b"*64)
        self.assertEqual(record["detector"]["sha256"], "b"*64)
        self.assertEqual(record["videoSha256"], "a"*64)
        self.assertEqual(record["schema"], "brainsnn.dock-observations.v1")
        samples = record["frames"]
        self.assertEqual([[o["id"] for o in s["observations"]] for s in samples],
                         [["forklift-1", "pallet-1"], ["pallet-1"], [], []])
        points = samples[0]["observations"][1]["keypoints"]
        self.assertEqual(len(points), 7)
        self.assertEqual(points[0], [20, 12, .8])
        self.assertEqual(points[2:5], [None, None, None])
        json.dumps(record, allow_nan=False)

    def test_pts_bounds_and_variable_spacing(self):
        def read(times, **kw):
            rows = [dict(width=160, height=96, pts_time=t) for t in times]
            return detect.frame_times(dict(streams=[kw], frames=rows), config(), 1)
        times = read([4, 4.25, 4.75])
        self.assertEqual(times, [0, .25, .75])
        for source in ([0], [0, 0], [0, -1], [0, 301], [0, .0001], [i/10 for i in range(1201)]):
            self.assertRaises(ValueError, read, source)
        self.assertRaises(ValueError, read, [0, 1], side_data_list=[dict(rotation=90)])

    @unittest.skipUnless(which("node"), "Needs Node for the World import check")
    def test_bridge_to_dock_analyzer(self):
        world = Path(__file__).resolve().parents[2]/"brainsnn-r3f-app/public/world"
        js = """import {dockExample} from './dock-example.mjs';
                const input = dockExample();
                input.frames = input.frames.slice(0, 4);
                console.log(JSON.stringify(input));"""
        raw = json.loads(subprocess.check_output(["node", "--input-type=module", "-e", js], cwd=world))
        frames = []
        for row in raw["frames"]:
            result = Prediction("forklift", "pallet")
            for i, obs in enumerate(row["observations"]):
                for j, point in enumerate(obs["keypoints"]):
                    if point is None:
                        result.visible[i][j] = False
                    else:
                        result.xy[i][j] = point[:2]
            frames.append((row["t"], result))
        model = SimpleNamespace(class_names=["forklift", "pallet"],
                                model_config=SimpleNamespace(num_keypoints_per_class=[15, 7]),
                                predict=lambda rgb, threshold: rgb)
        record = detect.collect(model, detect.setup(raw), frames, "a"*64, "b"*64)
        js = """import {analyzeDock} from './dock-analysis.mjs';
                import {readFileSync} from 'node:fs';
                const result = analyzeDock(JSON.parse(readFileSync(0, 'utf8')));
                console.log(JSON.stringify(result.results.map(t => t.accepted)));"""
        out = subprocess.check_output(["node", "--input-type=module", "-e", js], cwd=world,
                                      input=json.dumps(record).encode())
        self.assertEqual(json.loads(out), [4, 4])

    @unittest.skipUnless(which("ffmpeg") and which("ffprobe") and find_spec("numpy"), "Needs FFmpeg and NumPy")
    def test_decode_real_mp4(self):
        with TemporaryDirectory() as directory:
            path = Path(directory)/"dock.mp4"
            subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i",
                            "testsrc2=size=160x96:duration=1:rate=10", "-c:v", "mpeg4", str(path)], check=True)
            frames = list(detect.decode(path, config(), 3))
            self.assertEqual([t for t, _ in frames], [0, .3, .6, .9])
            self.assertTrue(all(rgb.shape == (96, 160, 3) for _, rgb in frames))
            self.assertNotEqual(frames[0][1].tobytes(), frames[-1][1].tobytes())
            self.assertRaises(ValueError, list, detect.decode(path, dict(config(), width=200), 1))


if __name__ == "__main__":
    unittest.main()
