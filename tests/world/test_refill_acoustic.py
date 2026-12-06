"""Synthetic fixtures check decoder behaviour. These have no physical ground truth."""
import array
import contextlib
import importlib.util
import io
import json
import math
from pathlib import Path
import random
import subprocess
import sys
import tempfile
import unittest
import wave
from xml.etree import ElementTree as ET

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts/world-refill/acoustic_tag.py"
spec = importlib.util.spec_from_file_location("acoustic_tag", SCRIPT)
tag = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tag)


def record(path, gaps, speed=70, extra=None, noise=80):
    rng = random.Random(5)
    rate = 16000
    times = [.1] if gaps is not None else []
    for gap in gaps or []:
        times.append(times[-1] + gap / speed)
    if extra is not None:
        times.append(extra)
    length = max(times, default=.3) + .1
    data = array.array("h", [rng.randint(-noise, noise) for _ in range(int(length * rate))])
    for t in times:
        for n in range(65):
            peak = 12000 * math.sin(2 * math.pi * .15 * n) * math.exp(-n / 20)
            data[round(t * rate) + n] += int(peak)
    if sys.byteorder == "big":
        data.byteswap()
    with wave.open(str(path), "wb") as wav:
        wav.setparams((1, 2, rate, 0, "NONE", "not compressed"))
        wav.writeframes(data.tobytes())


class AcousticTagTest(unittest.TestCase):
    def setUp(self):
        self.scratch = tempfile.TemporaryDirectory()
        self.addCleanup(self.scratch.cleanup)
        self.path = Path(self.scratch.name) / "swipe.wav"

    def test_three_unequally_spaced_codes_at_multiple_speeds_with_noise(self):
        for code in tag.CODES:
            for speed in [32, 70, 115]:
                with self.subTest(code=code, speed=speed):
                    record(self.path, tag.gaps_for(code), speed, noise=180)
                    self.assertEqual(tag.decode(self.path)[0], code)

    def test_small_individual_speed_variation(self):
        record(self.path, [g * (1.08 if i % 2 else .91) for i, g in enumerate(tag.gaps_for("B"))])
        self.assertEqual(tag.decode(self.path)[0], "B")

    def test_reject_blank_reverse_incomplete_extra_distorted_and_out_of_range(self):
        gaps = tag.gaps_for("A")
        for sequence, speed, extra in [(None, 60, None), (gaps[::-1], 60, None),
                                       (gaps[:-1], 60, None), (gaps, 60, .05),
                                       ([4.5] * 8, 60, None), (gaps, 25, None),
                                       (gaps, 140, None)]:
            with self.subTest(sequence=sequence, speed=speed, extra=extra):
                record(self.path, sequence, speed, extra)
                self.assertIsNone(tag.decode(self.path)[0])

    def test_evidence_retains_observation_bay_even_when_decoded_tag_differs(self):
        record(self.path, tag.gaps_for("C"))
        args = ["decode", str(self.path), "--id", "attempt01", "--at-ms", "47000", "--bay", "bay-2"]
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
            tag.main(args)
        row = json.loads(out.getvalue())
        self.assertEqual(row["value"]["tag"], "bay-3")
        self.assertEqual((row["bay"], row["atMs"], row["source"]), ("bay-2", 47000, "dock"))
        record(self.path, None)
        with contextlib.redirect_stdout(out := io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            tag.main(args)
        self.assertEqual(json.loads(out.getvalue())["value"]["tag"], "")

    def test_invalid_recording_yields_no_measurement(self):
        self.path.write_bytes(b"not a wav")
        res = subprocess.run([sys.executable, str(SCRIPT), "decode", str(self.path),
                              "--bay", "bay-1", "--at-ms", "128", "--id", "s1"],
                             capture_output=True, text=True)
        self.assertNotEqual(res.returncode, 0)
        self.assertFalse(res.stdout)

    def test_template_has_physical_scale_and_nine_notches_or_blank(self):
        for code in [*tag.CODES, "blank"]:
            root = ET.fromstring(tag.layout(code, "svg"))
            self.assertEqual(root.get("width"), "48mm")
            rects = [r for r in root if r.tag.endswith("rect")]
            expected = 0 if code == "blank" else 9
            self.assertEqual(len(rects) - 1, expected)
            self.assertEqual(tag.layout(code, "scad").count("translate"), expected)
            if code != "blank":
                self.assertEqual(tag.notch_centers(code)[-1], 42)


if __name__ == "__main__":
    unittest.main()
