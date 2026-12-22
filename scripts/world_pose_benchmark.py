#!/usr/bin/env python3
"""Offline, single-subject 2D pose diagnostics. See docs/world-pose-benchmark.md."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import re
import statistics

MAX_JSON = 16 * 1024**2
JOINTS = 133
LABELS = "brainsnn.synthetic-pose-labels.v1"
NATIVE = "brainsnn.native-rtmw.v1"
EXAMPLE = "brainsnn.authored-pose.v1"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def number(x):
    return type(x) in (int, float) and abs(x) <= 1e12 and math.isfinite(x)


def vector(v, length):
    return type(v) is list and len(v) == length and all(number(n) for n in v)


def digest(value):
    return isinstance(value, str) and re.fullmatch("[a-f0-9]{64}", value)


def identifier(value):
    return isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}", value)


def unique(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, "duplicate JSON field")
        result[key] = value
    return result


def invalid_constant(_):
    raise ValueError("nonfinite JSON number")


def read(path):
    require(Path(path).is_file(), "local JSON file required")
    with Path(path).open("rb") as stream:
        data = stream.read(MAX_JSON + 1)
    require(len(data) <= MAX_JSON, "JSON exceeds budget")
    doc = json.loads(data.decode("utf-8"), object_pairs_hook=unique,
                     parse_constant=invalid_constant)
    require(type(doc) is dict, "object required")
    return doc, hashlib.sha256(data).hexdigest()


def projection(labels, motion, motion_sha, names):
    """Fixed pinhole camera. Pixel matrix and visibility are supplied independently."""
    require(motion["schema"] == "brainsnn.human-motion.v1" and
            motion["simulationOnly"] is True and digest(motion["sourceSha256"]) and
            labels["motionSha256"] == motion_sha, "synthetic motion binding required")
    joints, tracks, rate = motion["jointNames"], motion["jointsM"], motion["rateHz"]
    require(type(joints) is list and 1 <= len(joints) <= 512 and
            all(isinstance(j, str) and 1 <= len(j) <= 128 for j in joints) and
            len(set(joints)) == len(joints) and names <= set(joints), "motion joints mismatch")
    require(type(tracks) is list and 2 <= len(tracks) <= 1800 and
            number(rate) and 0 < rate <= 1000, "invalid animation timeline")
    for track in tracks:
        require(type(track) is list and len(track) == len(joints) and
                all(vector(xyz, 3) for xyz in track), "invalid 3D joint array")
    start = labels["motionStartFrame"]
    require(type(start) is int and 0 <= start < len(tracks), "invalid first motion frame")
    matrix = labels["projectionPx"]
    require(type(matrix) is list and len(matrix) == 3 and
            all(vector(row, 4) for row in matrix), "3x4 projection required")
    (a, b, c, _), (d, e, f, _), (g, h, i, _) = matrix
    require(abs(a*(e*i-f*h) - b*(d*i-f*g) + c*(d*h-e*g)) > 1e-12, "singular camera")
    indices = {name: joints.index(name) for name in names}

    def project(name, time):
        index = start + math.floor(time * rate + .5)
        require(index < len(tracks), "motion ends before capture")
        point = tracks[index][indices[name]] + [1]
        x, y, z = (sum(m*v for m, v in zip(row, point)) for row in matrix)
        return [x/z, y/z] if z > 1e-9 else None
    return project


def in_image(xy, width, height):
    return vector(xy, 2) and 0 <= xy[0] < width and 0 <= xy[1] < height


def summary(samples):
    visible = [s for s in samples if s[0] == "visible"]
    distances = [s[2] for s in visible if s[2] is not None]
    hits = sum(s[1] for s in visible)
    return dict(visible=len(visible), correct=hits, missed=len(visible)-hits,
                withheld=len(visible)-len(distances),
                pck=hits/len(visible) if visible else None,
                meanErrorPx=statistics.fmean(distances) if distances else None,
                occluded=sum(s[0] == "occluded" for s in samples),
                outside=sum(s[0] == "outside" for s in samples))


def recovery(samples):
    # Each occluded -> visible transition gets one chance within its visible run.
    delays = []
    events = 0
    pending = None
    previous = None
    for state, hit, _, timestamp in samples:
        if state != "visible":
            pending = None
        elif previous == "occluded":
            events += 1
            pending = timestamp
        if pending is not None and hit:
            delays.append(round((timestamp - pending)*1000, 6))
            pending = None
        previous = state
    return dict(reappearances=events, recovered=len(delays), unrecovered=events-len(delays),
                medianMs=statistics.median(delays) if delays else None,
                worstMs=max(delays, default=None))


def benchmark(capture_path, pose_path, labels_path, motion_path=None):
    capture, capture_sha = read(capture_path)
    pose, pose_sha = read(pose_path)
    labels, labels_sha = read(labels_path)
    require(capture["schema"] == "brainsnn.native-capture.v1" and
            identifier(capture["cameraId"]) and digest(capture["sourceSha256"]),
            "native capture required")
    require(labels["schema"] == LABELS and labels["syntheticOnly"] is True and
            labels["singleSubject"] is True, "synthetic single-subject labels required")
    require(pose["schema"] in (NATIVE, EXAMPLE), "unsupported prediction receipt")
    binding = dict(captureSha256=capture_sha, sourceSha256=capture["sourceSha256"],
                   cameraId=capture["cameraId"])
    for doc in (pose, labels):
        require(all(doc[k] == v for k, v in binding.items()), "capture binding mismatch")
    if pose["schema"] == NATIVE:
        require(pose["checkpointStrict"] is True and
                all(digest(pose[k]) for k in ("configSha256", "resolvedConfigSha256",
                                            "checkpointSha256")), "native model binding required")
        binding["checkpointSha256"] = pose["checkpointSha256"]
        binding["resolvedConfigSha256"] = pose["resolvedConfigSha256"]
    frames = capture["frames"]
    require(type(frames) is list and 2 <= len(frames) <= 300 and
            all(type(x["frames"]) is list and len(x["frames"]) == len(frames)
                for x in (pose, labels)), "complete aligned frames required")
    mapping = labels["jointMap"]
    require(type(mapping) is dict and 1 <= len(mapping) <= JOINTS and
            all(identifier(k) and type(v) is int and 0 <= v < JOINTS
                for k, v in mapping.items()) and len(set(mapping.values())) == len(mapping),
            "explicit one-to-one joint map required")
    confidence, fraction = labels["minPoseScore"], labels["pckFraction"]
    require(number(confidence) and 0 < confidence <= 1 and number(fraction)
            and 0 < fraction <= .2, "invalid score or PCK threshold")
    project = None
    if motion_path is not None:
        motion, motion_sha = read(motion_path)
        project = projection(labels, motion, motion_sha, set(mapping))
        binding["motionSha256"] = motion_sha
    else:
        require(not {"motionSha256", "motionStartFrame", "projectionPx"} & labels.keys(),
                "motion file required")
    samples = {name: [] for name in mapping}
    last = -1
    for index, (frame, pred, ref) in enumerate(zip(frames, pose["frames"], labels["frames"])):
        require(all(type(row) is dict for row in (frame, pred, ref)), "invalid frame")
        time, width, height = frame["videoTimeS"], frame["width"], frame["height"]
        require(number(time) and last < time <= 86400 and (index or time == 0)
                and digest(frame["frameSha256"]), "invalid capture timeline or digest")
        last = time
        require(all(type(n) is int and 16 <= n <= 1920 for n in (width, height))
                and width*height <= 1920*1080 and width == frames[0]["width"]
                and height == frames[0]["height"], "invalid frame dimensions")
        for row in (frame, pred, ref):
            require(type(row["index"]) is int and row["index"] == index and
                    number(row["videoTimeS"]) and row["videoTimeS"] == time and
                    row["frameSha256"] == frame["frameSha256"], "frame binding mismatch")
        points, scores = pred["keypoints"], pred["scores"]
        # SimCC scores are raw responses. Values outside [0,1] are legitimate.
        require(type(points) is list and len(points) == JOINTS and
                all(vector(p, 2) for p in points) and vector(scores, JOINTS),
                "133 finite 2D points and raw scores required")
        scale, joints = ref["personScalePx"], ref["joints"]
        require(number(scale) and 0 < scale <= max(width, height) and
                type(joints) is dict and joints.keys() == mapping.keys(),
                "bounded reference scale and all mapped joints required")
        for name, j in mapping.items():
            label = joints[name]
            target = project(name, time) if project else label
            if label in ("outside", "occluded"):
                if project:
                    require(in_image(target, width, height) == (label == "occluded"),
                            "visibility conflicts with projection")
                samples[name].append((label, False, None, time))
                continue
            require((not project or label == "visible") and in_image(target, width, height),
                    "visible reference must be in frame")
            error = None
            if scores[j] >= confidence and in_image(points[j], width, height):
                error = math.dist(points[j], target)
            hit = error is not None and error <= fraction*scale
            samples[name].append(("visible", hit, error, time))
    overall = summary([sample for track in samples.values() for sample in track])
    require(overall["visible"] > 0, "no visible reference joints")
    return dict(schema="brainsnn.synthetic-pose-report.v1", simulationOnly=True,
                fieldQualified=False, hardwareCommandsAllowed=False,
                predictionSchema=pose["schema"], poseSha256=pose_sha, labelsSha256=labels_sha,
                **binding, frameCount=len(frames), minPoseScore=confidence, pckFraction=fraction,
                overall=overall, byJoint={name: dict(rtmwIndex=mapping[name], **summary(track),
                                                     recovery=recovery(track))
                                          for name, track in samples.items()})


def example(directory):
    """Create a small deterministic authored example. No video, model or capture ran."""
    directory = Path(directory)
    directory.mkdir(exist_ok=False)
    capture = dict(schema="brainsnn.native-capture.v1", cameraId="authored",
                   sourceSha256=hashlib.sha256(b"authored, no video").hexdigest(), frames=[])
    pose = dict(schema=EXAMPLE, frames=[])
    labels = dict(schema=LABELS, syntheticOnly=True, singleSubject=True,
                  jointMap={"LeftHand": 9, "RightHand": 10},
                  minPoseScore=.4, pckFraction=.1, frames=[])
    for i in range(6):
        frame = dict(index=i, videoTimeS=i/10,
                     frameSha256=hashlib.sha256(f"authored {i}".encode()).hexdigest())
        capture["frames"].append(dict(**frame, width=640, height=480))
        left, right = [100+10*i, 110], [220+10*i, 130]
        points = [[0, 0] for _ in range(JOINTS)]
        scores = [0] * JOINTS
        points[9], points[10] = left, [right[0]-3, right[1]+4]
        scores[9], scores[10] = (-.1 if i in (1, 2, 3) else 1.1), .85
        pose["frames"].append(dict(**frame, keypoints=points, scores=scores))
        labels["frames"].append(dict(**frame, personScalePx=200,
                                     joints={"LeftHand": "occluded" if i in (1, 2) else left,
                                             "RightHand": right}))
    paths = [directory / f"{name}.json" for name in ("capture", "pose", "labels")]
    for path, data in zip(paths, (capture, pose, labels)):
        if data is not capture:
            data.update(captureSha256=read(paths[0])[1], sourceSha256=capture["sourceSha256"],
                        cameraId=capture["cameraId"])
        with path.open("x", encoding="utf-8") as stream:
            json.dump(data, stream, allow_nan=False)
    return paths


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("receipts", nargs="*", metavar="JSON",
                        help="capture.json pose.json labels.json, in that order")
    parser.add_argument("--motion", type=Path, help="optional human-motion.v1 JSON")
    parser.add_argument("--example", type=Path, help="create authored inputs in a new directory")
    args = parser.parse_args(argv)
    if args.example and (args.receipts or args.motion):
        parser.error("--example takes no other inputs")
    if not args.example and len(args.receipts) != 3:
        parser.error("supply capture, pose and label receipts")
    try:
        paths = example(args.example) if args.example else args.receipts
        result = benchmark(*paths, motion_path=args.motion)
        print(json.dumps(result, indent=2, sort_keys=True, allow_nan=False))
    except (ValueError, OSError, KeyError, TypeError, RecursionError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
