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
        with self.assertRaisesRegex(ValueError,"bounded"):
            probe.qualify(frames=65)
