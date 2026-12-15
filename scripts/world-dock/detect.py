"""Convert a local camera clip and a custom RF-DETR Keypoint checkpoint to dock observations."""

import argparse
import hashlib
import json
import math
from pathlib import Path
import re
import subprocess

MIB = 1024 * 1024
COUNTS = {"forklift": 15, "pallet": 7}
MAX_SAMPLES = 1200
MAX_FRAMES = 18000


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(path, limit):
    require(path.is_file() and 0 < path.stat().st_size <= limit, f"Invalid size or file: {path}")
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def setup(raw):
    """Keep only geometry and calibration, never old observations or model paths."""
    def number(x, low, high):
        return type(x) in (int, float) and low <= x <= high

    def identifier(s):
        return isinstance(s, str) and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}", s)

    w, h = raw["width"], raw["height"]
    require(all(type(n) is int and 64 <= n <= 4096 for n in (w, h)) and w*h <= 4096*2160,
            "Expected original camera resolution up to 4096 × 2160 or equivalent area.")
    require(identifier(raw["viewId"]), "Invalid view ID.")
    controls, holdouts = raw["controls"], raw.get("holdouts", [])
    points = controls + holdouts
    require(6 <= len(controls) <= 64 and len(holdouts) <= 64 and all(
        len(p) == 5 and all(number(n, -200, 200) for n in p[:3]) and
        number(p[3], 0, w) and number(p[4], 0, h) for p in points) and
        len({tuple(p[:3]) for p in points}) == len({tuple(p[3:]) for p in points}) == len(points),
        "Invalid or duplicated control points.")
    dock = {k: raw["dock"][k] for k in ("width", "depth", "bays")}
    require(all(number(dock[k], 3, 100) for k in ("width", "depth")) and len(dock["bays"]) <= 12,
            "Invalid dock dimensions or bay count.")
    bays = []
    for b in dock["bays"]:
        require(identifier(b["id"]) and number(b["depth"], .5, dock["depth"]) and
                number(b["width"], .5, dock["width"]) and
                number(b["x"], b["width"]/2, dock["width"] - b["width"]/2) and
                all(o["id"] != b["id"] and abs(o["x"]-b["x"]) >= (o["width"]+b["width"])/2 - 1e-9
                    for o in bays), "Invalid or overlapping bay.")
        bays.append({k: b[k] for k in ("id", "x", "width", "depth")})
    dock["bays"] = bays
    tracks = []
    require(1 <= len(raw["tracks"]) <= 2, "Choose one forklift and/or one pallet.")
    for tr in raw["tracks"]:
        require(identifier(tr["id"]) and tr["kind"] in COUNTS and
                all(tr["kind"] != t["kind"] and tr["id"] != t["id"] for t in tracks),
                "Each configured track needs a distinct ID and kind.")
        require(all(number(tr[k], .05, 15) for k in ("length", "width", "height")) and
                len(tr["model"]) == COUNTS[tr["kind"]] and
                all(len(p) == 3 and number(p[0], -tr["length"]/2-.001, tr["length"]/2+.001) and
                    number(p[1], -tr["width"]/2-.001, tr["width"]/2+.001) and
                    number(p[2], 0, tr["height"]+.001) for p in tr["model"]) and
                len({tuple(p) for p in tr["model"]}) == len(tr["model"]),
                "Check track dimensions and the ordered 15/7 model landmarks.")
        tracks.append({k: tr[k] for k in ("id", "kind", "width", "length", "height", "model")})
    return dict(viewId=raw["viewId"], width=w, height=h, controls=controls, holdouts=holdouts,
                dock=dock, tracks=tracks)


def check_model(model, tracks):
    # Current active-first custom checkpoints. Deliberately reject legacy/background-first layouts.
    names = list(model.class_names)
    sizes = list(model.model_config.num_keypoints_per_class or [])
    require(1 <= len(names) <= 2 and len(set(names)) == len(names) and
            all(name in COUNTS for name in names) and sizes == [COUNTS[name] for name in names] and
            all(t["kind"] in names for t in tracks),
            "Use a custom forklift (15) and/or pallet (7) checkpoint matching the configured tracks.")


def frame_times(metadata, config, stride):
    require(1 <= stride <= MAX_FRAMES, "Invalid frame stride.")
    streams = metadata["streams"]
    require(len(streams) == 1 and not any(s.get("rotation") for s in streams[0].get("side_data_list", [])),
            "Use one upright camera stream with no rotation tag.")
    rows = metadata["frames"]
    require(2 <= len(rows) <= MAX_FRAMES, "Clip must contain 2–18,000 decoded frames.")
    times = []
    for row in rows:
        require((row["width"], row["height"]) == (config["width"], config["height"]),
                "Camera resolution changed or does not match calibration.")
        t = float(row["pts_time"])
        require(math.isfinite(t) and (not times or t > times[-1]), "Need strictly increasing video PTS.")
        times.append(t)
    # Use the playback clock of a standalone, trimmed clip. Preserve variable sampling intervals.
    require(times[-1] - times[0] <= 300, "Trim the clip to 300 seconds.")
    sampled = [t - times[0] for t in times[::stride]]
    require(2 <= len(sampled) <= MAX_SAMPLES, "Change --stride to select 2–1,200 samples.")
    require(all(b-a >= .001-1e-9 for a, b in zip(sampled, sampled[1:])), "Sample spacing below 1 ms.")
    return sampled


