"""Replay 32 uniform RGB frames of CaryX AI's EM1-0005 iPhone 12 Pro table capture."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import sys
import zipfile

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
from robotics.world_worker import reconstruction_comparison as comparison
from robotics.world_worker import slamer_holdout


REVISION = "a285cd1249fe9762085713a1c796ab68b1810ac2"
SOURCE = (f"https://huggingface.co/datasets/CaryxAI/everyday-manipulation-3d-raw/"
          f"resolve/{REVISION}/clips/D1/EM1-0005.r3d")
ARCHIVE_SHA = "c9636eb8f79c206e73e3d1104ae9c93acd28d1bf85f02a13d086f83caead7419"
RESERVED = (8, 16, 24)


def compare_arkit(archive, selected, capture, run_dir, row):
    """Compare post-run camera motion to the phone's own VIO in its local frame."""
    from scipy.spatial.transform import Rotation
    if row["status"] != "completed":
        return {"status": "mapping-failed"}
    _, cameras = comparison.completed_cameras(run_dir, row, capture)
    by_name = {c["image"]: c for c in cameras["frames"]}
    indices = [i for i, f in enumerate(capture["frames"]) if f["image"] in by_name]
    if not {0, 4}.issubset(indices):
        return {"status": "missing-calibration-poses"}
    poses = {}
    for i in indices:
        matrix = by_name[capture["frames"][i]["image"]]["cam_from_world"]
        poses[i] = np.linalg.inv(np.vstack((matrix, [0, 0, 0, 1])))
    with zipfile.ZipFile(archive) as source:
        reference = np.asarray(json.loads(source.read("metadata"))["poses"])[selected]
    centres = reference[:, 4:7]
    baseline = float(np.linalg.norm(centres[4] - centres[0]))
    native = np.linalg.norm(poses[4][:3, 3] - poses[0][:3, 3])
    if min(native, baseline) <= 1e-8:
        return {"status": "degenerate-calibration-baseline"}
    # ARKit worldFromCamera uses +Y up, +Z backwards. Map camera centres
    # through the first camera from the solver's +Y down, +Z forwards convention.
    rotation = Rotation.from_quat(reference[0, :4]).as_matrix() @ np.diag([1., -1., -1.]) @ poses[0][:3, :3].T
    scale = baseline / native
    errors = [np.linalg.norm(scale * rotation @ (poses[i][:3, 3] - poses[0][:3, 3]) - (centres[i] - centres[0]))
              for i in indices if i > 4]
    return {"status": "scored" if errors else "no-later-registered-poses",
            "reference": "Post-run comparison to the phone's ARKit estimate. External survey control unavailable.",
            "alignment": "Frame 0 fixes rotation and translation. Distance from sampled frame 0 to 4 fixes scale.",
            "baselineMeters": baseline, "scaleMetersPerUnit": float(scale), "laterScoredCentres": len(errors),
            "medianCentreDifferenceMeters": float(np.median(errors)) if errors else None,
            "p90CentreDifferenceMeters": float(np.percentile(errors, 90)) if errors else None,
            "maxCentreDifferenceMeters": float(max(errors)) if errors else None}


