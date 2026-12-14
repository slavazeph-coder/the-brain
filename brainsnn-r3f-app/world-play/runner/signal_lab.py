"""Local research tools for Lost Signal. Requires numpy and scipy. No robot transport."""
import argparse
import json
from pathlib import Path

import numpy as np
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation


def require(ok, message):
    if not ok:
        raise ValueError(message)


def poses(a):
    a = np.asarray(a, dtype=float)
    require(a.ndim == 3 and a.shape[1:] == (4, 4) and len(a) > 1 and
            np.isfinite(a).all() and np.allclose(a[:, 3], [0, 0, 0, 1]), "Expected rigid poses")
    r = a[:, :3, :3]
    require(np.allclose(r.transpose(0, 2, 1) @ r, np.eye(3), atol=.001)
            and np.all(np.linalg.det(r) > 0), "Bad rotation")
    return a


def packet(kind, times, track, bad, hands=None):
    track = poses(track)
    require(2 <= len(times) == len(track) == len(bad) <= 6000 and
            np.all(np.diff(times) > 0), "Need 2–6000 ordered samples")
    q = Rotation.from_matrix(track[:, :3, :3]).as_quat()
    frames = []
    for i, pose in enumerate(track):
        row = dict(t=float(times[i]-times[0]), position=pose[:3, 3].tolist(),
                   q=q[i].tolist(), flagged=bool(bad[i]))
        if hands is not None:
            row["hands"] = hands[i].tolist()
        frames.append(row)
    return dict(schema="brainsnn.signal.v1", kind=kind, motionAuthorized=False, frames=frames)


def triangulate(projections, pixels, tolerance=3):
    """Two or more calibrated views. Input N x cameras x landmarks x 2, undistorted."""
    p, uv = np.asarray(projections, float), np.asarray(pixels, float)
    require(uv.ndim == 4 and uv.shape[-1] == 2 and uv.shape[1] >= 2 and
            p.shape == (uv.shape[1], 3, 4), "Check camera dimensions")
    output = []
    for frame in uv:
        points = []
        for xy in frame.transpose(1, 0, 2):
            good = np.isfinite(xy).all(axis=1)
            require(good.sum() >= 2, "Insufficient views")
            a = (xy[good, :, None]*p[good, 2:3] - p[good, :2]).reshape(-1, 4)
            _, s, vt = np.linalg.svd(a)
            h = vt[-1]
            require(s[-2] > 1e-7 and abs(h[3]) > 1e-8, "Degenerate stereo")
            h = h/h[3]
            image = p[good] @ h
            err = np.linalg.norm(image[:, :2]/image[:, 2:] - xy[good], axis=1)
            require(np.all(image[:, 2] > 0) and err.max() <= tolerance, "Reprojection rejected")
            points.append(h[:3])
        output.append(points)
    return np.array(output)


def rigid(a, b):
    """Least-squares transform taking rows of a onto corresponding rows of b."""
    x, y = a.mean(0), b.mean(0)
    u, s, vt = np.linalg.svd((a-x).T @ (b-y))
    require(s[1] > 1e-8, "Collinear matches")
    r = vt.T @ np.diag([1, 1, np.sign(np.linalg.det(vt.T @ u.T))]) @ u.T
    t = np.eye(4)
    t[:3, :3], t[:3, 3] = r, y-r@x
    return t


def follow(images, seeds, radius=4, search=7):
    """Track textured natural features in synchronized, undistorted grayscale frames."""
    images = np.asarray(images)
    seeds = np.asarray(seeds, float)
    require(images.ndim == 4 and 2 <= len(images) <= 6000 and seeds.ndim == 3
            and seeds.shape[0] == images.shape[1] and seeds.shape[2] == 2
            and np.isfinite(seeds).all(), "Check images and seeds")
    def match(a, b, xy):
        x, y = np.rint(xy).astype(int)
        edge = radius + search
        require(edge <= x < a.shape[1]-edge and edge <= y < a.shape[0]-edge, "Patch at edge")
        patch = a[y-radius:y+radius+1, x-radius:x+radius+1].astype(float)
        patch -= patch.mean()
        area = b[y-edge:y+edge+1, x-edge:x+edge+1].astype(float)
        windows = np.lib.stride_tricks.sliding_window_view(area, patch.shape)
        windows = windows-windows.mean(axis=(-1,-2), keepdims=True)
        norms = np.linalg.norm(windows, axis=(-1,-2))*np.linalg.norm(patch)
        scores = np.sum(windows*patch, axis=(-1,-2))/np.maximum(1e-10, norms)
        j, i = np.unravel_index(np.argmax(scores), scores.shape)
        peak = scores[j,i]
        scores[max(0,j-1):j+2, max(0,i-1):i+2] = -1
        require(peak > .75 and peak-scores.max() > .04, "Ambiguous visual match")
        return xy + [i-search, j-search]
    track = [seeds]
    for old, new in zip(images, images[1:]):
        step = np.empty_like(seeds)
        for v, landmarks in enumerate(track[-1]):
            for j, xy in enumerate(landmarks):
                nxt = match(old[v], new[v], xy)
                require(np.linalg.norm(match(new[v], old[v], nxt)-xy) < 1.5, "Track lost")
                step[v,j] = nxt
        track.append(step)
    return np.stack(track)


