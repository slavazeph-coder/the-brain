"""Convert local BREATH, SCORE and MOTOR files to a simulation-only motion clip.

The inputs must be authorized synthetic data. No downloads, inference, commands,
photo imports or writes to the source assets. See docs/world-human-native.md.
"""
import argparse
import hashlib
import io
import json
import math
from pathlib import Path
import re
import zipfile

import numpy as np

MIB = 1 << 20
MAX_FRAMES = 1800
NO_SEGMENT = {"Root", "HeadEnd", "LeftToeEnd", "RightToeEnd"}


def require(condition, why):
    if not condition:
        raise ValueError(why)


def number(value, low, high, label):
    require(type(value) in (float, int) and low <= value <= high, f"Invalid {label}")
    return float(value)


def encode(data):
    return (json.dumps(data, allow_nan=False, separators=(",", ":")) + "\n").encode()


def digest(data):
    return hashlib.sha256(data).hexdigest()


def invalid_constant(_):
    raise ValueError("Non-finite JSON number")


def unique(items):
    data = dict(items)
    require(len(items) == len(data), "Duplicate JSON field")
    return data


class Inputs:
    """Bind exact input bytes to their roles, without exposing local filenames."""
    def __init__(self):
        self.hashes = {}

    def read(self, role, path, limit):
        path = Path(path)
        require(path.is_file() and path.stat().st_size <= limit * MIB, f"Bad or oversized {role}")
        data = path.read_bytes()
        self.hashes[role] = digest(data)
        return data

    def json(self, role, path):
        return json.loads(self.read(role, path, 96), object_pairs_hook=unique, parse_constant=invalid_constant)

    def arrays(self, role, path, fields):
        # Ignore BREATH's dense skin timeline. Reject object dtypes, forged
        # shapes and duplicate arrays before allocating from a declared shape.
        result = {}
        with zipfile.ZipFile(io.BytesIO(self.read(role, path, 512))) as archive:
            names = archive.namelist()
            require(len(names) <= 256 and len(set(names)) == len(names), "Bad NPZ index")
            for key in fields:
                part = archive.getinfo(key + ".npy")
                require(part.file_size <= 48 * MIB, f"Too large: {key}")
                with archive.open(part) as stream:
                    fmt = np.lib.format
                    version = fmt.read_magic(stream)
                    require(version in ((1, 0), (2, 0)), "Unsupported NPY version")
                    header = fmt.read_array_header_1_0 if version == (1, 0) else fmt.read_array_header_2_0
                    shape, fortran, dtype = header(stream)
                    require(len(shape) <= 4 and all(0 < n <= 2_000_000 for n in shape)
                            and dtype.kind in "fiUu" and 0 < dtype.itemsize <= 512
                            and dtype.itemsize * math.prod(shape) == part.file_size - stream.tell(),
                            f"Invalid array shape or type: {key}")
                    a = np.frombuffer(stream.read(), dtype=dtype).reshape(shape, order="F" if fortran else "C")
                    require(dtype.kind == "U" or np.isfinite(a).all(), f"Non-finite {key}")
                    result[key] = a
        return result


def joint_names(names):
    require(isinstance(names, list) and 1 <= len(names) <= 128 and "Hips" in names
            and all(isinstance(n, str) and re.fullmatch(r"[a-zA-Z0-9_]{1,64}", n) for n in names)
            and len(names) == len(set(names)), "Invalid SOMA joint names")
    return names


def transforms(array, count):
    require(array.ndim == 4 and array.shape[1:] == (count, 4, 4)
            and 2 <= len(array) <= MAX_FRAMES + 120 and array.dtype.kind == "f"
            and np.allclose(array[..., 3, :], [0, 0, 0, 1], atol=1e-5),
            "Expected homogeneous joint matrices")
    return array


def real(values, label):
    a = np.asarray(values, dtype=object)
    require(all(type(x) in (float, int) for x in a.flat), f"Non-numeric {label}")
    out = a.astype(float)
    require(np.isfinite(out).all(), f"Non-finite {label}")
    return out


