"""Site camera inference contracts. Actual pinned-model checks opt in with WORLD_SITE_CAMERA_MODEL."""
import base64
from fractions import Fraction
import hashlib
import io
import json
import os
from pathlib import Path
import sys
from types import SimpleNamespace

import pytest

from robotics.site_camera_detector import capture, model


def dependencies():
    return pytest.importorskip("numpy"), pytest.importorskip("PIL.Image")


class Boxes:
    """Known pixel detections in a 640x640 network input, including padding, with no NMS."""
    def __init__(self):
        self.tensor = None

    def run(self, outputs, inputs):
        np, _ = dependencies()
        assert outputs == ["output0"]
        self.tensor = inputs["images"]
        rows = np.zeros((1, 300, 6), dtype=np.float32)
        rows[0, :4] = [[160, 200, 480, 440, .9, 7], [160, 200, 480, 440, .8, 6],
                       [80, 0, 490, 50, .85, 7], [0, 200, 640, 440, .18, 4]]
        return [rows]


def test_unletterbox_returns_normalized_original_frame_corners_without_double_suppression():
    np, Image = dependencies()
    session = Boxes()
    found = model.predict(session, Image.new("RGB", (80, 40), "red"), .25)
    assert [d["label"] for d in found] == ["Truck", "Container"]
    assert found[0]["classId"] == 7 and found[0]["box"] == [.25, .125, .75, .875]
    assert session.tensor.shape == (1, 3, 640, 640)
    assert session.tensor.dtype == np.float32
    assert session.tensor[0, :, 200, 500].tolist() == [1, 0, 0]
    assert np.isclose(session.tensor[0, :, 0, 500], 114 / 255).all()


def test_jpeg_evidence_matches_the_decoded_detector_input():
    np, Image = dependencies()
    rng = np.random.default_rng(20)
    original = Image.fromarray(rng.integers(0, 255, (900, 1800, 3), dtype=np.uint8))
    decoded, evidence = capture.evidence_image(original)
    jpeg = base64.b64decode(evidence["base64"], validate=True)
    assert len(jpeg) <= capture.MAX_JPEG
    assert hashlib.sha256(jpeg).hexdigest() == evidence["sha256"]
    with Image.open(io.BytesIO(jpeg)) as raw:
        assert raw.format == "JPEG" and raw.size == (evidence["width"], evidence["height"]) == (1280, 640)
        np.testing.assert_array_equal(decoded, raw)


def test_real_upload_display_name_timezone_receipt_and_no_overwrite(tmp_path, monkeypatch):
    _, Image = dependencies()
    path = tmp_path / "stored-uid"
    Image.new("RGB", (80, 40), "orange").save(path, "PNG")
    monkeypatch.setattr(capture, "session_for", lambda *args: Boxes())
    report = capture.assemble(path, "camera-a", "loading-zone", "visit1", "2026-11-27T10:05:21.003-05:00",
                              tmp_path / "unused.onnx", "cpu", .25, 2, 5, source_name="Test photo.png")
    assert report["schema"] == capture.SCHEMA
    assert report["source"] == {"name": "Test photo.png", "kind": "image",
                                "captureStartUtc": "2026-11-27T15:05:21.003Z",
                                "sha256": hashlib.sha256(path.read_bytes()).hexdigest()}
    assert report["model"]["revision"] == model.REVISION
    assert report["sampling"] == {"intervalSeconds": 2, "maxFrames": 5}
    [frame] = report["frames"]
    assert frame["capturedAtUtc"] == report["source"]["captureStartUtc"]
    assert frame["id"] == "frame-0001" and frame["offsetMs"] == 0
    assert [d["label"] for d in frame["detections"]] == ["Truck", "Container"]
    output = tmp_path / "review.json"
    capture.write_report(report, output)
    with pytest.raises(FileExistsError):
        capture.write_report({}, output)
    assert json.loads(output.read_bytes()) == report


