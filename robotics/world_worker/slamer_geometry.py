"""First-party sparse monocular mapping in the seed camera's arbitrary-scale frame.

Input pixels use OpenCV integer pixel centres. Images are already undistorted and
share one calibration. A seed baseline fixes the scale. Later poses must resect
against that same map, including after tracking gaps.
"""
from dataclasses import dataclass, replace
from itertools import groupby

import cv2
import numpy as np

from .phone_vo import PhoneMapper


@dataclass
class Reconstruction:
    poses: dict
    points: np.ndarray
    colors: np.ndarray
    observations: dict
    descriptors: dict
    diagnostics: dict


@dataclass
class _Frame:
    xy: np.ndarray
    descriptors: np.ndarray
    colors: np.ndarray
    ids: np.ndarray
    size: tuple
    signature: np.ndarray


def _extract(image, detector):
    if (not isinstance(image, np.ndarray) or image.dtype != np.uint8
            or not (image.ndim == 2 or (image.ndim == 3 and image.shape[2] == 3))
            or min(image.shape[:2]) < 32 or max(image.shape[:2]) > 4096):
        raise ValueError('Expected bounded gray or RGB uint8 images with sides 32 to 4096.')
    height, width = image.shape[:2]
    gray = cv2.cvtColor(image, cv2.COLOR_RGB2GRAY) if image.ndim == 3 else image
    scale = min(1., 1280 / max(width, height))
    sw, sh = round(width * scale), round(height * scale)
    if scale < 1:
        gray = cv2.resize(gray, (sw, sh), interpolation=cv2.INTER_AREA)
    keys, desc = detector.detectAndCompute(gray, None)
    # SIFT can emit multiple orientations at one pixel. They are one observation.
    unique = {}
    for i, key in enumerate(keys):
        unique.setdefault(tuple(round(v, 1) for v in key.pt), i)
    rows = list(unique.values())
    xy = np.array([keys[i].pt for i in rows], float).reshape(-1, 2)
    xy = (xy + .5) * [width / sw, height / sh] - .5
    u, v = np.rint(xy).astype(int).T
    colors = image[np.clip(v, 0, height - 1), np.clip(u, 0, width - 1)]
    if image.ndim == 2:
        colors = np.repeat(colors[:, None], 3, axis=1)
    desc = desc[rows] if desc is not None else np.empty((0, 128), np.float32)
    signature = desc.mean(axis=0) if len(desc) else np.zeros(128)
    signature /= max(1e-9, np.linalg.norm(signature))
    return _Frame(xy, desc, colors, np.full(len(xy), -1, int), (width, height), signature)


def _pose(rotation, translation):
    matrix = np.eye(4)
    matrix[:3, :3], matrix[:3, 3] = rotation, translation.reshape(3)
    return matrix


def _spread(xy, size):
    if len(xy) < 2:
        return False
    low, high = np.percentile(xy, [5, 95], axis=0)
    return bool(np.all(high - low >= .15 * np.asarray(size)))


