"""Pinned WALDO 4.1-S ONNX inference for fixed-camera site observations."""

import hashlib
import math
import os
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.request import urlopen

MODEL_ID = "MirilAI/WALDO41-YOLOv26"
REVISION = "75add1ffe4cdb55e7519eccb5c58cf6e1ae44bb3"
MODEL_SHA256 = "03026e4b13f90cc2bac6d6d6ff422f921c67d78b6bb67ae00c32723d97de7aaf"
MODEL_BYTES = 37_951_851
MODEL_FILE = "waldo41-yolov26s-p2-obnubilated.onnx"
MODEL_URL = f"https://huggingface.co/{MODEL_ID}/resolve/{REVISION}/onnx/{MODEL_FILE}"
LABELS = ("LightVehicle", "Person", "Building", "UPole", "Boat", "Bike",
          "Container", "Truck", "Gastank", "Digger", "Solarpanels", "Bus")
PROVIDERS = {"cpu": "CPUExecutionProvider", "cuda": "CUDAExecutionProvider"}


def model_bytes(path):
    with Path(path).open("rb") as handle:
        data = handle.read(MODEL_BYTES + 1)
    if len(data) != MODEL_BYTES or hashlib.sha256(data).hexdigest() != MODEL_SHA256:
        raise ValueError("Unexpected model size or SHA-256. Use the pinned WALDO 4.1-S ONNX file.")
    return data


def fetch_model(path):
    """The sole network operation. Publish complete verified bytes without overwriting local files."""
    path = Path(path)
    if path.exists():
        model_bytes(path)
        return
    with NamedTemporaryFile(dir=path.parent, prefix=".waldo-") as temp:
        total = 0
        with urlopen(MODEL_URL, timeout=40) as response:
            while chunk := response.read(1024 * 1024):
                total += len(chunk)
                if total > MODEL_BYTES:
                    raise ValueError("Downloaded model exceeds pinned size.")
                temp.write(chunk)
        temp.flush()
        model_bytes(temp.name)
        try:
            os.link(temp.name, path)
        except FileExistsError:
            model_bytes(path)


def session_for(path, provider):
    import onnxruntime as ort

    backend = PROVIDERS[provider]
    if backend not in ort.get_available_providers():
        raise ValueError(f"{backend} is unavailable. Install the matching ONNX Runtime and drivers.")
    options = ort.SessionOptions()
    options.intra_op_num_threads = min(4, os.cpu_count() or 1)
    session = ort.InferenceSession(model_bytes(path), sess_options=options, providers=[backend])
    if session.get_providers()[0] != backend:
        raise ValueError(f"ONNX Runtime could not initialize {backend}.")
    session.disable_fallback()
    return session


def predict(session, image, min_score):
    """Follow MirilAI's centered Pillow letterbox, RGB normalization and end-to-end xyxy output."""
    import numpy as np
    from PIL import Image

    side = 640
    width, height = image.size
    scale = min(side / width, side / height)
    dims = (max(1, round(width * scale)), max(1, round(height * scale)))
    left, top = (round((side - dim) / 2) for dim in dims)
    canvas = Image.new("RGB", (side, side), (114, 114, 114))
    canvas.paste(image.resize(dims, Image.Resampling.BILINEAR), (left, top))
    tensor = np.ascontiguousarray((np.asarray(canvas, dtype=np.float32) / 255).transpose(2, 0, 1)[None])
    output = session.run(["output0"], {"images": tensor})[0]
    if output.shape != (1, 300, 6) or not np.isfinite(output).all():
        raise ValueError("Unexpected detector output shape or non-finite values.")
    boxes = []
    for x1, y1, x2, y2, score, cls in output[0]:
        score = float(score)
        if not 0 <= score <= 1:
            raise ValueError("Invalid detector confidence.")
        if score < min_score:
            continue
        cls = float(cls)
        if not cls.is_integer() or not 0 <= cls < len(LABELS):
            raise ValueError("Invalid detector class ID.")
        box = [min(1.0, max(0.0, (float(value) - offset) / (scale * size)))
               for value, offset, size in ((x1, left, width), (y1, top, height),
                                           (x2, left, width), (y2, top, height))]
        if box[0] < box[2] and box[1] < box[3]:
            boxes.append({"classId": int(cls), "label": LABELS[int(cls)], "score": score, "box": box})
    return boxes


def model_info(provider, min_score):
    if not isinstance(provider, str) or provider not in PROVIDERS:
        raise ValueError("Expected a cpu or cuda provider.")
    if type(min_score) not in (float, int) or not math.isfinite(min_score) or not 0 < min_score <= 1:
        raise ValueError("min-score must be greater than zero and at most one.")
    return {"id": MODEL_ID, "variant": "S", "revision": REVISION, "sha256": MODEL_SHA256,
            "provider": PROVIDERS[provider], "minScore": min_score}
