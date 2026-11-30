"""Decode a single capture, keep actual frame offsets, and package the exact images used in inference."""

import base64
from datetime import datetime, timedelta, timezone
from fractions import Fraction
import hashlib
import io
import json
import math
import os
from pathlib import Path
import re
from tempfile import NamedTemporaryFile

from .model import model_info, predict, session_for

SCHEMA = "brainsnn.site-camera-observations.v1"
MAX_FRAMES = 128
MAX_PIXELS = 48_000_000
MAX_JPEG = 256 * 1024
MAX_REPORT = 24 * 1024 * 1024
IMAGE_TYPES = {".jpg", ".jpeg", ".png", ".webp", ".tif", ".tiff", ".bmp"}
VIDEO_TYPES = {".mov", ".mp4", ".m4v", ".webm", ".mkv", ".avi"}


def timestamp(value):
    time = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if time.utcoffset() is None or time.microsecond % 1000:
        raise ValueError("capture-start must include a timezone and use at most millisecond precision.")
    return time.astimezone(timezone.utc)


def utc_text(time):
    return time.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def evidence_image(image):
    from PIL import Image

    image.thumbnail((1280, 1280), Image.Resampling.LANCZOS)
    for quality in (83, 70, 52, 35, 20, 10):
        buf = io.BytesIO()
        image.save(buf, "JPEG", quality=quality)
        if buf.tell() <= MAX_JPEG:
            jpeg = buf.getvalue()
            # Decode the retained JPEG for inference so independent replay sees the same pixels.
            with Image.open(io.BytesIO(jpeg)) as source:
                decoded = source.convert("RGB")
            return decoded, {"mime": "image/jpeg", "width": decoded.width, "height": decoded.height,
                             "sha256": hashlib.sha256(jpeg).hexdigest(),
                             "base64": base64.b64encode(jpeg).decode("ascii")}
    raise ValueError("Unable to package the frame inside the JPEG byte limit.")


def sampled_images(handle, kind, interval_s, limit):
    from PIL import Image, ImageOps

    if kind == "image":
        with Image.open(handle) as image:
            if image.width * image.height > MAX_PIXELS or getattr(image, "n_frames", 1) != 1:
                raise ValueError("A still must contain one image of at most 48 megapixels.")
            yield 0, ImageOps.exif_transpose(image).convert("RGB")
        return
    import av

    with av.open(handle) as container:
        if not container.streams.video:
            raise ValueError("The capture has no video stream.")
        interval = Fraction(str(interval_s))
        start_pts = last_pts = None
        next_sample = emitted = 0
        last_ms = -1
        for frame in container.decode(video=0):
            if frame.pts is None or frame.time_base is None:
                raise ValueError("The video has missing presentation timestamps.")
            pts = frame.pts * frame.time_base
            if last_pts is not None and pts < last_pts:
                raise ValueError("The video has decreasing presentation timestamps.")
            last_pts = pts
            if start_pts is None:
                start_pts = pts
            offset = pts - start_pts
            offset_ms = round(offset * 1000)
            if offset < next_sample or offset_ms <= last_ms:
                continue
            if frame.width * frame.height > MAX_PIXELS:
                raise ValueError("Video frame exceeds 48 megapixels.")
            if frame.rotation % 90:
                raise ValueError("Only right-angle video display rotations are supported.")
            image = frame.to_image().convert("RGB")
            if frame.rotation:
                image = image.rotate(frame.rotation, expand=True)
            last_ms = offset_ms
            yield offset_ms, image
            emitted += 1
            if emitted == limit:
                return
            # Keep one actual frame for each interval, including variable-rate sources and PTS gaps.
            next_sample = (offset // interval + 1) * interval


def json_bytes(data):
    return json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")


def validate_options(name, camera_id, view_id, visit_id, start, provider, min_score, interval_s, limit):
    """Validate client metadata before loading optional dependencies or opening a media file."""
    for value in (camera_id, view_id, visit_id):
        if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,63}", value):
            raise ValueError("Camera, view and visit IDs must be ASCII identifiers of 1 to 64 characters.")
    if type(limit) is not int or not 1 <= limit <= MAX_FRAMES:
        raise ValueError("Use a maximum frame count between 1 and 128.")
    if type(interval_s) not in (int, float) or not math.isfinite(interval_s) or interval_s < 0.001:
        raise ValueError("Use a finite interval of at least 0.001 seconds.")
    if not isinstance(name, str) or not 1 <= len(name) <= 180 or any(
            ord(c) < 32 or ord(c) == 127 or c in "/\\:" for c in name):
        raise ValueError("Expected a source basename with no path or control characters.")
    ext = Path(name).suffix.lower()
    if ext not in IMAGE_TYPES | VIDEO_TYPES:
        raise ValueError("Unsupported still or video format.")
    if not isinstance(start, str):
        raise ValueError("Specify an ISO capture time with timezone.")
    return "image" if ext in IMAGE_TYPES else "video", timestamp(start), model_info(provider, min_score)


def assemble(path, camera_id, view_id, visit_id, start, model_path, provider, min_score, interval_s, limit,
             *, source_name=None):
    path = Path(path)
    name = path.name if source_name is None else source_name
    kind, started, model = validate_options(name, camera_id, view_id, visit_id, start,
                                            provider, min_score, interval_s, limit)
    session = session_for(model_path, provider)
    with path.open("rb") as handle:
        initial = os.fstat(handle.fileno())
        sha = hashlib.file_digest(handle, "sha256").hexdigest()
        handle.seek(0)
        report = {"schema": SCHEMA, "cameraId": camera_id, "viewId": view_id, "visitId": visit_id,
                  "sampling": {"intervalSeconds": interval_s, "maxFrames": limit},
                  "source": {"kind": kind, "name": name, "sha256": sha,
                             "captureStartUtc": utc_text(started)}, "model": model, "frames": []}
        byte_count = len(json_bytes(report))
        for i, (offset, image) in enumerate(sampled_images(handle, kind, interval_s, limit), 1):
            evidence, payload = evidence_image(image)
            if i > 1:
                first = report["frames"][0]["image"]
                if (payload["width"], payload["height"]) != (first["width"], first["height"]):
                    raise ValueError("Camera frame dimensions changed during the visit.")
            captured = started + timedelta(milliseconds=offset)
            frame = {"id": f"frame-{i:04d}", "offsetMs": offset, "capturedAtUtc": utc_text(captured),
                     "image": payload, "detections": predict(session, evidence, min_score)}
            byte_count += len(json_bytes(frame)) + 1
            if byte_count > MAX_REPORT:
                raise ValueError("Evidence exceeds 24 MiB. Reduce the frame count or use shorter visits.")
            report["frames"].append(frame)
        if not report["frames"]:
            raise ValueError("The capture had no decodable video frames.")
        final = os.fstat(handle.fileno())
        if (final.st_size, final.st_ctime_ns) != (initial.st_size, initial.st_ctime_ns):
            raise ValueError("The source file changed during inference.")
    return report


def write_report(data, path):
    """Link the complete report into place without racing or overwriting existing evidence."""
    path = Path(path)
    with NamedTemporaryFile(dir=path.parent, prefix=".observations-") as temp:
        temp.write(json_bytes(data))
        temp.flush()
        os.link(temp.name, path)
