import hashlib
import json
import importlib
import io
from pathlib import Path
import subprocess
import sys
from types import SimpleNamespace as NS
from unittest.mock import Mock
from zipfile import ZipFile

import numpy as np
import pytest


SCRIPT = Path(__file__).resolve().parents[2] / "scripts/world-zed-depth/export_frame.py"


def export_command(source, output):
    return [sys.executable, str(SCRIPT), str(source), "--out", str(output),
            "--units", "mm", "--capture-origin", "simulated", "--depth-mode", "NEURAL_MAX"]


def test_zed_converter_retains_source_hash_camera_and_missing_values(tmp_path):
    source, output = tmp_path / "test.npz", tmp_path / "converted.json"
    background = np.full((3, 161), 5_000, dtype=np.float32)
    background[0, 0] = np.inf
    background[0, 2] = 800
    background[0, 4] = 0
    scores = np.full_like(background, 30)
    scores[0, 0], scores[0, 2], scores[0, 4] = np.nan, 100, 101
    np.savez_compressed(source, depth=background, confidence=scores, camera=[120.0, 100.0, 80.0, 1.0])
    run = subprocess.run(export_command(source, output), capture_output=True, text=True, check=False)
    assert run.returncode == 0, run.stderr
    value = json.loads(output.read_text())
    frame = value["frames"][0]
    assert value["source"]["sha256"] == hashlib.sha256(source.read_bytes()).hexdigest()
    assert value["zed"] == {"calibration": "sdk-rectified-left", "captureOrigin": "simulated",
                            "originalUnits": "mm", "samplingStride": 2}
    assert [frame["width"], frame["height"], frame["inputWidth"], frame["inputHeight"]] == [81, 2, 161, 3]
    assert frame["camera"] == {"fx": 60, "fy": 50, "cx": 40, "cy": 0.5}
    assert frame["depth"][:4] == [None, 0.8, None, 5]
    assert frame["zedConfidence"][:4] == [None, 100, None, 30]
    assert len(frame["depth"]) == 162


def test_zed_converter_rejects_misaligned_arrays_and_extra_zip_members(tmp_path):
    source, output = tmp_path / "test.npz", tmp_path / "converted.json"
    depth = np.ones((2, 4), dtype=np.float32)
    camera = [2.0, 2.0, 1.0, 0.5]
    for data, message in [
        ({"confidence": depth[:, :2]}, "same rectified-left raster"),
        ({"confidence": depth, "unmatched_source": depth}, "must contain exactly"),
        ({"confidence": depth.astype(object)}, "float32 raster"),
    ]:
        np.savez(source, depth=depth, camera=camera, **data)
        result = subprocess.run(export_command(source, output), capture_output=True, text=True, check=False)
        assert result.returncode == 2
        assert message in result.stderr
        assert not output.exists()


@pytest.fixture
def svo_module(monkeypatch):
    monkeypatch.syspath_prepend(str(SCRIPT.parent))
    return importlib.import_module("export_svo_frame")


def fake_zed_sdk():
    """Operator adapter contract only. This stub neither decodes SVO nor computes depth."""
    camera, init = Mock(), Mock()
    success = "success"
    camera.open.return_value = camera.set_svo_position.return_value = camera.grab.return_value = success
    camera.get_init_parameters.return_value = init
    camera.get_svo_number_of_frames.return_value = 12
    camera.get_svo_position.return_value = 4
    camera.get_sdk_version.return_value = "fake-sdk"
    camera.get_timestamp.return_value.get_nanoseconds.return_value = 1700000000000000001
    config = NS(resolution=NS(width=2, height=1),
                calibration_parameters=NS(left_cam=NS(fx=2., fy=3., cx=.5, cy=0.)))
    camera.get_camera_information.return_value = NS(camera_configuration=config)
    rasters = {"depth": np.array([[1700., np.inf]], dtype=np.float32),
               "confidence": np.array([[2., 90.]], dtype=np.float32)}

    def retrieve(mat, measure):
        mat.get_data = lambda: rasters[measure]
        mat.get_step_bytes = lambda: rasters[measure].strides[0]
        return success

    camera.retrieve_measure.side_effect = retrieve
    return NS(check_ai_model_status=Mock(return_value={"downloaded": True, "optimized": True}),
              AI_MODELS=NS(NEURAL_MAX_DEPTH="neural-model"), InitParameters=Mock(return_value=init),
              UNIT=NS(METER="m", MILLIMETER="mm"), DEPTH_MODE=NS(NEURAL_MAX="neural", PERFORMANCE="performance"),
              ERROR_CODE=NS(SUCCESS=success), TIME_REFERENCE=NS(IMAGE="image"),
              MEASURE=NS(DEPTH="depth", CONFIDENCE="confidence"), RuntimeParameters=NS,
              Mat=NS, Camera=Mock(return_value=camera))


