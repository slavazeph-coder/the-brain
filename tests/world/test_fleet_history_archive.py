"""Run from the repository root with unittest discovery."""
from io import BytesIO
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from scripts.fleet_history import archive


META = dict(schema="brainsnn.fleet-history.v1", source="authored", sourceId="demo", site="West",
            floor="L1", timeZone="America/Toronto", cellM=1, maxGapS=5, units="m",
            layouts=[dict(id=name, zones=[dict(id="A", x=-1, z=0, w=5, d=2)]) for name in ("a", "b")])
START = "2026-12-14T14:00:00Z"
STOP = "2026-12-14T14:01:00Z"
IDENTITY = ("West", "L1", "demo")


def point(time=START, x=0, layout="a", **extra):
    return dict(time=time, x=x, z=1, layout=layout, robot="R1", **extra)


class TestArchive(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "fleet.sqlite"

    def load(self, *rows, **overrides):
        lines = [json.dumps(META | overrides)] + [json.dumps(p) for p in rows]
        return archive.ingest(self.path, BytesIO("\n".join(lines).encode()))

    def read(self, start=START, stop=STOP, **opts):
        return archive.query(self.path, IDENTITY, start, stop, **opts)

    def test_index_with_exact_spatial_and_temporal_boundaries(self):
        # Float32 R-tree candidates include two adjacent values on either side of the box.
        for meta in (dict(site="East"), dict(floor="L2"), dict(sourceId="other"), {}):
            self.load(point(x=-0.1), point("2026-12-14T14:00:00.001Z", x=-0.1000000001),
                      point("2026-12-14T14:00:00.002Z", x=0.1),
                      point("2026-12-14T14:00:00.003Z", layout="b"),
                      point("2026-12-14T14:00:00.004Z", x=0.0999999999), point(STOP), **meta)
        opts = dict(layout="a", box=(-0.1, 1, 0.1, 2))
        result = self.read(explain=True, **opts)
        self.assertEqual(result["samples"], 2)
        self.assertIn("VIRTUAL TABLE INDEX", " ".join(result["plan"]))
        self.assertEqual(self.read(stop="2026-12-14T14:00:00.004Z", **opts)["samples"], 1)
        self.assertEqual(self.read(start="2026-12-14T14:00:00.001Z", **opts)["samples"], 1)
        self.assertEqual(len(self.read()["samples"]), 5)

    def test_replay_and_conflicts_roll_back_data_and_index(self):
        self.assertEqual(self.load(point()), 1)
        self.assertEqual(self.load(point("2026-12-14T09:00:00-05:00", state="unknown")), 0)
        for conflict in (point(layout="b"), point(x=1), point(state="moving")):
            with self.assertRaisesRegex(ValueError, "Line 4: Conflicting"):
                self.load(point(), point("2026-12-14T14:00:01Z"), conflict)
        with self.assertRaisesRegex(ValueError, "metadata changed"):
            self.load(point(), source="recorded")
        self.assertEqual(self.read(layout="a", box=(-1, 0, 5, 2))["samples"], 1)
        self.assertEqual(len(self.read()["samples"]), 1)

    def test_invalid_inputs(self):
        for row in (point("2026-02-29T14:00:00Z"), point("2026-12-14T14:00:00"),
                    point("2026-12-14T14:00:00+01:61"), point("2026-12-14T14:00:00.0001Z"),
                    point(x=float("nan")), point(state=True), point(x=True), point(layout="c"),
                    point(x=1_000_001), point(bad=True), point(state="x" * 5000)):
            with self.subTest(row=row), self.assertRaisesRegex(ValueError, "Line 2"):
                self.load(row)
        for changes in (dict(units="cm"), dict(source="unknown"), dict(cellM=0), dict(samples=[])):
            with self.assertRaises(ValueError):
                self.load(point(), **changes)
        with self.assertRaises(ValueError):
            self.load()
        with self.assertRaises(ValueError):
            self.read()

    def test_layout_metadata(self):
        polygon = dict(id="Dock", polygon=[[0, 0], [1, 0], [1, 1]])
        charger = dict(id="C", x=0, z=1)
        for bad in (dict(id="a", zones=[polygon, polygon]), dict(id="a", zones=[]),
                    dict(id="a", zones=[polygon], chargers=[charger | {"x": True}]),
                    dict(id="a", zones=[dict(id="Dock", x=0, z=0, w=-1, d=1)])):
            with self.assertRaises(ValueError):
                self.load(point(), layouts=[bad])
        layouts = [dict(id="a", zones=[polygon], chargers=[charger])]
        self.load(point(), layouts=layouts)
        self.assertEqual(self.read()["layouts"], layouts)

    def test_export_never_truncates(self):
        self.load(point(state="waiting"), point("2026-12-14T14:00:01Z"))
        size = len(archive.compact(self.read()).encode()) + 1
        with patch.object(archive, "MAX_BYTES", size):
            self.assertEqual(len(self.read()["samples"]), 2)
        with patch.object(archive, "MAX_BYTES", size - 1), self.assertRaisesRegex(ValueError, "Browser limit"):
            self.read()
        with patch.object(archive, "MAX_SAMPLES", 1), self.assertRaisesRegex(ValueError, "Browser limit"):
            self.read()
        with self.assertRaises(ValueError):
            self.read(layout="a")
        with self.assertRaises(ValueError):
            self.read(stop=START)
        with self.assertRaises(ValueError):
            self.read(start="2026-12-14T14:00:02Z")

    @unittest.skipUnless(shutil.which("node"), "Node needed to test browser module")
    def test_browser_round_trip_preserves_layout_breaks(self):
        self.load(point("2026-12-14T14:00:02Z", x=3), point(state="waiting"),
                  point("2026-12-14T09:00:01-05:00", layout="b"))
        bundle = self.read()
        self.assertEqual([row["layout"] for row in bundle["samples"]], ["a", "b", "a"])
        result = subprocess.run(["node", "--input-type=module", "-e", """
            import {analyzeFleetHistory} from './brainsnn-r3f-app/public/world/fleet-history.mjs';
            import {readFileSync} from 'node:fs';
            console.log(JSON.stringify(analyzeFleetHistory(JSON.parse(readFileSync(0,'utf8')))));
        """], cwd=Path(__file__).resolve().parents[2], input=archive.compact(bundle),
                                capture_output=True, text=True, check=True)
        report = json.loads(result.stdout)
        self.assertEqual(report["indexStats"]["layoutChanges"], 2)
        self.assertEqual(report["summary"]["distanceM"], 0)
        self.assertEqual(report["summary"]["waitingS"], 0)
