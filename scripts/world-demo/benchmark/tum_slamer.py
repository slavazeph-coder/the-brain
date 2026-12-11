"""Check a completed BrainSNN SLAMer replay against six reserved Freiburg3 poses and depth maps."""
import argparse
import json
from pathlib import Path

import numpy as np
from PIL import Image

from tum_sparse_track import REFERENCE, check_sources, comparison, summary
from robotics.world_worker.benchmark_eth3d import read_ply_xyz


def optical_depth_errors(cloud, camera, intrinsics, depth, scale):
    """Compare the nearest projected point per occupied pixel to registered optical depth."""
    rotation, translation = camera[:, :3], camera[:, 3]
    view = cloud @ rotation.T + translation
    view = view[view[:, 2] > 0]
    fx, fy, cx, cy = intrinsics
    x = view[:, 0] * fx / view[:, 2] + cx
    y = view[:, 1] * fy / view[:, 2] + cy
    height, width = depth.shape
    inside = (x >= -.5) & (y >= -.5) & (x < width - .5) & (y < height - .5)
    uv = ((y[inside] + .5).astype(int), (x[inside] + .5).astype(int))
    predicted = np.full((height, width), np.inf)
    np.minimum.at(predicted, uv, view[inside, 2] * scale)
    valid = np.isfinite(predicted) & (depth > 0)
    return abs(predicted[valid] - depth[valid])


