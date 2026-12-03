#!/usr/bin/env python3
"""Convert one retained rectified ZED SDK sample into a World Builder depth review."""

import argparse
import hashlib
import json
import math
from pathlib import Path
from tempfile import TemporaryFile
from zipfile import BadZipFile, ZipFile

import numpy as np
from numpy.lib import format as npy


MAX_PIXELS = 24_000_000
MAX_GRID_EDGE = 160
MAX_SOURCE_BYTES = MAX_PIXELS * 8 + 64 * 1024
MAX_HEADER = 1024
FEATURES = {"depth.npy", "confidence.npy", "camera.npy"}


def bounded_shape(shape, dtype, name):
    if name == "camera.npy":
        if shape != (4,) or dtype.kind != "f" or dtype.itemsize not in (4, 8):
            raise ValueError("camera must contain floating-point fx, fy, cx and cy.")
    elif (
        len(shape) != 2
        or not all(1 <= edge <= MAX_GRID_EDGE * 1000 for edge in shape)
        or math.prod(shape) > MAX_PIXELS
        or dtype.kind != "f"
        or dtype.itemsize != 4
    ):
        raise ValueError(f"{name} must be a two-dimensional float32 raster up to 24 megapixels.")


def read_array(bundle, name):
    member = bundle.getinfo(name)
    with bundle.open(member) as stream:
        version = npy.read_magic(stream)
        if version == (1, 0):
            shape, fortran, dtype = npy.read_array_header_1_0(stream, max_header_size=MAX_HEADER)
        elif version == (2, 0):
            shape, fortran, dtype = npy.read_array_header_2_0(stream, max_header_size=MAX_HEADER)
        else:
            raise ValueError("Use ordinary non-structured NumPy arrays written by numpy.savez.")
        bounded_shape(shape, dtype, name)
        size = math.prod(shape) * dtype.itemsize
        if member.file_size - stream.tell() != size:
            raise ValueError(f"{name} data length does not match its NumPy header.")
        payload = stream.read(size)
        if len(payload) != size:
            raise ValueError(f"{name} contains incomplete raster data.")
        return np.frombuffer(payload, dtype=dtype).reshape(shape, order="F" if fortran else "C")


def read_frame(path):
    digest = hashlib.sha256()
    with path.open("rb") as reader, TemporaryFile() as snapshot:
        total = 0
        for chunk in iter(lambda: reader.read(1024 * 1024), b""):
            total += len(chunk)
            if total > MAX_SOURCE_BYTES:
                raise ValueError("Use one depth and confidence sample up to 24 megapixels.")
            digest.update(chunk)
            snapshot.write(chunk)
        snapshot.seek(0)
        with ZipFile(snapshot) as bundle:
            members = bundle.infolist()
            if len(members) != len(FEATURES) or {item.filename for item in members} != FEATURES:
                raise ValueError("The NPZ must contain exactly depth, confidence and camera arrays.")
            if sum(item.file_size for item in members) > MAX_SOURCE_BYTES:
                raise ValueError("The decompressed depth and confidence rasters exceed the source limit.")
            depth = read_array(bundle, "depth.npy")
            confidence = read_array(bundle, "confidence.npy")
            camera = read_array(bundle, "camera.npy")
    return digest.hexdigest(), depth, confidence, camera


def convert(path, units, capture_origin, sdk_version="", depth_mode=""):
    if units not in ("m", "mm") or capture_origin not in ("recorded", "simulated", "unspecified"):
        raise ValueError("Choose original m or mm units and a declared capture origin.")
    source_sha, depth, confidence, intrinsics = read_frame(path)
    if depth.shape != confidence.shape:
        raise ValueError("Depth and confidence must use the same rectified-left raster.")

    sensor_height, sensor_width = depth.shape
    stride = math.ceil(max(depth.shape) / MAX_GRID_EDGE)
    sample = depth[::stride, ::stride].astype(np.float64)
    if units == "mm":
        sample /= 1000
    scores = confidence[::stride, ::stride]
    height, width = sample.shape
    fx, fy, cx, cy = (float(value) / stride for value in intrinsics)
    if not (.01 <= fx <= 1e6 and .01 <= fy <= 1e6 and abs(cx) <= width * 2 and abs(cy) <= height * 2):
        raise ValueError("Use finite rectified-left pinhole intrinsics at the depth raster resolution.")

    return {
        "schema": "brainsnn.depth-sequence.v1",
        "engine": "zed-sdk-depth",
        "source": {"kind": "sensor-frame", "name": path.name[:240], "sha256": source_sha},
        "model": {"repo": "StereoLabs ZED SDK", "license": "External SDK terms",
                  "revision": sdk_version[:100], "variant": depth_mode[:80]},
        "units": "m",
        "coordinateFrame": "camera-x-right-y-down-z-forward",
        "depthConvention": "camera-z",
        "scale": {"basis": "sensor-reported", "verified": False},
        "registration": {"available": False},
        "temporal": {"mode": "external-sensor-frame"},
        "provenance": {"inferenceExecuted": False, "producerAttested": False},
        "zed": {"calibration": "sdk-rectified-left", "captureOrigin": capture_origin,
                "originalUnits": units, "samplingStride": stride},
        "frames": [{
            "index": 0, "timeSeconds": None, "timestampBasis": "not-available",
            "width": width, "height": height, "inputWidth": sensor_width, "inputHeight": sensor_height,
            "camera": {"fx": fx, "fy": fy, "cx": cx, "cy": cy},
            "depth": [float(z) if math.isfinite(z) and 0 < z <= 1000 else None for z in sample.flat],
            "zedConfidence": [float(s) if math.isfinite(s) and 0 <= s <= 100 else None for s in scores.flat],
        }],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="NPZ with same-frame depth, confidence and camera arrays")
    parser.add_argument("--out", required=True, type=Path, help="new BrainSNN depth-sequence JSON")
    parser.add_argument("--units", required=True, choices=("m", "mm"))
    parser.add_argument("--capture-origin", required=True, choices=("recorded", "simulated", "unspecified"))
    parser.add_argument("--sdk-version", default="")
    parser.add_argument("--depth-mode", default="")
    args = parser.parse_args()
    try:
        result = convert(args.source, args.units, args.capture_origin, args.sdk_version, args.depth_mode)
        with args.out.open("x", encoding="utf-8") as output:
            json.dump(result, output, allow_nan=False, separators=(",", ":"))
            output.write("\n")
    except (OSError, ValueError, EOFError, BadZipFile, NotImplementedError, RuntimeError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