def summarize(frames, muscles, n):
    require(len(frames) == n and type(muscles) is int and 1 <= muscles <= 2048,
            "Mismatched muscle timeline")
    a = real([f["activations"] for f in frames], "activation")
    require(a.shape == (n, muscles) and a.min() >= 0 and a.max() <= 1, "Invalid activation")
    return {"experimental": True, "meanActivation": round(float(a.mean()), 6),
            "peakActivation": round(float(a.max()), 6)}


def motion(inputs, source, names, xyz, hz, height, motor=None):
    joint_names(names)
    rate = number(hz, 1, 240, "sample rate")
    if height is not None:
        height = round(number(height, 0.5, 2.8, "height in metres"), 5)
    n = len(xyz)
    require(2 <= n <= MAX_FRAMES and xyz.shape == (n, len(names), 3)
            and np.isfinite(xyz).all() and np.abs(xyz).max() <= 1000, "Invalid joint timeline")
    hips = xyz[:, names.index("Hips"), :][:, [0, 2]].astype(float)
    path = hips - hips[0]
    duration = (n - 1) / rate
    # Half-second chords suppress hip sway. The in-place BREATH walk has
    # no travel velocity, even when the legs are moving.
    indices = np.unique(np.r_[np.arange(0, n, max(1, round(rate / 2))), n - 1])
    travel = np.linalg.norm(np.diff(path[indices], axis=0), axis=1).sum()
    speed = None
    if source != "BREATH" and np.linalg.norm(path, axis=1).max() >= 0.20:
        speed = round(float(travel / duration), 5)
        require(0 < speed <= 12, "Unexpected root speed, check units and sample rate")
    return {"schema": "brainsnn.human-motion.v1", "source": source,
            "simulationOnly": True, "solverVerified": False,
            "sourceSha256": digest(encode(inputs.hashes)), "inputSha256": inputs.hashes,
            "rateHz": rate, "durationS": round(duration, 8), "heightM": height,
            "speedMps": speed, "pathM": path.round(5).tolist(), "motor": motor,
            "jointNames": names, "jointsM": xyz.astype(float).round(5).tolist()}


def breath(body):
    inputs = Inputs()
    data = inputs.arrays("body", body, ("worlds", "names", "clip_start", "clip", "bind"))
    names = joint_names(data["names"].tolist())
    start = data["clip_start"].item()
    worlds = transforms(data["worlds"], len(names))
    require(type(start) is int and 0 <= start < len(worlds)
            and data["clip"].shape == (len(worlds) - start,), "Timeline and clip_start disagree")
    bind = data["bind"]
    require(bind.ndim == 2 and bind.shape[1] == 3 and bind.dtype.kind == "f", "Bad bind mesh")
    return motion(inputs, "BREATH", names, worlds[start:, :, :3, 3], 30, float(np.ptp(bind[:, 1])))


def score(scene, actor, measures):
    inputs = Inputs()
    record = inputs.json("scene", scene)
    body = record["bodies"][actor]
    # SCORE writes poses in the original order of segments, not alphabetical.
    names = joint_names(list(body["segments"].keys()))
    require(Path(measures).name == actor + ".json", "Expected measures/<actor>.json")
    frames = inputs.json("measures", measures)
    require(isinstance(frames, list) and 2 <= len(frames) <= MAX_FRAMES, "Invalid SCORE frame count")
    poses = real([frame["poses"] for frame in frames], "poses")
    require(poses.shape == (len(frames), len(names), 7)
            and np.allclose(np.linalg.norm(poses[..., 3:], axis=-1), 1, atol=0.005),
            "Expected SCORE translations and unit quaternions")
    return motion(inputs, "SCORE", names, poses[..., :3], record["rate"], body["mass"].get("height"),
                  summarize(frames, body["muscles"], len(frames)))