class _Map:
    def __init__(self, frames, intrinsics, budget, cache):
        self.frames = [replace(f, ids=np.full(len(f.xy), -1, int)) for f in frames]
        self.K, self.budget = intrinsics, budget
        # Reuse v1's reciprocal ratio matching and screened two-view triangulation.
        self.geometry = PhoneMapper(intrinsics)
        self.geometry.matcher = cv2.BFMatcher(cv2.NORM_L2)
        self.cache, self.poses = cache, {}
        self.points, self.colors = [], []
        self.records = [{'index': i, 'features': len(f.xy), 'status': 'unregistered'}
                        for i, f in enumerate(frames)]

    def matches(self, a, b):
        if a > b:
            return self.matches(b, a)[:, ::-1]
        if (a, b) not in self.cache:
            pairs = self.geometry.matches(self.frames[a].descriptors, self.frames[b].descriptors)
            self.cache[a, b] = np.asarray(pairs, np.int32).reshape(-1, 2)
        return self.cache[a, b]

    def triangulate(self, a, b, pairs, first, second):
        return self.geometry.triangulate(self.frames[a].xy[pairs[:, 0]], self.frames[b].xy[pairs[:, 1]],
                                         first[:3, :3], first[:3, 3], second[:3, :3], second[:3, 3])

    def add(self, a, b, pairs, xyz):
        free = self.budget - len(self.points)
        kept = min(len(xyz), free)
        # Evenly distribute a tight budget over the accepted feature list.
        rows = np.linspace(0, len(xyz) - 1, kept, dtype=int)
        ids = np.arange(len(self.points), len(self.points) + kept)
        left, right = pairs[rows].T
        self.frames[a].ids[left], self.frames[b].ids[right] = ids, ids
        self.points.extend(xyz[rows])
        self.colors.extend(self.frames[b].colors[right])

    def seed(self, a, b):
        pairs = self.matches(a, b)
        if len(pairs) < 24:
            return False
        left, right = self.frames[a].xy[pairs[:, 0]], self.frames[b].xy[pairs[:, 1]]
        essential, mask = cv2.findEssentialMat(left, right, self.K, method=cv2.RANSAC,
                                               prob=.999, threshold=1.)
        if essential is None or essential.shape != (3, 3) or mask is None:
            return False
        _, rotation, t, mask = cv2.recoverPose(essential, left, right, self.K, mask=mask)
        first, second = np.eye(4), _pose(rotation, t)
        pairs = pairs[mask.ravel() != 0]
        if len(pairs) < 24:
            return False
        xyz, good = self.triangulate(a, b, pairs, first, second)
        if good.sum() < max(24, .45 * len(left)):
            return False
        pairs, xyz = pairs[good], xyz[good]
        px, py = self.frames[a].xy[pairs[:, 0]], self.frames[b].xy[pairs[:, 1]]
        if not (_spread(px, self.frames[a].size) and _spread(py, self.frames[b].size)):
            return False
        # A turning camera or one textured plane can imitate an essential model.
        _, planar = cv2.findHomography(px, py, cv2.RANSAC, 2.)
        if planar is None or np.count_nonzero(planar == 0) < max(8, .08 * len(pairs)):
            return False
        self.poses.update({a: first, b: second})
        self.add(a, b, pairs, xyz)
        for i in (a, b):
            self.records[i].update(status='seed', inliers=len(pairs))
        return True

    def candidates(self, current, refs):
        # Union the observations from several poses. Count each map point and
        # each image feature once, even if visible in multiple reference frames.
        votes = {}
        for ref in refs:
            for a, b in self.matches(ref, current):
                point = self.frames[ref].ids[a]
                if point >= 0:
                    key = (int(point), int(b))
                    votes[key] = votes.get(key, 0) + 1
        chosen, used_points, used_pixels = [], set(), set()
        for point, feature in sorted(votes, key=lambda k: (-votes[k], k)):
            if point not in used_points and feature not in used_pixels:
                chosen.append((point, feature))
                used_points.add(point)
                used_pixels.add(feature)
        return np.asarray(chosen, int).reshape(-1, 2)

    def resect(self, current, refs):
        pairs = self.candidates(current, refs)
        if len(pairs) < 12:
            return None
        ids, indices = pairs.T
        xyz = np.asarray([self.points[p] for p in ids])
        xy = self.frames[current].xy[indices]
        ok, rv, tv, inside = cv2.solvePnPRansac(xyz, xy, self.K, None, iterationsCount=200,
                                                reprojectionError=3., confidence=.999, flags=cv2.SOLVEPNP_EPNP)
        if not ok or inside is None or len(inside) < 12:
            return None
        inside = inside.ravel()
        rv, tv = cv2.solvePnPRefineLM(xyz[inside], xy[inside], self.K, None, rv, tv)
        pose = _pose(cv2.Rodrigues(rv)[0], tv)
        camera = xyz @ pose[:3, :3].T + pose[:3, 3]
        pred = camera @ self.K.T
        with np.errstate(invalid='ignore', divide='ignore'):
            residual = np.linalg.norm(pred[:, :2] / pred[:, 2, None] - xy, axis=1)
        good = (camera[:, 2] > .01) & (residual <= 3.)
        if good.sum() < max(12, .45 * len(xyz)) or not _spread(xy[good], self.frames[current].size):
            return None
        return pose, pairs[good]

    def add_revisit_observations(self, current, pose):
        # Retrieve two distant keyframes using an image-only aggregate descriptor.
        # A retrieved place must also project in front of the independently localized
        # current camera, with tight, distributed pixel support. Appearance alone
        # never adds a loop constraint or relocates an established pose.
        f = self.frames[current]
        remote = sorted((i for i in self.poses if abs(i-current) >= 8),
                        key=lambda i: (-float(f.signature @ self.frames[i].signature), i))
        refs = remote[:1]
        refs += next(([i] for i in remote[1:] if abs(i - refs[0]) >= 3), [])
        if not refs:
            return
        pairs = self.candidates(current, refs)
        if len(pairs) < 20:
            return
        ids, features = pairs.T
        xyz = np.asarray([self.points[p] for p in ids])
        cam = xyz @ pose[:3, :3].T + pose[:3, 3]
        pix = cam @ self.K.T
        with np.errstate(divide='ignore', invalid='ignore'):
            residual = np.linalg.norm(pix[:, :2] / pix[:, 2, None] - f.xy[features], axis=1)
        good = (cam[:, 2] > .01) & (residual <= 2.)
        if good.sum() < max(20, .60 * len(pairs)) or not _spread(f.xy[features[good]], f.size):
            return
        ids, features = ids[good], features[good]
        attach = (f.ids[features] < 0) & ~np.isin(ids, f.ids)
        f.ids[features[attach]] = ids[attach]
        self.records[current]['revisit'] = {'referenceFrames': refs, 'consistentLandmarks': len(ids),
                                            'addedObservations': int(attach.sum())}

    def register(self, current):
        if len(self.frames[current].xy) < 12:
            self.records[current]['status'] = 'insufficient-features'
            return False
        by_distance = sorted(self.poses, key=lambda i: (abs(i - current), i))
        refs = by_distance[:3]
        result = self.resect(current, refs)
        source = 'local-map'
        if result is None and len(by_distance) > 3:
            older = sorted(by_distance[3:])
            refs += [older[i] for i in np.linspace(0, len(older)-1, min(8, len(older)), dtype=int)]
            result = self.resect(current, refs)
            source = 'expanded-map'
        if result is None:
            self.records[current]['status'] = 'insufficient-map-support'
            return False
        pose, inliers = result
        self.poses[current] = pose
        self.frames[current].ids[inliers[:, 1]] = inliers[:, 0]
        self.records[current].update(status='registered', support=source, inliers=len(inliers),
                                     referenceFrames=refs)
        if source == 'local-map' and all(abs(i-current) < 8 for i in refs):
            self.add_revisit_observations(current, pose)
        # New points require two independently localized views. Never seed a
        # second coordinate system after a gap. This also permits a revisit.
        for ref in refs:
            if len(self.points) >= self.budget:
                break
            pairs = self.matches(ref, current)
            pairs = pairs[(self.frames[ref].ids[pairs[:, 0]] < 0)
                          & (self.frames[current].ids[pairs[:, 1]] < 0)]
            xyz, good = self.triangulate(ref, current, pairs, self.poses[ref], pose)
            self.add(ref, current, pairs[good], xyz[good])
        return True

    def grow(self, seed):
        pending = sorted((i for i in range(len(self.frames)) if i not in self.poses),
                         key=lambda i: (min(abs(i-j) for j in seed), i))
        retry = [i for i in pending if not self.register(i)]
        if len(self.poses) > 2:
            for i in reversed(retry):
                self.register(i)


