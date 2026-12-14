"""Local consistency check for an aligned, rectified overhead view.

The entire work surface must fill the image. Marker centroids check an existing
revision, never silently move a target or clear an occluded obstacle.
"""

import base64
from hashlib import sha256
from io import BytesIO
from math import dist

import numpy as np
from PIL import Image


def decode(value, size=None):
    try:
        raw = base64.b64decode(value, validate=True)
        with Image.open(BytesIO(raw), formats=["PNG", "JPEG"]) as image:
            w, h = image.size
            if (size and image.size != size) or not (
                32 <= min(w, h) and max(w, h) <= 1024
            ):
                raise ValueError("Image bounds")
            if (
                image.mode != "RGB"
                or image.getexif().get(274, 1) != 1
                or getattr(image, "n_frames", 1) != 1
                or "transparency" in image.info
            ):
                raise ValueError("Image format")
            return np.array(image, dtype=np.uint8, copy=True), sha256(raw).hexdigest()
    except (ValueError, OSError, SyntaxError, Image.DecompressionBombError) as exc:
        raise ValueError(
            "Expected one upright RGB PNG or JPEG in the profile's size range"
        ) from exc


def check_overhead(frame, scene):
    rgb, digest = decode(frame)
    h, w = rgb.shape[:2]
    width, depth, _ = scene["bounds"]
    if abs((w / h) / (width / depth) - 1) > 0.02:
        raise ValueError("Rectify the overhead frame to the workspace proportions")
    r, g, b = np.moveaxis(rgb, -1, 0)
    markers = {
        "pick": (r > 180) & (b < 80) & (g < 80),
        "place": (b > 180) & (r < 80) & (g < 80),
    }
    report = {
        "frame_sha256": digest,
        "size": [w, h],
        "method": "overhead-red-blue/v1",
        "current": True,
        "measurements": {},
    }
    for name, mask in markers.items():
        y, x = np.nonzero(mask)
        # Require one compact, interior patch. No averaging of separated targets.
        if (
            not 9 <= len(x) <= w * h * 0.04
            or x.min() == 0
            or x.max() == w - 1
            or y.min() == 0
            or y.max() == h - 1
            or len(x) < 0.65 * (np.ptp(x) + 1) * (np.ptp(y) + 1)
        ):
            raise ValueError(
                "Ambiguous or missing marker. Recapture the overhead frame."
            )
        # Reject disconnected patches even if they have a dense bounding box.
        todo = [(int(y[0]), int(x[0]))]
        mask[todo[0]] = False
        count = 0
        while todo:
            i, j = todo.pop()
            count += 1
            for idx in ((i - 1, j), (i + 1, j), (i, j - 1), (i, j + 1)):
                if mask[idx]:
                    mask[idx] = False
                    todo.append(idx)
        if count != len(x):
            raise ValueError("Multiple markers of one color")
        point = [
            float((x.mean() + 0.5) * width / w),
            float((h - y.mean() - 0.5) * depth / h),
        ]
        error = dist(point, scene[name][:2])
        report["measurements"][name] = {"xy_m": point, "offset_m": error}
        tolerance = min(0.01, scene["radius"] * 0.5)
        report["tolerance_m"] = tolerance
        if max(width / w, depth / h) > tolerance or error > tolerance:
            report["current"] = False
    return report
