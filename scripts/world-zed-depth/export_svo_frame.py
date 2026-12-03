#!/usr/bin/env python3
"""Export one frame of a local ZED recording as a World Builder review bundle."""
import argparse
import hashlib
import json
import os
import stat
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

import numpy as np

from export_frame import bounded_shape, convert


MAX_RECORDING_BYTES = 16 * 1024**3
MAX_FRAME_INDEX = 10_000_000  # World Builder depth sequence limit.


def snapshot_recording(source, snapshot):
    """Hash the exact private copy the SDK opens, irrespective of later changes to the path."""
    digest = hashlib.sha256()
    flags = os.O_RDONLY | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_BINARY", 0)
    with os.fdopen(os.open(source, flags), "rb") as reader:
        before = os.fstat(reader.fileno())
        if not stat.S_ISREG(before.st_mode) or not 0 < before.st_size <= MAX_RECORDING_BYTES:
            raise ValueError("Use a nonempty local SVO/SVO2 file of up to 16 GiB.")
        size = 0
        with snapshot.open("xb") as writer:
            for chunk in iter(lambda: reader.read(1024 * 1024), b""):
                size += len(chunk)
                if size > before.st_size:
                    raise ValueError("Recording grew during the snapshot.")
                digest.update(chunk)
                writer.write(chunk)
        after = os.fstat(reader.fileno())
        if (size != before.st_size or size != after.st_size or
                (before.st_mtime_ns, before.st_ctime_ns) != (after.st_mtime_ns, after.st_ctime_ns)):
            raise ValueError("Recording changed during the snapshot.")
    return {"name": source.name, "bytes": size, "sha256": digest.hexdigest()}


def read_sdk_frame(sl, snapshot, raw, frame, units, mode):
    if mode == "NEURAL_MAX":
        status = sl.check_ai_model_status(sl.AI_MODELS.NEURAL_MAX_DEPTH, 0)
        if not (status["downloaded"] and status["optimized"]):
            raise ValueError("Prepare the Neural Max model on SDK GPU 0 before replay.")
    init = sl.InitParameters()
    init.set_from_svo_file(str(snapshot))
    init.svo_real_time_mode = False
    init.sdk_gpu_id = 0
    init.depth_stabilization = 0
    init.coordinate_units = {"m": sl.UNIT.METER, "mm": sl.UNIT.MILLIMETER}[units]
    init.depth_mode = getattr(sl.DEPTH_MODE, mode)
    runtime = sl.RuntimeParameters(enable_fill_mode=False, confidence_threshold=100,
                                   texture_confidence_threshold=100, remove_saturated_areas=True)

    def require_success(status, action):
        if status != sl.ERROR_CODE.SUCCESS:
            raise RuntimeError(f"ZED SDK could not {action}: {status}")

    camera = sl.Camera()
    try:
        require_success(camera.open(init), "open recording")
        effective = camera.get_init_parameters()
        if effective.depth_mode != init.depth_mode or effective.coordinate_units != init.coordinate_units:
            raise ValueError("Active SDK depth mode or units differ from the requested configuration.")
        count = camera.get_svo_number_of_frames()
        if not 0 <= frame < count:
            raise ValueError(f"Frame {frame} is outside the recording's {count} frames.")
        require_success(camera.set_svo_position(frame), "seek to frame")
        require_success(camera.grab(runtime), "grab the requested frame")
        if camera.get_svo_position() != frame:
            raise ValueError("The SDK returned a different SVO frame after seeking.")
        timestamp_ns = camera.get_timestamp(sl.TIME_REFERENCE.IMAGE).get_nanoseconds()

        config = camera.get_camera_information().camera_configuration
        shape = (config.resolution.height, config.resolution.width)
        bounded_shape(shape, np.dtype("float32"), "depth.npy")
        depth, confidence = sl.Mat(), sl.Mat()
        require_success(camera.retrieve_measure(depth, sl.MEASURE.DEPTH), "retrieve depth")
        require_success(camera.retrieve_measure(confidence, sl.MEASURE.CONFIDENCE), "retrieve confidence")
        arrays = {}
        for name, mat in (("depth", depth), ("confidence", confidence)):
            array = mat.get_data()
            if array.shape != shape or array.dtype != np.float32:
                raise ValueError(f"{name} must be a float32 raster at the rectified-left resolution.")
            if array.strides != (mat.get_step_bytes(), array.itemsize):
                raise ValueError(f"The SDK NumPy view does not match the {name} row stride.")
            arrays[name] = array
        left = config.calibration_parameters.left_cam
        np.savez(raw, **arrays, camera=np.array([left.fx, left.fy, left.cx, left.cy], dtype=np.float64))
        return {
            "index": frame, "recordingFrameCount": count,
            "imageTimestampNs": str(timestamp_ns) if timestamp_ns > 0 else None,
            "sdkVersion": camera.get_sdk_version(), "depthMode": mode, "units": units,
            "width": shape[1], "height": shape[0], "depthStabilization": 0,
            "confidenceThreshold": 100, "textureConfidenceThreshold": 100,
            "fillMode": False, "removeSaturatedAreas": True,
        }
    finally:
        camera.close()