def evaluate(directory, case, run, method="slamer-v2"):
    reference = comparison.read_json(REFERENCE)
    capture = comparison.validate_capture(case)
    check_sources(capture, reference, directory)
    outer = comparison.read_json(run / "run.json")
    if outer["captureSha256"] != capture["captureSha256"]:
        raise ValueError("Run belongs to a different capture.")
    row = next((r for r in outer["runs"] if r["engine"] == method), None)
    if row is None or row["status"] != "completed":
        raise ValueError(f"A completed {method} comparison run is required.")
    engine, cameras = comparison.completed_cameras(run, row, capture)
    preview = engine["detail"]["preview"]
    cloud_path = run / method / "points.ply"
    if preview["sha256"] != comparison.sha(cloud_path):
        raise ValueError("Sparse cloud bytes differ from the completed benchmark.")
    points = read_ply_xyz(cloud_path)
    dense_preview = engine["detail"].get("dense", {}).get("cloud")
    dense_points = None
    if dense_preview:
        dense_path = run / method / "dense.ply"
        if dense_preview["sha256"] != comparison.sha(dense_path):
            raise ValueError("Dense cloud bytes differ from the completed benchmark.")
        dense_points = read_ply_xyz(dense_path)
    ledger = {r["image"]: r for r in cameras["frames"]}
    indices = [i for i, frame in enumerate(capture["frames"]) if frame["image"] in ledger]
    report = {
        "dataset": reference["dataset"], "engine": method, "sourceArchive": reference["archiveUrl"],
        "referenceSha256": comparison.sha(REFERENCE), "captureSha256": capture["captureSha256"],
        "cameraLedgerSha256": engine["cameras"]["sha256"], "sparseCloudSha256": preview["sha256"],
        "inputFrames": len(capture["frames"]), "registeredIndices": indices, "sparsePoints": len(points),
        "scaleProtocol": "Rigid origin and orientation from mocap frame 0. One post-hoc scale from the mocap displacement between frames 0 and 2.",
        "depthProtocol": "Nearest projected point per image pixel with nonzero registered Kinect optical depth, scored separately for each cloud. All six depth maps withheld until scoring. Includes occlusion disagreements. The same point may project into multiple frames.",
        "inputModality": "Kinect RGB", "nativeScale": "arbitrary",
        "reconstructionIntrinsics": (engine["detail"]["intrinsics"] if method == "slamer-v2"
                                     else "estimated SIMPLE_RADIAL cameras"),
        "depthProjectionIntrinsics": "Published undistorted Freiburg3 calibration for both outputs.",
        "coldProcessSeconds": row["coldWallSeconds"], "dependencies": engine["detail"]["dependencies"],
        "implementation": engine["detail"].get("implementation"),
        "physicalDoorwayValidated": False,
    }
    if not {0, 2}.issubset(indices):
        return {**report, "status": "insufficient-registered-anchors"}
    parameters = [reference["rgbCamera"][key] for key in ("fx", "fy", "cx", "cy")]
    predicted, truth = {}, {}
    for i in indices:
        entry = ledger[capture["frames"][i]["image"]]
        if method == "slamer-v2":
            if (entry["imageSha256"] != capture["frames"][i]["sha256"]
                    or entry["camera"]["params"] != engine["detail"]["intrinsics"]["params"]):
                raise ValueError("SLAMer cameras differ from the run's frames or declared intrinsics.")
            if not np.array_equal(entry["preparedToCameraPixelCenter"], np.eye(3)):
                raise ValueError("Freiburg3 depth scoring expects the exact prepared raster.")
        predicted[i] = np.linalg.inv(np.vstack([entry["cam_from_world"], [0., 0., 0., 1.]]))
        truth[i] = np.array(reference["frames"][i]["worldFromCamera"])
    pred_baseline = np.linalg.norm(predicted[2][:3, 3] - predicted[0][:3, 3])
    ref_baseline = np.linalg.norm(truth[2][:3, 3] - truth[0][:3, 3])
    if pred_baseline < 1e-8:
        return {**report, "status": "degenerate-scale-baseline"}
    scale = float(ref_baseline / pred_baseline)
    align_rotation = truth[0][:3, :3] @ predicted[0][:3, :3].T
    positions, rotations, errors, dense_errors = [], [], [], []
    for i in indices:
        if i >= 3:
            delta_est = align_rotation @ (predicted[i][:3, 3] - predicted[0][:3, 3])
            positions.append(float(np.linalg.norm(scale * delta_est - (truth[i][:3, 3] - truth[0][:3, 3]))))
        if i - 1 in predicted:
            turn_est = predicted[i - 1][:3, :3].T @ predicted[i][:3, :3]
            turn_ref = truth[i - 1][:3, :3].T @ truth[i][:3, :3]
            angle = np.arccos(np.clip((np.trace(turn_ref.T @ turn_est) - 1) / 2, -1, 1))
            rotations.append(float(np.degrees(angle)))
        depth_path = directory / f"depth-{i}.png"
        if comparison.sha(depth_path) != reference["frames"][i]["depthSha256"]:
            raise ValueError("Registered depth image differs from the published reference.")
        with Image.open(depth_path) as image:
            if image.size != (640, 480):
                raise ValueError("Unexpected sensor raster.")
            depth = np.asarray(image, dtype=float) / 5000
        matrix = np.asarray(ledger[capture["frames"][i]["image"]]["cam_from_world"])
        errors.extend(optical_depth_errors(points, matrix, parameters, depth, scale))
        if dense_points is not None:
            dense_errors.extend(optical_depth_errors(dense_points, matrix, parameters, depth, scale))
    return {**report, "status": "scored", "anchorBaselineMeters": float(ref_baseline),
            "alignedMetersPerUnit": scale,
            "heldOutCameraCenterErrorsMeters": summary(positions) if positions else None,
            "adjacentRotationErrorsDegrees": summary(rotations) if rotations else None,
            "sparseOpticalDepthErrorsMeters": summary(errors) if errors else None,
            "denseCloudSha256": dense_preview["sha256"] if dense_preview else None,
            "densePoints": len(dense_points) if dense_points is not None else 0,
            "denseOpticalDepthErrorsMeters": summary(dense_errors) if dense_errors else None}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("capture_directory", type=Path)
    parser.add_argument("case", type=Path)
    parser.add_argument("run", type=Path)
    parser.add_argument("--engine", choices=("slamer-v2", "colmap"), default="slamer-v2")
    args = parser.parse_args()
    print(json.dumps(evaluate(args.capture_directory, args.case, args.run, args.engine), indent=2, allow_nan=False))