def decode(video, config, stride):
    import numpy as np

    source = ["-v", "error", "-protocol_whitelist", "file", "-format_whitelist", "mov,matroska,webm"]
    probe = subprocess.run([
        "ffprobe", *source, "-select_streams", "v:0", "-read_intervals", f"%+#{MAX_FRAMES+1}",
        "-show_entries", "stream=index:stream_side_data=rotation:frame=pts_time,width,height",
        "-of", "json", str(video.resolve())
    ], check=True, stdout=subprocess.PIPE, timeout=120)
    times = frame_times(json.loads(probe.stdout), config, stride)
    w, h = config["width"], config["height"]
    command = ["ffmpeg", "-nostdin", "-xerror", *source, "-noautorotate", "-i", str(video.resolve()),
               "-map", "0:v:0", "-vf", f"select=not(mod(n\\,{stride}))", "-fps_mode", "passthrough",
               "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]
    with subprocess.Popen(command, stdout=subprocess.PIPE) as process:
        try:
            for t in times:
                chunk = process.stdout.read(w*h*3)
                require(len(chunk) == w*h*3, "FFmpeg returned an incomplete frame.")
                yield t, np.frombuffer(chunk, np.uint8).reshape(h, w, 3).copy()
            require(not process.stdout.read(1) and process.wait() == 0, "Decode disagrees with probe.")
        finally:
            if process.poll() is None:
                process.kill()


def observations(prediction, config, active, ended):
    """One contiguous identity per class. Stop on ambiguity or loss instead of guessing a match."""
    names = list(prediction.data["class_name"]) if len(prediction) else []
    require(len(names) == len(prediction) and all(n in COUNTS for n in names), "Invalid class labels.")
    result = []
    for track in config["tracks"]:
        name = track["kind"]
        if name in ended:
            continue
        if names.count(name) != 1:
            if name in active or names.count(name) > 1:
                ended.add(name)
            continue
        i = names.index(name)
        points, scores = prediction.xy[i], prediction.keypoint_confidence[i]
        visible = prediction.visible[i] if getattr(prediction, "visible", None) is not None else None
        count = COUNTS[name]
        # Shorter skeletons in multi-class results are right-padded to the largest class.
        require(count <= len(points) == len(scores) <= max(COUNTS.values()), "Unexpected keypoint shape.")
        slots = []
        for k in range(count):
            u, v = map(float, points[k])
            score = float(scores[k])
            valid = ((visible is None or visible[k]) and 0 <= u < config["width"] and
                     0 <= v < config["height"] and .25 <= score <= 1)
            slots.append([u, v, score] if valid else None)
        if sum(p is not None for p in slots) < 4:
            if name in active:
                ended.add(name)
            continue
        active.add(name)
        result.append({"id": track["id"], "keypoints": slots})
    return result


def collect(model, config, frames, video_hash, checkpoint_hash):
    check_model(model, config["tracks"])
    active, ended, samples = set(), set(), []
    for t, rgb in frames:
        prediction = model.predict(rgb, threshold=.5)
        samples.append({"t": t, "observations": observations(prediction, config, active, ended)})
    return {**config, "schema": "brainsnn.dock-observations.v1", "origin": "detector",
            "videoSha256": video_hash, "detector": {"name": "RF-DETR Keypoint", "sha256": checkpoint_hash},
            "frames": samples}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ("video", "config", "checkpoint", "output"):
        parser.add_argument("--"+key, type=Path, required=True)
    parser.add_argument("--stride", type=int, default=1, help="Keep every Nth source frame.")
    args = parser.parse_args()
    try:
        require(args.checkpoint.suffix.lower() == ".pth", "Specify a trusted local .pth file.")
        require(args.config.is_file() and args.config.stat().st_size <= 8*MIB, "Config exceeds 8 MiB.")
        require(not args.output.exists(), "Choose a new output file.")
        config = setup(json.loads(args.config.read_text(encoding="utf-8")))
        video_hash = digest(args.video, 128*MIB)
        checkpoint_hash = digest(args.checkpoint, 2*1024*MIB)
        from rfdetr import RFDETR, RFDETRKeypointPreview
        model = RFDETR.from_checkpoint(str(args.checkpoint.resolve()))
        require(isinstance(model, RFDETRKeypointPreview), "Expected an RF-DETR Keypoint Preview checkpoint.")
        frames = decode(args.video, config, args.stride)
        try:
            record = collect(model, config, frames, video_hash, checkpoint_hash)
        finally:
            frames.close()
        encoded = json.dumps(record, allow_nan=False, separators=(",", ":")).encode()
        require(len(encoded) <= 8*MIB, "Output exceeds 8 MiB. Increase --stride.")
        with args.output.open("xb") as f:
            f.write(encoded)
        for tr in config["tracks"]:
            n = sum(any(o["id"] == tr["id"] for o in row["observations"]) for row in record["frames"])
            print(f"{tr['id']}: {n}/{len(record['frames'])} samples with observations.")
    except (AttributeError, ImportError, KeyError, OSError, TypeError, ValueError, subprocess.SubprocessError) as e:
        parser.error(str(e))


if __name__ == "__main__":
    main()