def write_bundle(sl, source, output, frame, units, capture_origin, mode):
    if source.suffix.lower() not in {".svo", ".svo2"} or output.suffix.lower() != ".zip":
        raise ValueError("Choose a local .svo or .svo2 recording and a new .zip output.")
    if not 0 <= frame <= MAX_FRAME_INDEX:
        raise ValueError(f"Frame index must be between 0 and {MAX_FRAME_INDEX}.")
    if capture_origin not in {"recorded", "simulated", "unspecified"}:
        raise ValueError("Declare the capture origin.")
    if units not in {"m", "mm"} or mode not in {"NEURAL_MAX", "PERFORMANCE"}:
        raise ValueError("Choose a supported unit and SDK depth mode.")
    if os.path.lexists(output):
        raise FileExistsError(f"Output already exists: {output}")
    with TemporaryDirectory(dir=output.parent, prefix=".zed-frame-") as tmp:
        stage = Path(tmp)
        snapshot = stage / ("input" + source.suffix.lower())
        recording = snapshot_recording(source, snapshot)
        raw = stage / "frame.npz"
        metadata = read_sdk_frame(sl, snapshot, raw, frame, units, mode)
        review = convert(raw, units, capture_origin, metadata["sdkVersion"], mode)
        review["frames"][0]["index"] = frame
        encoded = (json.dumps(review, allow_nan=False, separators=(",", ":")) + "\n").encode()
        receipt = {
            "schema": "brainsnn.zed-svo-frame/v1", "recording": recording,
            "captureOrigin": capture_origin, "frame": metadata,
            "artifacts": {"frame.npz": review["source"]["sha256"],
                          "review.json": hashlib.sha256(encoded).hexdigest()},
        }
        archive = stage / "bundle.zip"
        with ZipFile(archive, "x") as bundle:
            bundle.write(raw, "frame.npz")
            bundle.writestr("review.json", encoded)
            bundle.writestr("receipt.json", json.dumps(receipt, allow_nan=False, indent=2) + "\n")
        # Publish only the complete archive. A concurrent writer keeps its own output.
        os.link(archive, output)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("--frame", required=True, type=int, help="zero-based SVO frame index")
    parser.add_argument("--capture-origin", required=True, choices=("recorded", "simulated", "unspecified"))
    parser.add_argument("--units", choices=("m", "mm"), default="m")
    parser.add_argument("--depth-mode", choices=("NEURAL_MAX", "PERFORMANCE"), default="NEURAL_MAX")
    parser.add_argument("--out", required=True, type=Path, help="new ZIP with frame.npz, review.json and receipt.json")
    args = parser.parse_args()
    try:
        import pyzed.sl as sl
        write_bundle(sl, args.source, args.out, args.frame, args.units, args.capture_origin, args.depth_mode)
    except ImportError as error:
        parser.error(f"Install the official ZED SDK 5.6 and matching pyzed on the GPU host: {error}")
    except (AttributeError, OSError, RuntimeError, ValueError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