def evaluate(archive, output, *, checked=False):
    if comparison.sha(archive) != ARCHIVE_SHA:
        raise ValueError("Expected the pinned EM1-0005.r3d archive.")
    output.mkdir(parents=True, exist_ok=False)
    photos, case = output / "photos", output / "case"
    photos.mkdir()
    with zipfile.ZipFile(archive) as source:
        metadata = json.loads(source.read("metadata"))
        indices = sorted(int(m[1]) for name in source.namelist() if (m := re.fullmatch(r"rgbd/(\d+)\.jpg", name)))
        if indices != list(range(len(metadata["frameTimestamps"]))):
            raise ValueError("Source timestamps and ordered RGB frames do not match.")
        selected = comparison.sample_indices(len(indices), 32)
        for index in selected:
            (photos / f"{index:05d}.jpg").write_bytes(source.read(f"rgbd/{index}.jpg"))
        source_k = np.asarray(metadata["K"]).reshape(3, 3).T
        per_frame = np.asarray(metadata["perFrameIntrinsicCoeffs"])[selected]
        times = [metadata["frameTimestamps"][i] for i in selected]
    capture = comparison.prepare(photos=photos, out=case, frames=32)
    frames = capture["frames"]
    transform = np.array(frames[0]["sourceToFramePixelCenter"])
    if any(frame["sourceToFramePixelCenter"] != transform.tolist() for frame in frames):
        raise ValueError("Fixed prepared camera requires identical pixel transforms.")
    k = transform @ source_k
    if not np.allclose(k[[0, 1], [1, 0]], 0):
        raise ValueError("Expected an unrotated, zero-skew prepared pinhole camera.")
    intrinsics = [float(k[0, 0]), float(k[1, 1]), float(k[0, 2]), float(k[1, 2])]
    withheld = [frames[i]["image"] for i in RESERVED]
    if checked:
        from robotics.world_worker import slamer_checked
        report = slamer_checked.run_checked(case, output / "checked", holdout=withheld, intrinsics=intrinsics)
        return {"schema": "brainsnn.slamer-checked-iphone-replay.v1", "source": SOURCE,
                "attribution": "CaryX AI, Everyday Manipulation 3D raw, EM1-0005, CC BY 4.0",
                "archiveSha256": ARCHIVE_SHA, "captureSha256": capture["captureSha256"],
                "sampledSourceIndices": selected, "preparedFxFyCxCy": intrinsics,
                "sourcePoseOrDepthUsedForMapping": False, "scaleBasis": "arbitrary-units",
                "status": report["status"], "attempts": report["attempts"],
                "checkedSha256": comparison.sha(output / "checked/checked.json")}
    held = slamer_holdout.evaluate(case, withheld, intrinsics)
    comparison.write_json(output / "held-out.json", held)
    run = comparison.execute(case=case, out=output / "full", engines=["slamer-v2"], slamer_intrinsics=intrinsics)
    full = run["runs"][0]
    tracking_path = output / "full/slamer-v2/tracking.json"
    tracking = comparison.read_json(tracking_path) if tracking_path.is_file() else {}
    return {
        "schema": "brainsnn.slamer-iphone-replay.v1", "source": SOURCE,
        "attribution": "CaryX AI, Everyday Manipulation 3D raw, EM1-0005, CC BY 4.0",
        "archiveSha256": ARCHIVE_SHA, "device": "iPhone 12 Pro", "rawFrames": len(indices),
        "sampledSourceIndices": selected, "selectedTimeSeconds": [times[0], times[-1]],
        "sourceJpegSha256BySample": [s["sha256"] for s in capture["sources"]],
        "sourceJpegHashesSha256": hashlib.sha256(comparison.canonical([s["sha256"] for s in capture["sources"]])).hexdigest(),
        "preparedJpegHashesSha256": hashlib.sha256(comparison.canonical([f["sha256"] for f in frames])).hexdigest(),
        "captureSha256": capture["captureSha256"], "sourceSize": [metadata["w"], metadata["h"]],
        "preparedSize": [frames[0]["width"], frames[0]["height"]], "sourceToPreparedPixelCenters": transform.tolist(),
        "intrinsicsBasis": "Single Record3D clip K on prepared raster. Per-frame intrinsics drift recorded below.",
        "sourcePerFrameFxFyCxCyRangePx": np.ptp(per_frame, axis=0).tolist(), "preparedFxFyCxCy": intrinsics,
        "sourcePoseOrDepthUsedForMapping": False, "scaleBasis": "arbitrary-units",
        "heldOutIndices": list(RESERVED), "heldOutRunSha256": comparison.sha(output / "held-out.json"),
        "heldOutMappingFrames": len(held["mappingFrames"]), "heldOutMappingRegistered": held["mappingFramesRegistered"],
        "heldOutMapPoints": held["mapPoints"], "heldOutViews": held["heldoutViews"],
        "fullMappingStatus": full["status"], "fullMappingSeconds": full["coldWallSeconds"],
        "fullMappingRegistered": sum(r["registered"] for r in tracking.get("inputs", [])),
        "fullRunSha256": full.get("engineResultSha256"), "implementation": tracking.get("implementation"),
        "sparsePoints": full.get("result", {}).get("detail", {}).get("points"),
        "stereoStatus": tracking.get("dense", {}).get("status"),
        "stereoPoints": tracking.get("dense", {}).get("points"), "physicalDimensionsValidated": False,
        "phoneTrajectoryComparison": compare_arkit(archive, selected, capture, output / "full", full),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path, help="Pinned EM1-0005.r3d from the CaryX AI dataset")
    parser.add_argument("output", type=Path, help="Fresh directory for frozen cases, reports and output geometry")
    parser.add_argument("--checked", action="store_true", help="Replay the selection and refusal checks on the same split")
    args = parser.parse_args()
    result = evaluate(args.archive, args.output, checked=args.checked)
    comparison.write_json(args.output / "iphone-score.json", result)
    print(json.dumps(result, indent=2, allow_nan=False))
