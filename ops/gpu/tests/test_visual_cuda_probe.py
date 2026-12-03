import importlib.util
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[3]
spec=importlib.util.spec_from_file_location("visual_cuda_probe",ROOT/"ops/gpu/visual_cuda_probe.py")
probe=importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)

class VisualCudaContract(unittest.TestCase):
    def test_cpu_only_environment_refuses_qualification(self):
        with patch.dict(sys.modules,{"torch":SimpleNamespace(cuda=SimpleNamespace(is_available=lambda:False))}):
            with self.assertRaisesRegex(RuntimeError,"no qualification or CPU fallback"):
                probe.qualify()

    def test_bounds_are_checked_before_cuda(self):
        for args in ({"frames":65}, {"frames":2.5}, {"points":1024.0},
                     {"device_index":True}, {"device_index":float("nan")}, {"points":0}):
            with self.subTest(args=args):
                with self.assertRaisesRegex(ValueError,"bounded"):
                    probe.qualify(**args)

    def test_missing_pytorch_refuses_qualification(self):
        with patch.dict(sys.modules,{"torch":None}):
            with self.assertRaisesRegex(RuntimeError,"no qualification or CPU fallback"):
                probe.qualify()

    def test_unavailable_requested_device_is_rejected(self):
        cuda=SimpleNamespace(is_available=lambda:True, device_count=lambda:1)
        with patch.dict(sys.modules,{"torch":SimpleNamespace(cuda=cuda)}):
            with self.assertRaisesRegex(RuntimeError,"no qualification or CPU fallback"):
                probe.qualify(device_index=1)
