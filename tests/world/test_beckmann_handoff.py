"""Local artifact retention and timeline interoperability contracts."""

import hashlib
import importlib.util
import json
from pathlib import Path
import struct
import subprocess
import tempfile
import unittest
from zipfile import ZipFile
import zlib


ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location("beckmann_handoff", ROOT / "scripts/world-beckmann/pack_generated_asset.py")
BRIDGE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(BRIDGE)


def chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


def authored_png(side=256):
    header = struct.pack(">IIBBBBB", side, side, 8, 2, 0, 0, 0)
    pixels = zlib.compress((b"\0" + b"\x22\x99\xaa" * side) * side)
    return BRIDGE.PNG + chunk(b"IHDR", header) + chunk(b"IDAT", pixels) + chunk(b"IEND", b"")


class BeckmannHandoffTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.input = Path(folder.name) / "000.png"
        self.output = Path(folder.name) / "scenario.zip"
        self.content = authored_png()
        self.input.write_bytes(self.content)

    def package(self, **changes):
        options = {"model": "b", "seed": 37, "site": "Test site", "zone": "Loading bay",
                   "generated_at": "2026-12-03T14:00:00Z", "available_at": "2026-12-03T14:20:00Z"}
        return BRIDGE.package_asset(self.input, self.output, **{**options, **changes})

    def test_exact_asset_reopens_as_simulated_unknown_in_workbench(self):
        result = self.package()
        with ZipFile(self.output) as archive:
            self.assertEqual(set(archive.namelist()), {"generated.png", "generation-receipt.json", "site-timeline.json"})
            self.assertEqual(archive.read("generated.png"), self.content)
            self.assertEqual(json.loads(archive.read("generation-receipt.json")), result)
            timeline = archive.read("site-timeline.json")
        self.assertEqual(result["asset"]["sha256"], hashlib.sha256(self.content).hexdigest())
        self.assertFalse(result["inferenceExecutedByBrainSNN"])
        self.assertFalse(result["generationIndependentlyVerified"])
        program = """
import {readFileSync} from 'node:fs';
import {normalizeTimeline, snapshotAt} from './brainsnn-r3f-app/public/world/site-timeline.mjs';
const history = normalizeTimeline(JSON.parse(readFileSync(0, 'utf8')));
const before = snapshotAt(history, '2026-12-03T14:19:59Z');
const after = snapshotAt(history, '2026-12-03T14:20:00Z');
if (before.records.length !== 0 || after.records.length !== 1) process.exit(1);
const {kind, state, asset} = after.records[0];
process.stdout.write(JSON.stringify({kind, state, asset}));
"""
        actual = subprocess.run(["node", "--input-type=module", "-e", program], input=timeline, cwd=ROOT,
                                capture_output=True, timeout=10, check=True)
        self.assertEqual(json.loads(actual.stdout), {"kind": "simulated", "state": "unknown", "asset": result["asset"]})

    def test_package_never_overwrites(self):
        self.output.write_bytes(b"existing")
        with self.assertRaises(FileExistsError):
            self.package()
        self.assertEqual(self.output.read_bytes(), b"existing")

    def test_bad_png_shape_or_crc_is_rejected_before_export(self):
        self.input.write_bytes(authored_png(128))
        with self.assertRaisesRegex(ValueError, "256"):
            self.package()
        self.input.write_bytes(self.content[:-1] + bytes([self.content[-1] ^ 1]))
        with self.assertRaisesRegex(ValueError, "checksum"):
            self.package()
        self.assertFalse(self.output.exists())

    def test_bad_time_or_model_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "precede"):
            self.package(available_at="2026-12-03T13:00:00Z")
        with self.assertRaisesRegex(ValueError, "UTC"):
            self.package(generated_at="2026-12-03T14:00:00-05:00")
        with self.assertRaisesRegex(ValueError, "model"):
            self.package(model="bridge")
        self.assertFalse(self.output.exists())


if __name__ == "__main__":
    unittest.main()
