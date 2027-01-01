"""Score sparse map reprojections in prepared JPEGs excluded from SLAMER mapping."""
import argparse
import hashlib
import json
from pathlib import Path
import sys

import numpy as np

from . import reconstruction_comparison as comparison
from .comparison_slamer import camera_parameters, _load_rgb


def _landmark_bank(model):
    # One training descriptor per map landmark avoids treating repeated views
    # of one landmark as competing nearest neighbours.
    seen = {}
    for frame in sorted(model.observations):
        ids, _ = model.observations[frame]
        for point_id, descriptor in zip(ids, model.descriptors[frame], strict=True):
            seen.setdefault(int(point_id), descriptor)
    ids = np.array(sorted(seen), dtype=int)
    return ids, np.asarray([seen[i] for i in ids], dtype=np.float32)


def _matches(image, ids, bank):
    import cv2
    from .slamer_geometry import _extract
    features = _extract(image, cv2.SIFT_create(nfeatures=1700, contrastThreshold=.025))
    desc = features.descriptors
    if len(desc) == 0 or len(ids) < 2:
        return len(desc), np.empty(0, int), np.empty((0, 2))
    matcher = cv2.BFMatcher(cv2.NORM_L2)
    candidates = matcher.knnMatch(desc, bank, k=2)
    mutual = matcher.match(bank, desc)
    matches = sorted((a for a, b in candidates
                      if a.distance < .75 * b.distance and mutual[a.trainIdx].trainIdx == a.queryIdx),
                     key=lambda a: (a.distance, a.queryIdx))
    # SIFT can yield several orientations for one image location. Keep only one
    # so the same observed pixel cannot participate in both PnP and scoring.
    pixels, landmarks, cells = [], [], set()
    for match in matches:
        pixel = features.xy[match.queryIdx]
        cell = tuple(round(u) for u in pixel)
        if cell not in cells:
            cells.add(cell)
            pixels.append(pixel)
            landmarks.append(ids[match.trainIdx])
    return len(desc), np.asarray(landmarks, dtype=int), np.asarray(pixels).reshape(-1, 2)


def _cells(pixels, size):
    return len(set(map(tuple, np.clip(np.floor(pixels * (4 / np.array(size))), 0, 3).astype(int))))


def _fit_mask(ids):
    # Partition by map ID before fitting a pose or inspecting residuals.
    return np.array([hashlib.sha256(str(int(i)).encode()).digest()[0] % 2 == 0 for i in ids], dtype=bool)


def _score_pose(points, ids, pixels, k, size):
    import cv2
    fit = _fit_mask(ids)
    test = ~fit
    report = {'status': 'refused', 'fitMatches': int(fit.sum()), 'scoringMatches': int(test.sum()),
              'fitInliers': 0, 'score': None, 'scoringCellsOf16': _cells(pixels[test], size)}
    if fit.sum() < 8 or test.sum() < 6 or report['scoringCellsOf16'] < 3:
        return {**report, 'reason': 'Insufficient disjoint fit or scoring observations across the image.'}
    xyz = np.ascontiguousarray(points[ids], dtype=np.float64)
    uv = np.ascontiguousarray(pixels, dtype=np.float64)
    ok, rvec, tvec, inliers = cv2.solvePnPRansac(
        xyz[fit], uv[fit], k, None, iterationsCount=200, reprojectionError=3., confidence=.999,
        flags=cv2.SOLVEPNP_EPNP)
    if not ok or inliers is None:
        return {**report, 'reason': 'Pose estimation failed on fit observations.'}
    inliers = inliers.ravel()
    report['fitInliers'] = int(len(inliers))
    if len(inliers) < max(8, .5 * fit.sum()) or _cells(uv[fit][inliers], size) < 3:
        return {**report, 'reason': 'Pose has insufficient geometric support in fit observations.'}
    rvec, tvec = cv2.solvePnPRefineLM(xyz[fit][inliers], uv[fit][inliers], k, None, rvec, tvec)
    rot = cv2.Rodrigues(rvec)[0]
    cam = xyz @ rot.T + tvec.reshape(3)
    with np.errstate(invalid='ignore', divide='ignore'):
        h = cam @ k.T
        errors = np.linalg.norm(h[:, :2] / h[:, 2, None] - uv, axis=1)
    valid = (cam[:, 2] > 0) & np.isfinite(errors)
    if np.count_nonzero((valid & (errors <= 3))[fit][inliers]) < max(8, .5 * fit.sum()):
        return {**report, 'reason': 'Refined pose lacks front-facing fit inliers.'}
    residual = errors[test & valid]
    return {**report, 'status': 'scored', 'score': {
        'projectable': int(len(residual)), 'invalidOrBehind': int(test.sum() - len(residual)),
        'medianProjectableErrorPx': float(np.median(residual)) if len(residual) else None,
        'p90ProjectableErrorPx': float(np.percentile(residual, 90)) if len(residual) else None,
        'fractionWithin3PxOfAllScoringMatches': float(np.count_nonzero(residual <= 3) / test.sum()),
    }}