def prepare(rig, clip, kg, out):
    """Convert a SCORE people-clips-made SOMA low rig to one flat-floor MOTOR job."""
    require(re.fullmatch(r"[\w-]{1,64}", clip), "Bad clip name")
    inputs = Inputs()
    key = "clip_" + clip
    data = inputs.arrays("rig", rig, ("names", "parents", "bind", "points", "weights", "faces", key))
    names = joint_names(data["names"].tolist())
    count = len(names)
    parents = data["parents"].tolist()
    require(count == 27 and names[:2] == ["Root", "Hips"] and NO_SEGMENT.issubset(names)
            and len(parents) == count and parents[0] == -1
            and all(type(p) is int and 0 <= p < i for i, p in enumerate(parents[1:], 1)),
            "Expected SCORE 27-joint parent-first rig")
    points, faces, weights, bind = (data[k] for k in ("points", "faces", "weights", "bind"))
    require(points.ndim == 2 and points.shape[1] == 3 and points.dtype.kind == "f"
            and faces.ndim == 2 and faces.shape[1] == 3 and faces.dtype.kind in "iu"
            and faces.min() >= 0 and faces.max() < len(points)
            and weights.shape == (len(points), count) and weights.dtype.kind == "f"
            and weights.min() >= 0 and np.allclose(weights.sum(axis=1), 1, atol=1e-3)
            and bind.shape == (count, 4, 4) and bind.dtype.kind == "f", "Invalid SOMA mesh or binding")
    local = transforms(data[key], count)
    require(15 <= len(local) <= MAX_FRAMES, "Select a 15–1800 frame clip")
    world = np.empty_like(local, dtype=float)
    world[:, 0] = local[:, 0]
    for j, parent in enumerate(parents[1:], 1):
        world[:, j] = world[:, parent] @ local[:, j]
    segments = [n for n in names if n not in NO_SEGMENT]
    world = world[:, [names.index(n) for n in segments]]
    # The reviewed input clip is used as supplied, with an assumed floor at Y=0.
    span = world[..., :3, 3].reshape(-1, 3)
    x, _, z = span.min(axis=0) - 1
    u, _, v = span.max(axis=0) + 1
    ground = np.array([[[x, 0, z], [u, 0, z], [u, 0, v]], [[x, 0, z], [u, 0, v], [x, 0, v]]])
    kg = number(kg, 10, 400, "synthetic mass")
    # MOTOR echoes the actor key in its result. This distinguishes otherwise
    # identical-sized jobs with different rig bytes, clip names or loads.
    actor = "walker_" + digest(encode([inputs.hashes["rig"], clip, kg]))[:24]
    person = {"name": actor, "kg": kg,
              "height": number(float(np.ptp(points[:, 1])), 0.5, 2.8, "mesh height"),
              "rig": {"names": names, "parents": parents, "bind": bind.tolist()},
              "segments": segments, "targets": "targets.npz"}
    job = {"rate": 30, "gravity": 9.81, "body": "commercial", "people": [person],
           "residual": {"force": 0.02, "moment": 0.01},
           "adjust": {"move most m": 0.02, "turn most deg": 5.0, "follows deg": 5.0}}
    inputs.hashes["selection"] = digest(encode([clip, kg]))
    preview = motion(inputs, "SCORE", segments, world[..., :3, 3], 30, person["height"])
    out = Path(out)
    out.mkdir()
    (out / "preview.json").write_bytes(encode(preview))
    np.savez_compressed(out / "targets.npz", world=world, ground=ground, points=points, faces=faces, weights=weights)
    (out / "job.json").write_bytes(encode(job))
    (out / "inputs.json").write_bytes(encode({"rigSha256": inputs.hashes["rig"], "clip": clip,
        "jobSha256": digest(encode(job)), "targetsSha256": digest((out / "targets.npz").read_bytes())}))


