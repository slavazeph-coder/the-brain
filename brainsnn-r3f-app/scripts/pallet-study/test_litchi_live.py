"""Run with LITCHI_CUDA_TEST=1 on the worker to require an actual 4090 trial."""
import os
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import litchi_pallet as contact


def request():
    return {"schema": "grace.fork-test.v1", "parameters": {
        "loadKg": 800, "speedMps": 1.4, "depthM": 1, "offsetMm": 10, "yawDeg": .5,
        "loadCenterM": .6, "cgHeightM": .8, "lengthM": 1.2, "widthM": 1, "forkFriction": .4,
    }}


class ContactWorker(unittest.TestCase):
    def test_rejects_invalid_or_non_numeric_input_before_importing_cuda(self):
        for change in ({"device": "cpu"}, {"loadKg": True}, {"depthM": 0},
                       {"speedMps": float("nan")}, {"offsetMm": float("inf")}):
            data = request()
            data["parameters"].update(change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                contact.run_live(data)
        for bad in ({**request(), "video": "private"}, {"schema": "unknown"}, [], None):
            with self.assertRaises(ValueError):
                contact.run_live(bad)

    def test_wrong_gpu_unavailable_cuda_and_cpu_are_rejected(self):
        wp = Mock()
        wp.is_cuda_available.return_value = False
        with self.assertRaises(RuntimeError):
            contact._gpu_name(wp)
        wp.get_device.assert_not_called()
        wp.is_cuda_available.return_value = True
        gpu = wp.get_device.return_value
        gpu.is_cuda, gpu.ordinal, gpu.name = True, 0, "NVIDIA GeForce RTX 4090"
        self.assertEqual(contact._gpu_name(wp), gpu.name)
        wp.get_device.assert_called_once_with("cuda:0")
        for change in ({"is_cuda": False}, {"ordinal": 1}, {"name": "NVIDIA GeForce RTX 3090"}):
            with self.subTest(change=change), patch.multiple(gpu, **change), self.assertRaises(RuntimeError):
                contact._gpu_name(wp)

    def test_solver_and_both_states_must_match(self):
        model, q0, q1 = [SimpleNamespace(device="cuda:0") for _ in range(3)]
        sim = SimpleNamespace(model=model, state_0=SimpleNamespace(body_q=q0),
                              state_1=SimpleNamespace(body_q=q1))
        contact._check_placement(sim, "cuda:0")
        for buf in (model, q0, q1):
            with patch.object(buf, "device", "cpu"), self.assertRaises(RuntimeError):
                contact._check_placement(sim, "cuda:0")

    def test_no_fallback_and_temporary_mesh_cleanup(self):
        with patch.object(contact, "probe_live", side_effect=RuntimeError), patch.object(contact, "trial") as trial:
            with self.assertRaises(RuntimeError):
                contact.run_live(request())
            trial.assert_not_called()
        with patch.object(contact, "probe_live"), patch.object(contact, "trial", side_effect=RuntimeError) as trial:
            with self.assertRaises(RuntimeError):
                contact.run_live(request())
            trial.assert_called_once()
            params, directory, device = trial.call_args.args
            self.assertEqual((params, device), (request()["parameters"], "cuda:0"))
            self.assertFalse(Path(directory).exists())

    @unittest.skipUnless(os.getenv("LITCHI_CUDA_TEST") == "1", "requires the RTX 4090 worker")
    def test_4090_distinguishes_supported_load_from_short_insertion(self):
        for depth, should_fall in ((1, False), (.22, True)):
            data = request()
            data["parameters"]["depthM"] = depth
            report = contact.run_live(data)
            self.assertEqual(report["device"], "cuda:0")
            self.assertEqual(report["parameters"], data["parameters"])
            self.assertEqual(report["samples"][-1][3] < -.25, should_fall)
            if not should_fall:
                self.assertEqual(len(report["samples"]), 202)


if __name__ == "__main__":
    unittest.main()