def stereo_track(projections, pixels, model):
    """Two hands followed by corresponding object keypoints in the object frame."""
    xyz = triangulate(projections, pixels)
    model = np.asarray(model, dtype=float)
    require(model.shape == (xyz.shape[1]-2, 3) and len(model) >= 3, "Need 3 object landmarks")
    track = []
    for frame in xyz:
        t = rigid(model, frame[2:])
        require(np.linalg.norm(transform(model, t)-frame[2:], axis=1).max() < .03,
                "Object fit exceeds 3 cm")
        track.append(t)
    return np.stack(track), xyz[:, :2]


def interaction(track, fps, flags=None, hands=None, span=None):
    track = poses(track)
    require(0 < fps <= 1000, "Invalid frame rate")
    bad = np.zeros(len(track), bool)

    def visit(x):
        if isinstance(x, dict):
            for part in x.values():
                visit(part)
        elif isinstance(x, list) and len(x) == 2 and all(type(i) is int for i in x):
            require(0 <= x[0] < x[1] <= len(track), "Invalid half-open QC range")
            bad[slice(*x)] = True
        elif isinstance(x, list):
            for part in x:
                visit(part)
        else:
            raise ValueError("Expected QC range lists")
    if flags is not None:
        visit(flags)
    if hands is not None:
        require(hands.shape == (len(track), 2, 3) and np.isfinite(hands).all(), "Invalid hand tracks")
    out = packet("object", np.arange(len(track))/fps, track, bad, hands)
    valid = ~(bad[1:] | bad[:-1])
    steps = np.linalg.norm(np.diff(track[:, :3, 3], axis=0), axis=1)
    out.update(qc_supplied=flags is not None, usable_edges=int(valid.sum()),
               travel_m=float(steps[valid].sum()) if valid.any() else None)
    if span is not None:
        require(hands is not None and 0 < span < 5, "Supply paired hands and positive span")
        # Preserve midpoint and approach direction, vary gripper separation only.
        axis = hands[:, 1]-hands[:, 0]
        length = np.linalg.norm(axis, axis=1)
        require(np.all(length[~bad] > .001), "Ambiguous wrist direction")
        for j, f in enumerate(out["frames"]):
            if not bad[j]:
                delta = axis[j]*span/(2*length[j])
                f["proxy_targets"] = (hands[j].mean(0)+np.array([-delta, delta])).tolist()
    return out


def transform(p, t):
    return p @ t[:3, :3].T + t[:3, 3]


def align(scan, target, guess, radius=.75):
    """Trimmed point-to-point ICP initialized with a motion prior."""
    tree = cKDTree(target)
    t = guess.copy()
    for _ in range(16):
        a = transform(scan, t)
        d, idx = tree.query(a)
        keep = d <= min(radius, np.quantile(d, .76))
        require(keep.mean() >= .35 and len(np.unique(idx[keep])) >= 16, "Insufficient scan overlap")
        correction = rigid(a[keep], target[idx[keep]])
        t = correction @ t
        if np.linalg.norm(correction-np.eye(4)) < 1e-5:
            break
    d = tree.query(transform(scan, t))[0]
    require(np.median(d) < .20, "Poor registration")
    return t, float(np.median(d)), int((d > .35).sum())