def evaluate(case, holdout, intrinsics):
    from .slamer_geometry import reconstruct
    case = Path(case)
    receipt = comparison.validate_capture(case)
    rows = receipt['frames']
    names = {r['image'] for r in rows}
    selected = set(holdout)
    if not selected or len(selected) != len(holdout) or not selected <= names or len(rows) - len(selected) < 3:
        raise ValueError('Choose unique held-out JPEG names from the case and retain at least three mapping frames.')
    params, basis = camera_parameters(rows, intrinsics)
    fx, fy, cx, cy = params
    k = np.array([[fx, 0., cx], [0., fy, cy], [0., 0., 1.]])
    train = [r for r in rows if r['image'] not in selected]
    held = [r for r in rows if r['image'] in selected]
    train_hashes = {r['sha256'] for r in train}
    if train_hashes & {r['sha256'] for r in held} or len({r['sha256'] for r in held}) != len(held):
        raise ValueError('Duplicate prepared JPEG bytes in the held-out split.')

    decoded_hashes = set()
    def mapping_rasters():
        for row in train:
            rgb = _load_rgb(case / 'frames' / row['image'], row)
            decoded_hashes.add(hashlib.sha256(rgb).digest())
            yield rgb

    model = reconstruct(mapping_rasters(), k)
    return score_split(case, receipt, train, held, model, k, basis, decoded_hashes)


def score_split(case, receipt, train, held, model, k, basis, decoded_hashes):
    """Score a frozen training map. Disallow duplicate pixels within each evaluation."""
    size = (train[0]['width'], train[0]['height'])
    params = [float(k[i, j]) for i, j in ((0, 0), (1, 1), (0, 2), (1, 2))]
    decoded_hashes = set(decoded_hashes)

    def binding(row):
        return {'image': row['image'], 'sha256': row['sha256']}

    ids, bank = _landmark_bank(model)
    frozen = hashlib.sha256(np.ascontiguousarray(model.points, dtype='<f8').tobytes()).hexdigest()
    views = []
    for row in held:
        view = binding(row)
        rgb = _load_rgb(case / 'frames' / row['image'], row)
        decoded_digest = hashlib.sha256(rgb).digest()
        if decoded_digest in decoded_hashes:
            raise ValueError('Held-out image duplicates decoded pixels from another frame.')
        decoded_hashes.add(decoded_digest)
        if not len(ids):
            views.append({**view, 'status': 'refused', 'reason': 'Mapping produced no supported landmarks.', 'score': None})
            continue
        features, matched, pixels = _matches(rgb, ids, bank)
        views.append({**view, 'detectedFeatures': features, 'matchedLandmarks': len(matched),
                      **_score_pose(model.points, matched, pixels, k, size)})
    if comparison.validate_capture(case)['captureSha256'] != receipt['captureSha256']:
        raise ValueError('Capture changed during held-out evaluation.')
    return {'schema': 'brainsnn.slamer-heldout-views.v1', 'captureSha256': receipt['captureSha256'],
            'mappingFrames': [binding(r) for r in train], 'mappingFramesRegistered': len(model.poses),
            'mapPoints': len(model.points), 'mapXyzFloat64LeSha256': frozen, 'describedLandmarks': len(ids),
            'intrinsicsPreparedPx': params, 'intrinsicsBasis': basis, 'nativeScaleBasis': 'arbitrary-units',
            'poseBasis': 'PnP on disjoint matched landmarks; reference camera pose unknown.',
            'evaluation': 'Sparse reprojection in prepared pixels, conditional on observable SIFT correspondences.',
            'heldoutViews': views, 'requestedViews': len(held),
            'scoredViews': sum(v['status'] == 'scored' for v in views),
            'metricVerified': False, 'physicalRobotValidated': False}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--case', type=Path, required=True)
    parser.add_argument('--holdout', action='append', required=True, metavar='FRAME.jpg',
                        help='Repeat per frozen JPEG excluded from mapping.')
    parser.add_argument('--intrinsics', nargs=4, type=float, required=True, metavar=('FX', 'FY', 'CX', 'CY'))
    parser.add_argument('--out', type=Path, required=True, help='Fresh JSON score receipt.')
    args = parser.parse_args(argv)
    try:
        report = evaluate(args.case, args.holdout, args.intrinsics)
        with args.out.open('x', encoding='utf-8') as stream:
            stream.write(json.dumps(report, indent=2, allow_nan=False) + '\n')
    except (ValueError, OSError, RuntimeError, ImportError) as error:
        print(error, file=sys.stderr)
        return 2
    return 0 if report['scoredViews'] == report['requestedViews'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