def test_fake_sdk_exports_single_bound_frame_and_browser_readable_review(tmp_path, svo_module):
    sl = fake_zed_sdk()
    camera, init = sl.Camera.return_value, sl.InitParameters.return_value
    recording, output = tmp_path / "sample.SVO2", tmp_path / "captured.zip"
    input_bytes = b"SDK adapter contract fixture; not a camera recording."
    recording.write_bytes(input_bytes)

    def check_snapshot(path):
        assert Path(path) != recording and Path(path).read_bytes() == input_bytes
        # Changing the caller's source after the snapshot cannot rebind its hash.
        recording.write_bytes(b"changed")
    init.set_from_svo_file.side_effect = check_snapshot
    svo_module.write_bundle(sl, recording, output, 4, "mm", "simulated", "NEURAL_MAX")
    with ZipFile(output) as archive:
        assert set(archive.namelist()) == {"frame.npz", "review.json", "receipt.json"}
        raw, encoded = archive.read("frame.npz"), archive.read("review.json")
        receipt, review = json.loads(archive.read("receipt.json")), json.loads(encoded)
    assert receipt["recording"] == {"name": recording.name, "bytes": len(input_bytes),
                                     "sha256": hashlib.sha256(input_bytes).hexdigest()}
    assert receipt["artifacts"] == {"frame.npz": hashlib.sha256(raw).hexdigest(),
                                     "review.json": hashlib.sha256(encoded).hexdigest()}
    assert receipt["captureOrigin"] == review["zed"]["captureOrigin"] == "simulated"
    assert receipt["frame"]["index"] == review["frames"][0]["index"] == 4
    assert receipt["frame"]["recordingFrameCount"] == 12
    assert receipt["frame"]["imageTimestampNs"] == "1700000000000000001"
    assert review["source"]["sha256"] == receipt["artifacts"]["frame.npz"]
    assert review["model"]["revision"] == "fake-sdk" and review["model"]["variant"] == "NEURAL_MAX"
    assert review["frames"][0]["depth"] == [1.7, None] and review["frames"][0]["zedConfidence"] == [2., 90.]
    with np.load(io.BytesIO(raw)) as arrays:
        assert arrays["camera"].tolist() == [2., 3., .5, 0.]
        assert arrays["depth"].tolist() == [[1700., np.inf]]
        assert arrays["confidence"].tolist() == [[2., 90.]]
    assert (init.coordinate_units, init.depth_mode, init.depth_stabilization) == ("mm", "neural", 0)
    camera.set_svo_position.assert_called_once_with(4)
    camera.grab.assert_called_once()
    runtime = camera.grab.call_args.args[0]
    assert runtime.enable_fill_mode is False and runtime.confidence_threshold == 100
    assert [call.args[1] for call in camera.retrieve_measure.call_args_list] == ["depth", "confidence"]
    camera.get_timestamp.assert_called_once_with("image")
    camera.close.assert_called_once()
    # Use the production validator to prove this file follows the same contract as a browser import.
    validator = SCRIPT.parents[2] / "brainsnn-r3f-app/public/world/depth-sequence.mjs"
    js = """import fs from 'node:fs'; const {parseDepthSequence} = await import(process.argv[1]);
      const result = parseDepthSequence(fs.readFileSync(0));
      if (result.frames[0].index !== 4 || result.frames[0].depth[0] !== 1.7) process.exit(1);"""
    subprocess.run(["node", "--input-type=module", "-e", js, validator.as_uri()], input=encoded, check=True)


@pytest.mark.parametrize(("failure", "message"), [
    ("missing-model", "Prepare the Neural Max model"), ("open", "open recording"),
    ("out-of-range", "outside"), ("seek", "seek"), ("grab", "grab"),
    ("wrong-position", "different SVO frame"), ("different-units", "differ"),
    ("bad-resolution", "24 megapixels"), ("confidence", "retrieve confidence"),
    ("misaligned", "rectified-left resolution"),
])
def test_fake_sdk_failure_leaves_no_partial_output(tmp_path, svo_module, failure, message):
    sl = fake_zed_sdk()
    camera = sl.Camera.return_value
    source, out = tmp_path / "in.svo", tmp_path / "out.zip"
    source.write_bytes(b"fake SDK source")
    if failure == "missing-model":
        sl.check_ai_model_status.return_value["downloaded"] = False
    elif failure in {"open", "seek", "grab"}:
        getattr(camera, {"seek": "set_svo_position"}.get(failure, failure)).return_value = "failed"
    elif failure == "out-of-range":
        camera.get_svo_number_of_frames.return_value = 4
    elif failure == "wrong-position":
        camera.get_svo_position.return_value = 3
    elif failure == "different-units":
        camera.get_init_parameters.return_value = NS(depth_mode="neural", coordinate_units="m")
    elif failure in {"bad-resolution", "misaligned"}:
        config = camera.get_camera_information.return_value.camera_configuration
        config.resolution.width = 100_000_000 if failure == "bad-resolution" else 3
    else:
        camera.retrieve_measure.side_effect = ["success", "failure"]
    with pytest.raises((ValueError, RuntimeError), match=message):
        svo_module.write_bundle(sl, source, out, 4, "mm", "recorded", "NEURAL_MAX")
    assert list(tmp_path.iterdir()) == [source]
    if failure == "missing-model":
        sl.Camera.assert_not_called()
    else:
        camera.close.assert_called_once()


def test_fake_sdk_keeps_existing_and_concurrent_outputs(tmp_path, svo_module, monkeypatch):
    source, out = tmp_path / "in.svo2", tmp_path / "out.zip"
    source.write_bytes(b"fake SDK source")
    sl = fake_zed_sdk()
    out.write_bytes(b"first writer")
    with pytest.raises(FileExistsError):
        svo_module.write_bundle(sl, source, out, 4, "m", "unspecified", "PERFORMANCE")
    sl.Camera.assert_not_called()
    assert out.read_bytes() == b"first writer"
    out.unlink()
    real_link = svo_module.os.link

    def publish_after_competitor(archive, target):
        target.write_bytes(b"other writer")
        return real_link(archive, target)

    monkeypatch.setattr(svo_module.os, "link", publish_after_competitor)
    with pytest.raises(FileExistsError):
        svo_module.write_bundle(sl, source, out, 4, "m", "unspecified", "PERFORMANCE")
    assert out.read_bytes() == b"other writer" and sorted(tmp_path.iterdir()) == sorted([source, out])
    sl.check_ai_model_status.assert_not_called()
