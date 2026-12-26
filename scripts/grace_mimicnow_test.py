"""Synthetic MimicNow-format results only. No motion capture, weights or simulator."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import grace_mimicnow as bridge


def encode(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":")).encode()


def synthetic_evaluation():
    complete = dict(full_reference_steps=200, survived_steps=200, failed=False,
                    first_failure_seconds=None, max_termination_margin=.81,
                    body_position_rmse_m=.025, norm_return=.88)
    failed = dict(complete, failed=True, first_failure_seconds=1.5, survived_steps=75,
                  max_termination_margin=1.1, norm_return=.12)
    return dict(checkpoint_sha256="d" * 64, evaluated_clips=2, n_failed=1,
                failed=["back"], per_clip_precise={"out": complete, "back": failed},
                checkpoint_path="/do/not/export/model.pt", motion_dir="/do/not/export")


class TimingTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.trial = Path(folder.name) / "trial.json"
        self.evaluation = Path(folder.name) / "eval.json"
        self.output = Path(folder.name) / "review.json"
        self.evaluation.write_bytes(encode(synthetic_evaluation()))
        self.ev = dict(task="linen", source="video", reviewed=True, sha256="c" * 64,
                       durationSec=10, startSec=1, handoffSec=4, endSec=9, phases=[
                           dict(kind="motion", startSec=0, endSec=3),
                           dict(kind="pause", startSec=3, endSec=5),
                           dict(kind="motion", startSec=5, endSec=10)])
        self.write_trial()

    def write_trial(self, **patch):
        trial = dict(schema="brainsnn.grace.task-trial.v1", principal="Grace",
                     planId="replay_" + "a" * 64, receiptId="campaign_" + "b" * 32,
                     simulationOnly=True, hardwareCommands=False, executionAllowed=False,
                     physicalValidated=False, approval="fresh-review-required", evidence=self.ev)
        trial.update(patch)
        trial["id"] = "task_" + hashlib.sha256(encode(trial)).hexdigest()
        self.trial.write_bytes(encode(trial))

    def run_compare(self):
        return bridge.compare(self.trial, self.evaluation, "out", "back")

    def test_end_to_end_grace_export_with_fractional_time(self):
        program = """
            import { readFileSync } from 'node:fs';
            import { runGrace } from './brainsnn-r3f-app/public/connect/replay/grace.mjs';
            import { compareTaskTrials } from './brainsnn-r3f-app/public/connect/replay/task-trials.mjs';
            const clip = JSON.parse(readFileSync(0, 'utf8'));
            clip.handoffSec = 4.125;
            process.stdout.write(JSON.stringify(compareTaskTrials(runGrace(), clip)));
        """
        exported = subprocess.check_output(["node", "--input-type=module", "-e", program],
                                           input=encode(self.ev), cwd=bridge.ROOT)
        self.trial.write_bytes(exported)
        comparison = self.run_compare()
        self.assertEqual(comparison["trialId"], json.loads(exported)["id"])
        self.assertEqual(comparison["legs"][1]["reviewVideoAtSec"], 5.625)

    def test_cli_timestamps_failure_and_scope(self):
        args = [sys.executable, bridge.__file__, "--trial", self.trial, "--evaluation", self.evaluation,
                "--outbound", "out", "--return-clip", "back", "--out", self.output]
        subprocess.run(args, check=True)
        result = json.loads(self.output.read_bytes())
        self.assertEqual(self.run_compare(), result)
        self.assertEqual(result["inputSha256"]["evaluation"], hashlib.sha256(self.evaluation.read_bytes()).hexdigest())
        self.assertFalse(result["executionAllowed"] or result["taskValidated"] or result["hardwareCommands"])
        self.assertTrue(result["simulationOnly"])
        self.assertNotIn("/do/not/export", self.output.read_text())
        self.assertEqual(result["retestFirst"], ["return", "outbound"])
        out, back = result["legs"]
        self.assertEqual(out["visibleMotionSec"], 2)
        self.assertEqual(out["findings"], ["near-termination", "exceeds-window"])
        self.assertEqual(out["nominalSpareSec"], -1)
        self.assertEqual(back["visibleMotionSec"], 4)
        self.assertEqual(back["reviewVideoAtSec"], 5.5)
        self.assertEqual(back["findings"], ["tracking-failed"])
        self.assertNotEqual(subprocess.run(args, capture_output=True).returncode, 0)
        self.assertEqual(json.loads(self.output.read_bytes()), result)

    def test_no_failure_mapping_outside_cropped_window(self):
        self.ev["endSec"] = 5
        self.write_trial()
        back = self.run_compare()["legs"][1]
        self.assertIsNone(back["reviewVideoAtSec"])
        self.assertIn("no-visible-motion", back["findings"])

    def test_stale_invalid_or_unauthorized_inputs(self):
        self.trial.write_bytes(self.trial.read_bytes().replace(b'"linen"', b'"towels"'))
        with self.assertRaisesRegex(ValueError, "digest"):
            self.run_compare()
        for patch in (dict(hardwareCommands=True), dict(principal="Other"), dict(simulationOnly=False),
                      dict(evidence=dict(self.ev, reviewed=False)), dict(evidence=dict(self.ev, source="sample")),
                      dict(evidence=dict(self.ev, handoffSec=9)), dict(evidence=dict(self.ev, sha256=None)),
                      dict(evidence=dict(self.ev, phases=self.ev["phases"][1:]))):
            self.write_trial(**patch)
            with self.assertRaises(ValueError):
                self.run_compare()

    def test_malformed_inventories_and_missing_references(self):
        with self.assertRaisesRegex(ValueError, "Missing selected"):
            bridge.compare(self.trial, self.evaluation, "unknown", "back")
        for patch in (dict(n_failed=0), dict(failed=["out"]), dict(failed=[]),
                      dict(evaluated_clips=1), dict(checkpoint_sha256=None)):
            with self.assertRaises(ValueError):
                bridge.evaluation_rows(dict(synthetic_evaluation(), **patch))
        for patch in (dict(failed=1), dict(first_failure_seconds=1.4), dict(survived_steps=-1),
                      dict(max_termination_margin=.77), dict(body_position_rmse_m=True)):
            payload = synthetic_evaluation()
            payload["per_clip_precise"]["back"].update(patch)
            with self.assertRaises(ValueError):
                bridge.evaluation_rows(payload)

    def test_reject_duplicate_or_nonfinite_json(self):
        for raw in (b'{"failed":[],"failed":[]}', b'{"x":NaN}', b'{"x":1e500}'):
            self.evaluation.write_bytes(raw)
            with self.assertRaises(ValueError):
                self.run_compare()


if __name__ == "__main__":
    unittest.main()
