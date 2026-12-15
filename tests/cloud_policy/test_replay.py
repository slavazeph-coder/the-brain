import copy
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from robotics.cloud_policy.examples import recovery_fixture
from robotics.cloud_policy.replay import replay

ROOT = Path(__file__).resolve().parents[2]


class ReplayTests(unittest.TestCase):
    def test_actual_replay_recovers_twice_then_escalates_without_network(self):
        with patch("socket.socket", side_effect=AssertionError("No network in replay")):
            result = replay(recovery_fixture())
        self.assertTrue(result["expected_outcomes_matched"])
        self.assertEqual((result["automatic_recoveries"], result["final_state"], result["candidate_count"]),
                         (2, "human_required", 6))
        emitted = [row["decision"]["values"] for row in result["trace"]
                   if row.get("decision", {}).get("kind") == "candidate"]
        self.assertEqual(emitted, [(v, v) for v in (.01, .02, .03, .04, .05, .06)])
        self.assertFalse(result["runtime"]["physicalRobot"])
        self.assertFalse(result["runtime"]["modelInferenceExecuted"])
        self.assertFalse(result["runtime"]["hardwareCommandsAllowed"])

    def test_failed_recovery_attempt_is_not_reported_as_a_success(self):
        fixture = recovery_fixture()
        first = next(index for index, event in enumerate(fixture["events"]) if event["operation"] == "recover")
        fixture["events"] = fixture["events"][:first + 1]
        attempt = fixture["events"][-1]
        attempt["payload"]["heartbeat"]["drive_guard_ok"] = False
        attempt.update(expected_error="local-guard-denied", expected_state="human_required")
        result = replay(fixture)
        self.assertTrue(result["expected_outcomes_matched"])
        self.assertEqual(result["automatic_recovery_attempts"], 1)
        self.assertEqual(result["automatic_recoveries"], 0)

    def test_replay_is_reproducible_and_failed_expectations_stay_failed(self):
        fixture = recovery_fixture()
        self.assertEqual(replay(fixture), replay(copy.deepcopy(fixture)))
        fixture["events"][-1]["expected_state"] = "active"
        result = replay(fixture)
        self.assertFalse(result["expected_outcomes_matched"])
        self.assertEqual(result["final_state"], "human_required")

    def test_real_claims_unknown_operations_and_time_reversal_are_rejected(self):
        mutations = [lambda x: x.update(origin="physical"),
                     lambda x: x["events"][0].update(operation="start_inference"),
                     lambda x: x["events"][-1].update(at_us=0)]
        for mutate in mutations:
            fixture = recovery_fixture(); mutate(fixture)
            with self.assertRaises(ValueError): replay(fixture)

    def test_cli_writes_exact_input_and_report_then_refuses_overwrite(self):
        with tempfile.TemporaryDirectory() as directory:
            destination = Path(directory) / "replay"
            command = [sys.executable, "-m", "robotics.cloud_policy", "replay", "--output", str(destination)]
            first = subprocess.run(command, cwd=ROOT, capture_output=True, text=True)
            self.assertEqual(first.returncode, 0, first.stderr)
            report = json.loads(first.stdout)
            self.assertEqual(json.loads((destination / "receipt.json").read_text()), report)
            self.assertEqual(json.loads((destination / "input.json").read_text()), json.loads(json.dumps(recovery_fixture())))
            before = (destination / "receipt.json").read_bytes()
            repeated = subprocess.run(command, cwd=ROOT, capture_output=True, text=True)
            self.assertEqual(repeated.returncode, 2)
            self.assertEqual((destination / "receipt.json").read_bytes(), before)

    def test_cli_returns_failure_for_unexpected_outcomes_and_invalid_json(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "input.json"
            fixture = recovery_fixture()
            fixture["events"][-1]["expected_state"] = "active"
            path.write_text(json.dumps(fixture))
            command = [sys.executable, "-m", "robotics.cloud_policy", "replay", "--input", str(path)]
            failed = subprocess.run(command, cwd=ROOT, capture_output=True, text=True)
            self.assertEqual(failed.returncode, 1, failed.stderr)
            self.assertFalse(json.loads(failed.stdout)["expected_outcomes_matched"])
            path.write_text('{"schema":1,"schema":2}')
            invalid = subprocess.run(command, cwd=ROOT, capture_output=True, text=True)
            self.assertEqual(invalid.returncode, 2)
            self.assertIn("Duplicate JSON", invalid.stderr)


if __name__ == "__main__":
    unittest.main()