def localize(scans, times, imu, heights, reference=None):
    """IMU columns are seconds and xyz gyro radians/sec. Initial frame is level, Z up."""
    times, imu, heights = map(lambda x: np.asarray(x, float), (times, imu, heights))
    require(2 <= len(times) <= 6000 and np.all(np.diff(times) > 0)
            and imu.ndim == 2 and imu.shape[1] == 4 and np.isfinite(imu).all()
            and np.all(np.diff(imu[:, 0]) > 0) and len(imu) >= 2
            and imu[0, 0] <= times[0] and imu[-1, 0] >= times[-1], "Check timestamps and IMU coverage")
    require(heights.ndim == 1 and len(heights) and np.isfinite(heights).all()
            and np.all(np.diff(heights) > 1.2), "Use ordered, distinct floor heights")
    # Check raw bracketing samples before adding interpolated integration boundaries.
    first = np.searchsorted(imu[:, 0], times[0]+1e-10, side="right")-1
    last = np.searchsorted(imu[:, 0], times[-1]-1e-10, side="left")
    imu = imu[first:last+1]
    require(np.diff(imu[:, 0]).max() <= .051 and np.diff(times).max() <= .5, "IMU or scan dropout")
    history, frames, loops, rejected, residuals = [], [], [], 0, []
    memory = {}
    for i, raw in enumerate(scans):
        require(i < len(times), "Extra scan")
        raw = np.asarray(raw, float)
        require(raw.ndim == 2 and raw.shape[1] == 3, "Expected xyz")
        p = raw[np.isfinite(raw).all(1) & (np.linalg.norm(raw, axis=1) < 80)
                & (np.linalg.norm(raw, axis=1) > .3)]
        require(len(p) >= 24, "Too few returns")
        p = p[::max(1, int(np.ceil(len(p)/4000)))]
        pose = np.eye(4)
        if i:
            pose = history[-1].copy()
            t0, t1 = times[i-1:i+1]
            lo = max(1, np.searchsorted(imu[:, 0], t0, side="right"))
            hi = min(len(imu)-1, np.searchsorted(imu[:, 0], t1, side="left"))
            knots = np.r_[t0, imu[lo:hi, 0], t1]
            mid = (knots[1:]+knots[:-1])/2
            angular = np.column_stack([np.interp(mid, imu[lo-1:hi+1, 0], c) for c in imu[lo-1:hi+1, 1:].T])
            for rot in Rotation.from_rotvec(angular*np.diff(knots)[:, None]).as_matrix():
                pose[:3, :3] = pose[:3, :3] @ rot
            if i > 1:
                pose[:3, 3] += (history[-1][:3, 3]-history[-2][:3, 3])*(t1-t0)/(t0-times[i-2])
            pose, err, count = align(p, frames[-1][1], pose)
            residuals.append(err)
            rejected += count
            # Require a geometrically verified revisit on the same vertical band.
            candidates = [(np.linalg.norm(pose[:3, 3]-prior[:3, 3]), j, cloud)
                          for j, cloud in frames[:-10] for prior in [history[j]]
                          if abs(prior[2, 3]-pose[2, 3]) < .45]
            if candidates:
                distance, j, cloud = min(candidates, key=lambda v: v[0])
                if distance < .8:
                    try:
                        corrected, err, _ = align(p, cloud, pose, .4)
                        if err < .08 and np.linalg.norm(corrected[:3, 3]-pose[:3, 3]) < .25:
                            loops.append([j, i])
                            pose = corrected
                    except ValueError:
                        pass
        history.append(pose)
        world = transform(p, pose)
        if i and (i-1) % 5:
            frames.pop()
        frames.append((i, world))
        if len(frames) > 350:
            frames.pop(1)
        for cell in np.unique(np.floor(world/.2).astype(int), axis=0):
            k = tuple(cell)
            if k in memory or len(memory) < 500000:
                memory[k] = memory.get(k, 0)+1
    require(len(times) == len(history), "Missing scan")
    path = np.stack(history)
    levels = []
    for z in path[:, 2, 3]:
        idx = int(np.argmin(abs(heights-z)))
        levels.append(idx if abs(heights[idx]-z) < .6 else None)
    out = packet("mapping", times, path, [False]+[e > .12 for e in residuals])
    out.update(levels=levels, heights_m=heights.tolist(), closures=loops,
               median_fit_m=float(np.median(residuals)), distant_returns=rejected,
               persistent_voxels=sum(n >= 3 for n in memory.values()),
               map_at_capacity=len(memory) >= 500000)
    if reference is not None:
        ref = poses(reference)
        require(len(ref) == len(path), "Reference length mismatch")
        delta = path[:, :3, 3]-(np.linalg.inv(ref[0]) @ ref)[:, :3, 3]
        out.update(rmse_m=float(np.sqrt(np.mean(np.sum(delta**2, axis=1)))),
                   max_vertical_error_m=float(abs(delta[:, 2]).max()))
    return out, np.asarray([cell for cell, n in memory.items() if n >= 3]).reshape(-1, 3)*.2+.1


