import hashlib
import json
from pathlib import Path
import subprocess
import sys

import numpy as np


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
