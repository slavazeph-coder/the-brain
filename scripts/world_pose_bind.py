#!/usr/bin/env python3
"""Bind one synthetic Blender wrist projection to a decoded video capture."""
import argparse
import hashlib
import json
from pathlib import Path

if __package__:
    from . import world_pose_benchmark as pose
else:
    import world_pose_benchmark as pose


WRISTS = {"LeftHand": 9, "RightHand": 10}
require = pose.require


def bind(capture_path, projection_path, motion_path, min_score=.4, fraction=.1):
    capture, capture_sha = pose.read(capture_path)
    scene, scene_sha = pose.read(projection_path)
    motion, motion_sha = pose.read(motion_path)
    require(capture["schema"] == "brainsnn.native-capture.v1" and
            pose.identifier(capture["cameraId"]) and pose.digest(capture["sourceSha256"]),
            "native capture receipt required")
    require(scene["schema"] == "brainsnn.human-projection.v1" and
            scene["simulationOnly"] is True and scene["singleSubject"] is True and
            scene["sourceSha256"] == capture["sourceSha256"], "rendered video mismatch")
    require(pose.number(min_score) and 0 < min_score <= 1 and
            pose.number(fraction) and 0 < fraction <= .2, "invalid score or PCK threshold")
    project = pose.projection(scene, motion, motion_sha, set(WRISTS))
    width, height, rate = scene["width"], scene["height"], scene["rateHz"]
    require(all(type(n) is int and 16 <= n <= 1920 for n in (width, height))
            and width*height <= 1920*1080, "invalid render dimensions")
    require(pose.number(rate) and rate == motion["rateHz"], "render and motion rates differ")
    frames, renders = capture["frames"], scene["frames"]
    require(type(renders) is list and 2 <= len(renders) <= 1800 and
            scene["motionStartFrame"] + len(renders) <= len(motion["jointsM"]) and
            type(frames) is list and 2 <= len(frames) <= min(300, len(renders)),
            "invalid capture or render length")

    labels = dict(schema=pose.LABELS, syntheticOnly=True, singleSubject=True,
                  cameraId=capture["cameraId"], sourceSha256=capture["sourceSha256"],
                  captureSha256=capture_sha, projectionSha256=scene_sha,
                  motionSha256=motion_sha, motionStartFrame=scene["motionStartFrame"],
                  projectionPx=scene["projectionPx"], jointMap=WRISTS.copy(),
                  minPoseScore=min_score, pckFraction=fraction, frames=[])
    root = Path(capture_path).resolve().parent
    last = -1
    visible = 0
    for index, frame in enumerate(frames):
        src, time = frame["sourceIndex"], frame["videoTimeS"]
        require(type(frame["index"]) is int and frame["index"] == index and
                type(src) is int and last < src < len(renders) and
                pose.number(time) and (index or (src == 0 and time == 0)) and
                abs(time-src/rate) <= min(.001, .25/rate), "capture sampling mismatch")
        last = src
        require(type(frame["width"]) is int and type(frame["height"]) is int and
                (frame["width"], frame["height"]) == (width, height), "capture dimensions differ")
        name = f"{index:06d}.jpg"
        image = root/name
        require(frame["file"] == name and image.is_file() and not image.is_symlink() and
                0 < image.stat().st_size <= 16*1024**2 and
                hashlib.sha256(image.read_bytes()).hexdigest() == frame["frameSha256"],
                "decoded frame missing or changed")
        ref = renders[src]
        require(type(ref["index"]) is int and ref["index"] == src and
                pose.number(ref["videoTimeS"]) and abs(ref["videoTimeS"]-src/rate) <= 1e-6,
                "render frame mismatch")
        scale, joints = ref["personScalePx"], ref["joints"]
        require(pose.number(scale) and 0 < scale <= max(width, height) and
                type(joints) is dict and joints.keys() == WRISTS.keys(), "wrist labels required")
        for name, state in joints.items():
            require(state in ("visible", "occluded", "outside") and
                    pose.in_image(project(name, time), width, height) == (state != "outside"),
                    "invalid wrist visibility or projection")
            visible += int(state == "visible")
        labels["frames"].append(dict(index=index, frameSha256=frame["frameSha256"],
                                     videoTimeS=time, personScalePx=scale, joints=joints))
    require(visible > 0, "no visible wrist samples in selected capture")
    return labels


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("capture", type=Path)
    parser.add_argument("projection", type=Path)
    parser.add_argument("motion", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--min-score", type=float, default=.4)
    parser.add_argument("--pck-fraction", type=float, default=.1)
    args = parser.parse_args(argv)
    try:
        labels = bind(args.capture, args.projection, args.motion, args.min_score, args.pck_fraction)
        payload = json.dumps(labels, indent=2, sort_keys=True, allow_nan=False)
        with args.output.open("x", encoding="utf-8") as stream:
            stream.write(payload + "\n")
    except (ValueError, OSError, KeyError, TypeError, RecursionError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