def compare_sessions(base, observed, guess):
    """Base and observed are persistent points. Caller provides a coarse site transform."""
    t, fit, _ = align(observed, base, poses([guess, guess])[0])
    registered = transform(observed, t)
    def changes(a, b):
        return a[cKDTree(b).query(a)[0] > .4].tolist()
    return dict(schema="brainsnn.map-review.v1", motionAuthorized=False,
                transform=t.tolist(), fit_m=fit, proposed_additions=changes(registered, base),
                unobserved=changes(base, registered), review_required=True)


def inspect_pairs(folder, limit):
    """Independent, identity-seeded scan pairs. No IMU, global pose or floor claims."""
    files = sorted((folder/'ouster').glob("*.bin"), key=lambda f: int(f.stem))[:limit]
    require(2 <= len(files) <= 6000, "Select two or more scans")
    rows = []
    previous = None
    for file in files:
        xyz = np.fromfile(file, '<f4').reshape(-1, 6)[:, :3]
        distance = np.linalg.norm(xyz, axis=1)
        valid = xyz[(distance > .3) & (distance < 80)]
        require(len(valid) >= 24, "Too few scan returns")
        scan = valid[::max(1, int(np.ceil(len(valid)/4000)))].astype(float)
        if previous is not None:
            _, fit, count = align(scan, previous, np.eye(4))
            rows.append(dict(start=stamp, end=file.stem, residual_m=fit, distant=count))
        previous, stamp = scan, file.stem
    return dict(schema="brainsnn.pair-review.v1", motionAuthorized=False, pairs=rows)


def odyssey(folder, limit, heights, scale):
    times = np.loadtxt(folder/'metadata/lidar_timestamps.txt', dtype=np.int64)[:limit]
    imu = np.loadtxt(folder/'m300/imu.txt', usecols=(0, 8, 9, 10))
    imu[:, 0] = (imu[:, 0]-times[0])*scale
    def clouds():
        for stamp in times:
            yield np.fromfile(folder/'ouster'/f'{stamp}.bin', '<f4').reshape(-1, 6)[:, :3]
    ref = folder/'refsys/lidar_poses_ref.txt'
    truth = None
    if ref.exists():
        truth = np.repeat(np.eye(4)[None], len(times), 0)
        rows = np.loadtxt(ref).reshape(-1, 3, 4)[:len(times)]
        require(len(rows) == len(times), "Incomplete reference")
        truth[:, :3] = rows
    return localize(clouds(), (times-times[0])*scale, imu, heights, truth)


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("mode", choices=["pairs", "odyssey", "object", "stereo", "compare"])
    ap.add_argument("source", type=Path)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--fps", type=float)
    ap.add_argument("--hands", type=Path)
    ap.add_argument("--span", type=float)
    ap.add_argument("--qc", type=Path)
    ap.add_argument("--heights", nargs="+", type=float)
    ap.add_argument("--limit", type=int, default=300)
    ap.add_argument("--seconds-per-tick", type=float)
    args = ap.parse_args()
    require(not args.out.exists() and args.out.suffix == ".json", "Choose a new JSON output file")
    def load(path):
        return np.load(path, allow_pickle=False)
    if args.mode == "pairs":
        require(2 <= args.limit <= 6000, "Choose a limit between 2 and 6000")
        out = inspect_pairs(args.source, args.limit)
    elif args.mode == "odyssey":
        require(args.seconds_per_tick and args.heights and 2 <= args.limit <= 6000, "Check time unit, levels and limit")
        out, points = odyssey(args.source, args.limit, args.heights, args.seconds_per_tick)
        with args.out.with_suffix(".points.npy").open("xb") as target:
            np.save(target, points)
    elif args.mode == "compare":
        with load(args.source) as a:
            out = compare_sessions(a["base"], a["observed"], a["guess"])
    else:
        require(args.fps, "Supply the recording FPS")
        if args.mode == "object":
            track = load(args.source)
            hands = load(args.hands) if args.hands else None
        else:
            with load(args.source) as a:
                pixels = a["pixels"] if "pixels" in a else follow(a["images"], a["seeds"])
                track, hands = stereo_track(a["projections"], pixels, a["model"])
        qc = args.qc or args.source.with_name("failure_segments.json")
        if args.qc:
            require(qc.is_file(), "Missing quality file")
        out = interaction(track, args.fps, json.loads(qc.read_text()) if qc.is_file() else None, hands, args.span)
    args.out.write_text(json.dumps(out, allow_nan=False))


if __name__ == "__main__":
    main()