@pytest.mark.parametrize("key,bad", [
    ("name", "../secret.jpg"), ("name", "C:\\camera.mp4"), ("name", "clip.txt"),
    ("camera_id", ""), ("view_id", "moved camera!"), ("visit_id", "x"*65),
    ("limit", True), ("limit", 129), ("start", "2026-11-29T10:00:00"), ("start", None),
    ("interval_s", .0009), ("interval_s", float("nan")), ("provider", "CUDA:auto"),
    ("min_score", .0), ("min_score", float("inf")),
])
def test_invalid_job_options_rejected_before_optional_dependencies(key, bad):
    inputs = dict(name="walk.mp4", camera_id="cam", view_id="bay", visit_id="visit1",
                  start="2026-11-29T10:00:00Z", provider="cpu", min_score=.05, interval_s=.5, limit=10)
    inputs[key] = bad
    with pytest.raises(ValueError):
        capture.validate_options(**inputs)


def test_pinned_model_or_cuda_failure_cannot_fall_back_to_an_unidentified_model(tmp_path, monkeypatch):
    wrong = tmp_path / "unknown.onnx"
    wrong.write_bytes(b"arbitrary model")
    with pytest.raises(ValueError, match="SHA-256"):
        model.model_bytes(wrong)
    # Fetching to an existing wrong file fails locally and preserves the original.
    with pytest.raises(ValueError, match="SHA-256"):
        model.fetch_model(wrong)
    assert wrong.read_bytes() == b"arbitrary model"
    monkeypatch.setitem(sys.modules, "onnxruntime", SimpleNamespace(get_available_providers=lambda: ["CPUExecutionProvider"]))
    with pytest.raises(ValueError, match="CUDAExecutionProvider is unavailable"):
        model.session_for(wrong, "cuda")


def test_file_size_limit_never_silently_writes_a_partial_report(tmp_path, monkeypatch):
    _, Image = dependencies()
    path = tmp_path / "img.png"
    Image.new("RGB", (80, 40)).save(path)
    monkeypatch.setattr(capture, "MAX_REPORT", 100)
    monkeypatch.setattr(capture, "session_for", lambda *args: Boxes())
    with pytest.raises(ValueError, match="24 MiB"):
        capture.assemble(path, "c", "v", "one", "2026-11-20T00:00:00Z", None, "cpu", .25, 2, 1)


@pytest.mark.parametrize("limit,offsets", [(1, [0]), (2, [0, 600]), (4, [0, 600, 1113])])
def test_video_uses_presentation_timestamps_instead_of_assumed_frame_rate(tmp_path, monkeypatch, limit, offsets):
    np, _ = dependencies()
    av = pytest.importorskip("av")
    source = tmp_path / "visit.mkv"
    with av.open(str(source), "w") as container:
        stream = container.add_stream("ffv1", rate=1000)
        stream.width, stream.height = 80, 40
        stream.pix_fmt = "yuv420p"
        stream.time_base = Fraction(1, 1000)
        stream.codec_context.time_base = Fraction(1, 1000)
        for ts in [100, 160, 700, 935, 1213]:
            frame = av.VideoFrame.from_ndarray(np.zeros((40, 80, 3), dtype=np.uint8), format="rgb24")
            frame.pts, frame.time_base = ts, stream.time_base
            for packet in stream.encode(frame):
                container.mux(packet)
        for packet in stream.encode():
            container.mux(packet)
    monkeypatch.setattr(capture, "session_for", lambda *args: Boxes())
    report = capture.assemble(source, "cam", "bay", "day", "2026-11-29T23:59:59Z", None, "cpu", .25, .5, limit)
    assert report["sampling"] == {"intervalSeconds": .5, "maxFrames": limit}
    assert [f["offsetMs"] for f in report["frames"]] == offsets
    if 1113 in offsets:
        assert report["frames"][-1]["capturedAtUtc"] == "2026-11-30T00:00:00.113Z"


@pytest.mark.skipif(not os.getenv("WORLD_SITE_CAMERA_MODEL"), reason="Pinned local WALDO 4.1-S model is required.")
def test_genuine_waldo_on_camera_evidence(tmp_path):
    _, Image = dependencies()
    path = tmp_path / "uniform.png"
    Image.new("RGB", (500, 320), (52, 54, 50)).save(path)
    report = capture.assemble(path, "cam", "fixed", "generated", "2026-11-29T00:00:00Z",
                              Path(os.environ["WORLD_SITE_CAMERA_MODEL"]), "cpu", .50, 2, 10)
    assert report["model"]["provider"] == "CPUExecutionProvider"
    assert report["frames"][0]["detections"] == []