def _uncovered_first(count, covered):
    gaps = [list(indices) for is_missing, indices in groupby(range(count), key=lambda i: i not in covered)
            if is_missing]
    missing = [i for gap in sorted(gaps, key=lambda g: -len(g))
               for i in sorted(gap, key=lambda i: abs(i - gap[len(gap)//2]))]
    # A stronger baseline inside a poorly conditioned first map can also recover
    # missing views. Give it a chance once unused anchors have been exhausted.
    return missing + sorted(covered)


def reconstruct(images, intrinsics, *, max_points=50_000, recover_tracks=False):
    """Recover one connected map. Failed frames receive no extrapolated pose."""
    from .slamer_refine import refine

    K = np.asarray(intrinsics, dtype=float)
    if (K.shape != (3, 3) or not np.isfinite(K).all() or min(K[0, 0], K[1, 1]) <= 0
            or not np.allclose(K[2], [0, 0, 1]) or K[0, 1] != 0 or K[1, 0] != 0):
        raise ValueError('Expected finite zero-skew pinhole intrinsics in input pixel coordinates.')
    if type(max_points) is not int or not 1 <= max_points <= 50_000:
        raise ValueError('Point budget must be an integer between 1 and 50000.')
    # The checked workflow can make one extra pass with more features on
    # low-contrast surfaces. Preserve the usual seed and inlier requirements.
    detector = (cv2.SIFT_create(nfeatures=2800, contrastThreshold=.015) if recover_tracks
                else cv2.SIFT_create(nfeatures=1700, contrastThreshold=.025))
    frames = []
    for image in images:
        if len(frames) == 128:
            raise ValueError('Use at most 128 prepared frames per reconstruction.')
        frame = _extract(image, detector)
        if frames and frame.size != frames[0].size:
            raise ValueError('One pinhole calibration requires equal prepared image dimensions.')
        frames.append(frame)
    if len(frames) < 2:
        raise ValueError('At least two ordered frames are required.')
    cache, tried, covered, attempts = {}, set(), set(), []
    graph = _Map(frames, K, max_points, cache)
    seed = None
    for attempt in range(3):
        trial = _Map(frames, K, max_points, cache) if attempt else graph
        starts = _uncovered_first(len(frames), covered) if attempt else range(len(frames))
        pair = None
        for a in starts:
            for gap in (4, 2, 1, 8):
                b = a + gap
                if b >= len(frames) or (a, b) in tried:
                    continue
                tried.add((a, b))
                if trial.seed(a, b):
                    pair = (a, b)
                    break
            if pair:
                break
        if not pair:
            break
        trial.grow(pair)
        covered.update(trial.poses)
        attempts.append({'seedFrames': list(pair), 'registered': sorted(trial.poses),
                         'mapPoints': len(trial.points)})
        # Never stitch arbitrary-scale islands. Select by image-only coverage,
        # then by distinct retained landmarks, keeping the earlier map on ties.
        if seed is None or (len(trial.poses), len(trial.points)) > (len(graph.poses), len(graph.points)):
            graph, seed = trial, pair
        if len(graph.poses) >= .80 * len(frames):
            break
    points = np.asarray(graph.points, dtype=float).reshape(-1, 3)
    colors = np.asarray(graph.colors, dtype=np.uint8).reshape(-1, 3)
    obs, desc = {}, {}
    for i in sorted(graph.poses):
        f = graph.frames[i]
        keep = f.ids >= 0
        obs[i] = (f.ids[keep], f.xy[keep])
        desc[i] = f.descriptors[keep]
    poses = graph.poses
    adjustment = {'status': 'no-seed'}
    if seed:
        poses, points, adjustment = refine(poses, points, obs, K, seed)
    diagnostics = {'seedFrames': list(seed) if seed else [], 'seedAttempts': attempts, 'frames': graph.records,
                   'registeredFrames': len(poses), 'selectedFrames': len(frames),
                   'status': 'mapped' if seed else 'no-geometrically-supported-seed',
                   'refinement': adjustment, 'scaleBasis': 'arbitrary-units'}
    return Reconstruction(poses, points, colors, obs, desc, diagnostics)