def motor(folder, result):
    inputs = Inputs()
    folder = Path(folder)
    manifest = inputs.json("inputs", folder / "inputs.json")
    job = inputs.json("job", folder / "job.json")
    world = inputs.arrays("targets", folder / "targets.npz", ("world",))["world"]
    require(inputs.hashes["job"] == manifest["jobSha256"]
            and inputs.hashes["targets"] == manifest["targetsSha256"], "Prepared inputs changed")
    person, = job["people"]
    names = joint_names(person["segments"])
    transforms(world, len(names))
    solved = inputs.json("result", result)
    actor_key = "walker_" + digest(encode([manifest["rigSha256"], manifest["clip"], person["kg"]]))[:24]
    require(person["name"] == actor_key and solved["rate"] == job["rate"]
            and set(solved["people"]) == {actor_key},
            "MOTOR rate or actor mismatch")
    actor = solved["people"][person["name"]]
    require(list(actor["rides"]) == names, "MOTOR segments differ from job")
    metrics = summarize(actor["frames"], len(actor["muscles"]), len(world))
    return motion(inputs, "MOTOR", names, world[..., :3, 3], job["rate"], person["height"], metrics)


def fit(motion_file, profile):
    """Make a geometric height variation. Never transfer the solver's forces."""
    inputs = Inputs()
    base = json.loads(inputs.read("clip", motion_file, 12), object_pairs_hook=unique,
                      parse_constant=invalid_constant)
    person = json.loads(inputs.read("profile", profile, 1), object_pairs_hook=unique,
                        parse_constant=invalid_constant)
    require(base["schema"] == "brainsnn.human-motion.v1" and base["simulationOnly"] is True
            and base["source"] in ("SCORE", "BREATH", "MOTOR"), "Need a simulation clip")
    original = number(base["heightM"], 0.5, 2.8, "source height")
    is_record = "height_m" in person
    height = number((person if is_record else person["body"])["height_m"], 0.5, 2.8, "profile height")
    garments = [item["name"] for item in person["garments"]]
    require(1 <= len(garments) <= 16 and all(re.fullmatch(r"[A-Za-z0-9_-]{1,48}", name)
                                             for name in garments), "Bad garment names")
    names = joint_names(base["jointNames"])
    xyz = real(base["jointsM"], "joints")
    require(xyz.ndim == 3 and xyz.shape[1:] == (len(names), 3) and 2 <= len(xyz) <= MAX_FRAMES,
            "Invalid source joints")
    # Scale in metres about the projection of the hips on the Y=0 floor.
    origin = xyz[:, names.index("Hips"), :].copy()
    origin[:, 1] = 0
    placed = origin[:, None, :] + (xyz - origin[:, None, :]) * (height / original)
    result = motion(inputs, base["source"], names, placed, base["rateHz"], height)
    result["profile"] = {"source": "BREATH" if is_record else "SCORE", "heightM": height,
                         "garments": garments, "method": "flat-floor-uniform-scale"}
    if base.get("authoredExample") is True:
        result["authoredExample"] = True
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="mode", required=True)
    for mode, fields in {"breath": ("body",), "score": ("scene", "actor", "measures"),
                         "prepare": ("rig", "clip", "kg"), "motor": ("folder", "result"),
                         "fit": ("motion", "profile")}.items():
        command = commands.add_parser(mode)
        for field in fields:
            command.add_argument("--" + field, dest="motion_file" if field == "motion" else field,
                                 required=True, type=float if field == "kg" else str)
        command.add_argument("--out", required=True, type=Path)
    args = vars(parser.parse_args())
    mode = args.pop("mode")
    try:
        if mode == "prepare":
            prepare(**args)
        else:
            path = args.pop("out")
            data = {"breath": breath, "score": score, "motor": motor, "fit": fit}[mode](**args)
            payload = encode(data)
            with path.open("xb") as stream:
                stream.write(payload)
    except (ValueError, TypeError, KeyError, OSError, IndexError, AttributeError, OverflowError,
            zipfile.BadZipFile, EOFError, RecursionError, RuntimeError) as error:
        parser.error(f"Conversion stopped: {error}")


if __name__ == "__main__":
    main()
