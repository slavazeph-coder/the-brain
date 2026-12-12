"""Adapter contract tests with explicit upstream/tensor doubles.

These tests exercise orchestration and numeric pooling; they do not execute a
Meta checkpoint, preprocess a real recording, or qualify a downstream decoder.
No receipt from these doubles is published as native-execution evidence.
"""
from contextlib import nullcontext
import hashlib
import importlib.metadata
import json
import math
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from robotics.neural import universal_brain as ubm


def tokenizer(modality):
    frequency = {"eeg": 200, "meg": 200, "ieeg": 500, "fmri": 1, "fnirs": 5}[modality]
    time_patch = {"eeg": 100, "meg": 100, "ieeg": 250, "fmri": 2, "fnirs": 10}[modality]
    space = {"name": "FsLRPatches", "grid": "glasser"} if modality == "fmri" else {"name": "SourceDetectorPairs", "pairs_per_patch": 1} if modality == "fnirs" else {"name": "NonOverlapping", "patch_size": None}
    extractor = {"frequency": frequency, "offset": 5 if modality in ("fmri", "fnirs") else 0}
    if modality == "fmri":
        extractor["projection"] = {"name": "CiftiProjector", "standard_order": True, "selected_rois": ["cortex", "subcortical"], "mode": "drop"}
    return {"extractor": extractor, "patchifiers": {"space": space, "time": {"patch_size": time_patch}}}


class TensorDouble:
    """Small numeric double, deliberately not a PyTorch Tensor."""
    def __init__(self, shape, *, fill=1.0, rows=None):
        self.shape, self.fill, self.rows = tuple(shape), fill, rows

    def numel(self):
        return math.prod(self.shape)

    def detach(self):
        return self

    def to(self, **_kwargs):
        return self

    def mean(self, dim):
        if dim != 1 or len(self.shape) != 3:
            raise AssertionError("The adapter must pool only the token axis")
        rows = self.rows or [[self.fill] * self.shape[2]] * self.shape[1]
        pooled = [math.fsum(row[index] for row in rows) / len(rows) for index in range(self.shape[2])]
        return TensorDouble((1, self.shape[2]), rows=[pooled])

    def __getitem__(self, index):
        if len(self.shape) != 2:
            raise AssertionError("Unexpected tensor indexing")
        return TensorDouble((self.shape[1],), rows=[self.rows[index]])

    def tolist(self):
        return self.rows[0]


class BooleanDouble:
    def __init__(self, value):
        self.value = value

    def all(self):
        return self

    def item(self):
        return self.value


class TorchDouble:
    float64 = "float64"
    cuda = SimpleNamespace(is_available=lambda: False)
    inference_mode = staticmethod(nullcontext)
    is_tensor = staticmethod(lambda item: isinstance(item, TensorDouble))

    @staticmethod
    def isfinite(tensor):
        values = [item for row in tensor.rows for item in row] if tensor.rows else [tensor.fill]
        return BooleanDouble(all(math.isfinite(value) for value in values))


class UpstreamDouble:
    def __init__(self, dimension=192):
        self.dimension = dimension
        self.calls = []
        self.output = TensorDouble((1, 2, dimension), rows=[[1.0] * dimension, [3.0] * dimension])
        self.input_mutator = None
        self.on_encode = None
        self.clock_output = False
        self.sampled_start = None

    def load_processor(self, model, *, device):
        self.calls.append(("load_processor", model, device))

        def processor(path, *, starts, duration):
            self.calls.append(("processor", path, starts, duration))
            # Reproduce the official extractor's nominal -> sampled +offset.
            self.sampled_start = starts[0] + tokenizer(device)["extractor"]["offset"]
            channels = 91282 if device == "fmri" else 2
            samples = round(duration * tokenizer(device)["extractor"]["frequency"])
            result = {"x": TensorDouble((1, channels, samples))}
            if device != "fmri":
                result["channel_positions"] = TensorDouble((1, channels, 8 if device == "meg" else 3))
            if self.input_mutator:
                self.input_mutator(result)
            return result

        return processor

    def load_encoder(self, model, *, device, progress):
        self.calls.append(("load_encoder", model, device, progress))
        return self

    def eval(self):
        self.calls.append(("eval",))
        return self

    def to(self, device):
        self.calls.append(("to", device))
        return self

    def __call__(self, **inputs):
        self.calls.append(("encode", tuple(inputs)))
        if self.on_encode:
            self.on_encode()
        if self.clock_output:
            return TensorDouble((1, 2, self.dimension), fill=self.sampled_start)
        return self.output


class AdapterContractTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.recording = self.root / "private-person-name.edf"
        self.recording.write_bytes(b"Authored test bytes, not a neural recording.")
        self.snapshot = self.root / "snapshot"
        self.snapshot.mkdir()
        self.config = {"brain_model_config": {"encoder_dim": 192, "tokenizers": {modality: tokenizer(modality) for modality in ubm.MODALITIES}}}
        self.config_path = self.snapshot / "config.json"
        self.config_path.write_text(json.dumps(self.config), encoding="utf-8")
        self.weights = self.snapshot / "model.safetensors"
        self.weights.write_bytes(b"Contract test placeholder, never loaded by a real encoder.")
        self.values = {"recording": self.recording, "checkpoint_dir": self.snapshot,
                       "size": "tiny", "modality": "eeg", "checkpoint_revision": "f" * 40,
                       "recording_id": "subject-omitted-session-1", "clock_id": "capture-clock-1",
                       "starts": [0, 8], "kind": "synthetic", "permitted_use_confirmed": True,
                       "data_use_confirmed": True}

    def run_double(self, upstream=None, **changes):
        upstream = upstream or UpstreamDouble()
        with patch.object(ubm, "_load_runtime", return_value=(TorchDouble, upstream)), patch.object(ubm, "_recording_duration", return_value=120):
            return ubm.run_embedding(**{**self.values, **changes}), upstream

    def test_confirmation_rejected_before_runtime_import(self):
        for key in ("permitted_use_confirmed", "data_use_confirmed"):
            for invalid in (False, "true", 1, None):
                with self.subTest(key=key, invalid=invalid), patch.object(ubm, "_load_runtime") as loader:
                    with self.assertRaisesRegex(ValueError, "confirmations"):
                        ubm.run_embedding(**{**self.values, key: invalid})
                    loader.assert_not_called()

    def test_strict_window_and_identifier_bounds(self):
        cases = [({"starts": []}, "1–64"), ({"starts": list(range(65))}, "1–64"),
                 ({"starts": [0, 0]}, "increasing"), ({"starts": [8, 0]}, "increasing"),
                 ({"starts": [True]}, "number"), ({"starts": [float("nan")]}, "finite"),
                 ({"starts": [86400]}, "86400"), ({"duration": 0}, "bounds"),
                 ({"duration": 61}, "bounds"), ({"duration": float("inf")}, "bounds"),
                 ({"recording_id": "person/name"}, "pseudonymous"),
                 ({"recording_id": "_session"}, "pseudonymous"),
                 ({"clock_id": "-clock"}, "pseudonymous"),
                 ({"clock_id": ""}, "pseudonymous"),
                 ({"checkpoint_revision": "main"}, "revision"),
                 ({"modality": "cl1"}, "supported"), ({"size": "large"}, "released"),
                 ({"compute_device": "auto"}, "compute"), ({"kind": "biological"}, "source")]
        for values, expected in cases:
            with self.subTest(values=values), self.assertRaisesRegex(ValueError, expected):
                ubm.validate_request(**{**self.values, **values})

    def test_overlapping_ascending_windows_remain_explicit(self):
        request = ubm.validate_request(**{**self.values, "starts": [0, 1.5]})
        self.assertEqual(request["starts"], [0.0, 1.5])
        self.assertEqual(request["duration"], 8)

    def test_sidecar_format_is_rejected(self):
        recording = self.root / "source.vhdr"
        recording.write_bytes(b"DataFile=another.eeg")
        with self.assertRaisesRegex(ValueError, "sidecar"):
            ubm.validate_request(**{**self.values, "recording": recording})

    def test_checkpoint_width_and_modality_are_checked(self):
        self.config["brain_model_config"]["encoder_dim"] = 128
        self.config_path.write_text(json.dumps(self.config))
        with self.assertRaisesRegex(ValueError, "dimension"):
            ubm.validate_request(**self.values)
        self.config["brain_model_config"]["encoder_dim"] = 192
        del self.config["brain_model_config"]["tokenizers"]["eeg"]
        self.config_path.write_text(json.dumps(self.config))
        with self.assertRaisesRegex(ValueError, "modality"):
            ubm.validate_request(**self.values)

    def test_missing_snapshot_is_not_resolved_via_hub(self):
        with patch.object(ubm, "_load_runtime") as loader:
            with self.assertRaises(FileNotFoundError):
                ubm.run_embedding(**{**self.values, "checkpoint_dir": self.root / "tiny"})
            loader.assert_not_called()

    def test_empty_and_oversized_source_are_rejected(self):
        self.recording.write_bytes(b"")
        with self.assertRaisesRegex(ValueError, "byte limit"):
            ubm.validate_request(**self.values)
        with self.recording.open("wb") as stream:
            stream.truncate(ubm.MAX_SOURCE_BYTES + 1)
        with self.assertRaisesRegex(ValueError, "byte limit"):
            ubm.validate_request(**self.values)

    def test_strict_json_rejects_duplicate_and_nonfinite_config(self):
        for text in ('{"x":1,"x":2}', '{"x":NaN}', '{"x":Infinity}'):
            with self.subTest(text=text), self.assertRaises(ValueError):
                ubm._strict_json(text)

    def test_exact_api_and_pooling_contract_with_explicit_double(self):
        receipt, upstream = self.run_double()
        self.assertEqual(receipt["schemaVersion"], ubm.SCHEMA_VERSION)
        self.assertEqual(receipt["windows"][0]["embedding"], [2.0] * 192)
        self.assertEqual(receipt["windows"][1]["startS"], 8)
        self.assertEqual(receipt["windows"][0]["tokenCount"], 2)
        self.assertEqual(receipt["source"]["sha256"], hashlib.sha256(self.recording.read_bytes()).hexdigest())
        self.assertEqual(receipt["model"]["weightsSha256"], hashlib.sha256(self.weights.read_bytes()).hexdigest())
        self.assertIn(("load_processor", str(self.snapshot), "eeg"), upstream.calls)
        self.assertIn(("load_encoder", str(self.snapshot), "eeg", False), upstream.calls)
        self.assertIn(("to", "cpu"), upstream.calls)
        self.assertEqual(len([call for call in upstream.calls if call[0] == "processor"]), 2)
        self.assertNotIn(self.recording.name, json.dumps(receipt))
        self.assertNotIn("decodedText", receipt)
        self.assertNotIn("confidence", receipt)
        self.assertFalse(receipt["usage"]["commercialUse"])
        self.assertFalse(receipt["usage"]["controlAllowed"])
        self.assertEqual(receipt["model"]["weightsLicense"], "CC-BY-NC-4.0")

    def test_all_five_modalities_use_recording_clock_and_compensate_configured_offset(self):
        for modality in ubm.MODALITIES:
            suffix = ".dtseries.nii" if modality == "fmri" else ".snirf" if modality == "fnirs" else ".edf"
            source = self.root / ("example" + suffix)
            source.write_bytes(b"Explicit modality contract fixture")
            receipt, upstream = self.run_double(recording=source, modality=modality, starts=[3.5])
            self.assertEqual(receipt["windows"][0]["startS"], 3.5)
            self.assertEqual(receipt["windows"][0]["durationS"], 16 if modality in ("fmri", "fnirs") else 8)
            self.assertEqual(receipt["source"]["clockId"], "capture-clock-1")
            processor_call = next(call for call in upstream.calls if call[0] == "processor")
            self.assertEqual(processor_call[2], [-1.5] if modality in ("fmri", "fnirs") else [3.5])

    def test_hemodynamic_offset_is_taken_from_verified_released_config(self):
        self.config["brain_model_config"]["tokenizers"]["eeg"]["extractor"]["offset"] = 5
        self.config_path.write_text(json.dumps(self.config))
        with self.assertRaisesRegex(ValueError, "offset"):
            ubm.validate_request(**self.values)

    def test_hemodynamic_offset_preserves_actual_sampled_times(self):
        for modality, suffix in (("fmri", ".dtseries.nii"), ("fnirs", ".snirf")):
            source = self.root / ("clock-example" + suffix)
            source.write_bytes(b"Explicit sample-clock contract double")
            upstream = UpstreamDouble()
            upstream.clock_output = True
            receipt, _ = self.run_double(upstream, recording=source, modality=modality, starts=[0, 3.5])
            self.assertEqual(receipt["windows"][0]["embedding"], [0.0] * 192)
            self.assertEqual(receipt["windows"][1]["embedding"], [3.5] * 192)
            self.assertEqual([window["startS"] for window in receipt["windows"]], [0, 3.5])

    def test_nonfinite_and_wrong_shape_outputs_fail_closed(self):
        for output in (TensorDouble((1, 2, 192), fill=float("nan")),
                       TensorDouble((1, 2, 128)), TensorDouble((2, 2, 192)),
                       TensorDouble((1, 8193, 192)), TensorDouble((1, 2, 192), fill=1e7)):
            with self.subTest(shape=output.shape, fill=output.fill):
                upstream = UpstreamDouble()
                upstream.output = output
                with self.assertRaises(ValueError):
                    self.run_double(upstream)

    def test_input_nonfinite_and_token_budget_fail_before_encoder(self):
        for signal in (TensorDouble((1, 2, 1600), fill=float("inf")), TensorDouble((1, 1024, 1600)), TensorDouble((1, 1000, 100000))):
            upstream = UpstreamDouble()
            upstream.input_mutator = lambda inputs, signal=signal: inputs.update(x=signal)
            with self.assertRaises(ValueError):
                self.run_double(upstream)
            self.assertFalse(any(call[0] == "encode" for call in upstream.calls))

    def test_no_fallback_when_cuda_is_unavailable(self):
        with self.assertRaisesRegex(RuntimeError, "no CPU fallback"):
            self.run_double(compute_device="cuda")

    def test_source_and_checkpoint_changes_reject_entire_run(self):
        for path in (self.recording, self.config_path, self.weights):
            with self.subTest(path=path):
                original = path.read_bytes()
                upstream = UpstreamDouble()
                upstream.on_encode = lambda path=path: path.write_bytes(original + b" ")
                with self.assertRaisesRegex(ValueError, "changed during inference"):
                    self.run_double(upstream)
                path.write_bytes(original)

    def test_config_change_between_validation_and_initial_hash_is_rejected(self):
        real_validate = ubm.validate_request

        def changed_after_validation(**kwargs):
            request = real_validate(**kwargs)
            self.config["brain_model_config"]["tokenizers"]["eeg"]["extractor"]["offset"] = 5
            self.config_path.write_text(json.dumps(self.config))
            return request

        with patch.object(ubm, "validate_request", side_effect=changed_after_validation), patch.object(ubm, "_load_runtime") as loader:
            with self.assertRaisesRegex(ValueError, "changed after validation"):
                ubm.run_embedding(**self.values)
            loader.assert_not_called()

    def test_windows_outside_recording_reject_before_load_encoder(self):
        upstream = UpstreamDouble()
        with patch.object(ubm, "_load_runtime", return_value=(TorchDouble, upstream)), patch.object(ubm, "_recording_duration", return_value=7):
            with self.assertRaisesRegex(ValueError, "beyond"):
                ubm.run_embedding(**self.values)
        self.assertEqual(upstream.calls, [])

    def test_whole_recording_budget_precedes_full_preprocessing(self):
        request = ubm.validate_request(**self.values)
        ubm._check_full_recording_budget(request, 64, 15000, 60)
        with self.assertRaisesRegex(ValueError, "Whole-recording"):
            ubm._check_full_recording_budget(request, 1000, 1_000_000, 1000)
        with self.assertRaisesRegex(ValueError, "Whole-recording"):
            # A low-rate source can become excessive after resampling to 200Hz.
            ubm._check_full_recording_budget(request, 1000, 1000, 1000)

    def test_split_fif_is_rejected_and_reader_is_closed(self):
        source = self.root / "split_raw.fif"
        source.write_bytes(b"Not a real FIF; MNE header double below")
        request = ubm.validate_request(**{**self.values, "recording": source})
        closed = []
        raw = SimpleNamespace(filenames=[source, self.root / "split_raw-1.fif"], close=lambda: closed.append(True))
        mne = SimpleNamespace(io=SimpleNamespace(read_raw_fif=lambda *_args, **_kwargs: raw))
        with patch.object(ubm.importlib, "import_module", return_value=mne), self.assertRaisesRegex(ValueError, "multi-file"):
            ubm._recording_duration(request)
        self.assertEqual(closed, [True])

    def test_fmri_requires_canonical_axis_and_pinned_local_template(self):
        source = self.root / "brain.dtseries.nii"
        source.write_bytes(b"Explicit CIFTI header double")
        request = ubm.validate_request(**{**self.values, "recording": source, "modality": "fmri"})
        template = self.root / "hcp" / "91282_Greyordinates.dscalar.nii"
        template.parent.mkdir()
        template.write_bytes(b"Explicit canonical-axis test double, no real template")

        class SeriesAxisDouble:
            step, unit, start = 1, "SECOND", 120

        class BrainAxisDouble:
            def __init__(self, order):
                self.order = order

            def __eq__(self, other):
                return isinstance(other, BrainAxisDouble) and self.order == other.order

        class CiftiDouble:
            shape = (60, 91282)

            def __init__(self, axis):
                self.header = SimpleNamespace(get_axis=lambda index: SeriesAxisDouble() if index == 0 else axis)

        canonical = BrainAxisDouble("canonical-vertices-and-voxels")
        recorded = BrainAxisDouble("canonical-vertices-and-voxels")
        nibabel = SimpleNamespace(Cifti2Image=CiftiDouble,
            cifti2=SimpleNamespace(SeriesAxis=SeriesAxisDouble, BrainModelAxis=BrainAxisDouble),
            load=lambda path: CiftiDouble(canonical if str(path) == str(template) else recorded))
        modules = {"nibabel": nibabel, "torch": SimpleNamespace(hub=SimpleNamespace(get_dir=lambda: str(self.root)))}
        with patch.object(ubm.importlib, "import_module", side_effect=modules.__getitem__), patch.object(ubm, "_hash_file", return_value=ubm.FMRI_TEMPLATE_SHA256):
            self.assertEqual(ubm._recording_duration(request), 60)
            recorded.order = "same-count-but-different-vertices"
            with self.assertRaisesRegex(ValueError, "canonical HCP"):
                ubm._recording_duration(request)
        with patch.object(ubm.importlib, "import_module", side_effect=modules.__getitem__), patch.object(ubm, "_hash_file", return_value="0" * 64), self.assertRaisesRegex(ValueError, "SHA-256"):
            ubm._recording_duration(request)
        template.unlink()
        with patch.object(ubm.importlib, "import_module", side_effect=modules.__getitem__), self.assertRaisesRegex(ValueError, "No template was downloaded"):
            ubm._recording_duration(request)

    def test_socket_downloads_are_blocked_and_settings_restored(self):
        original_connect = socket.socket.connect
        with patch.dict(os.environ, {"HF_HUB_OFFLINE": "custom"}):
            with ubm.offline_execution():
                self.assertEqual(os.environ["HF_HUB_OFFLINE"], "1")
                with socket.socket() as connection:
                    with self.assertRaisesRegex(RuntimeError, "Network access is disabled"):
                        connection.connect(("127.0.0.1", 9))
                with self.assertRaisesRegex(RuntimeError, "Network access is disabled"):
                    socket.create_connection(("example.invalid", 443))
            self.assertEqual(os.environ["HF_HUB_OFFLINE"], "custom")
        self.assertIs(socket.socket.connect, original_connect)

    def test_distribution_must_match_code_revision(self):
        for version, evidence in (("0.2.0", {}), ("0.1.1", {}), ("0.1.1", {"vcs_info": {"commit_id": "0" * 40}})):
            distribution = SimpleNamespace(version=version, read_text=lambda _: json.dumps(evidence))
            with self.subTest(version=version, evidence=evidence), patch.object(importlib.metadata, "distribution", return_value=distribution), self.assertRaises(RuntimeError):
                ubm._load_runtime()

    def test_missing_dependencies_explain_installation_without_downloading(self):
        with patch.object(importlib.metadata, "distribution", side_effect=importlib.metadata.PackageNotFoundError), self.assertRaisesRegex(RuntimeError, "not installed"):
            ubm._load_runtime()

    def test_atomic_output_never_overwrites_existing_or_source(self):
        receipt, _ = self.run_double()
        output = self.root / "receipt.json"
        ubm.write_receipt(receipt, output, protected_paths=[self.recording])
        self.assertEqual(json.loads(output.read_text()), receipt)
        self.assertEqual(output.stat().st_mode & 0o777, 0o600)
        with self.assertRaisesRegex(ValueError, "already exists"):
            ubm.write_receipt(receipt, output)
        with self.assertRaisesRegex(ValueError, "already exists"):
            ubm.write_receipt(receipt, self.recording)
        self.assertFalse(list(self.root.glob(".neural-receipt-*")))

    def test_atomic_output_race_does_not_replace_new_file(self):
        output = self.root / "receipt.json"
        real_link = os.link

        def raced_link(source, destination):
            Path(destination).write_text("Someone else's result")
            real_link(source, destination)

        with patch.object(os, "link", side_effect=raced_link), self.assertRaises(FileExistsError):
            ubm.write_receipt({"test": True}, output)
        self.assertEqual(output.read_text(), "Someone else's result")
        self.assertFalse(list(self.root.glob(".neural-receipt-*")))

    def test_cli_help_needs_no_optional_runtime(self):
        root = Path(__file__).resolve().parents[2]
        result = subprocess.run([sys.executable, "scripts/universal-brain/run.py", "--help"], cwd=root, capture_output=True, text=True, check=False)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("permitted-use-confirmed", result.stdout)
        self.assertIn("checkpoint-revision", result.stdout)

    def test_cli_failure_does_not_create_output(self):
        output = self.root / "receipt.json"
        result = ubm.main(["--recording", str(self.recording), "--checkpoint-dir", str(self.snapshot),
                           "--checkpoint-revision", "f" * 40, "--modality", "eeg", "--recording-id", "session",
                           "--clock-id", "sample-clock", "--starts", "0", "--output", str(output)])
        self.assertEqual(result, 2)
        self.assertFalse(output.exists())


if __name__ == "__main__":
    unittest.main()


def build_contract_fixture_receipt():
    """In-memory cross-language test fixture, never native execution evidence."""
    case = AdapterContractTests(methodName="test_exact_api_and_pooling_contract_with_explicit_double")
    case.setUp()
    try:
        receipt, _ = case.run_double()
        return receipt
    finally:
        case.doCleanups()
