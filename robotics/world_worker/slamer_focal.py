"""Estimate a shared pinhole focal length from independent fundamental matrices."""
import cv2
import numpy as np

from .phone_vo import PhoneMapper
from .slamer_geometry import _extract


def _focal(F, width, height):
    # E = K^T F K must have two equal non-zero singular values. Express image
    # coordinates relative to the raster centre and long side for conditioning.
    side = max(width, height)
    transform = np.array([[side, 0, (width-1)/2], [0, side, (height-1)/2], [0, 0, 1.]])
    centered = transform.T @ F @ transform
    ratios = np.geomspace(.32, 2.5, 121)
    Ks = np.array([np.diag([r, r, 1.]) for r in ratios])
    singular = np.linalg.svd(Ks @ centered @ Ks, compute_uv=False)
    gaps = 1 - singular[:, 1] / np.maximum(singular[:, 0], 1e-12)
    index = int(np.argmin(gaps))
    # A flat curve (e.g. parallel cameras) supplies no focal evidence. Test
    # sensitivity at roughly +/-20%, and exclude minima pinned to a search bound.
    if (index < 11 or index >= len(ratios)-11 or gaps[index] > .045
            or min(gaps[index-11], gaps[index+11]) - gaps[index] < .003):
        return None
    return float(ratios[index] * side)


def estimate(images):
    height, width = images[0].shape[:2]
    indices = np.unique(np.linspace(0, len(images)-1, min(9, len(images)), dtype=int))
    detector = cv2.SIFT_create(nfeatures=1300, contrastThreshold=.025)
    features = {i: _extract(images[i], detector) for i in indices}
    matcher = PhoneMapper(np.eye(3))
    matcher.matcher = cv2.BFMatcher(cv2.NORM_L2)
    candidates = []
    for gap in (1, 2):
        for a, b in zip(indices, indices[gap:]):
            first, second = features[a], features[b]
            pairs = np.asarray(matcher.matches(first.descriptors, second.descriptors), dtype=int)
            if len(pairs) < 35:
                continue
            p, q = first.xy[pairs[:, 0]], second.xy[pairs[:, 1]]
            F, inlier = cv2.findFundamentalMat(p, q, cv2.USAC_MAGSAC, 1.2, .999, 2000)
            if F is None or F.shape != (3, 3) or inlier is None or inlier.sum() < 35:
                continue
            p, q = p[inlier.ravel() != 0], q[inlier.ravel() != 0]
            if np.any(np.ptp(p, axis=0) < .40 * np.array([width, height])):
                continue
            _, planar = cv2.findHomography(p, q, cv2.RANSAC, 1.5, maxIters=600)
            if planar is None or planar.mean() > .85:
                continue
            focal = _focal(F, width, height)
            if focal is not None:
                candidates.append({'frames': [int(a), int(b)], 'inliers': len(p), 'focalPixels': focal})
    report = {'method': 'multi-pair-essential-singular-values', 'status': 'insufficient-evidence',
              'candidates': candidates, 'focalPixels': None}
    if len(candidates) < 3:
        return report
    values = np.array([c['focalPixels'] for c in candidates])
    median = np.median(values)
    keep = abs(np.log(values / median)) <= np.log(1.12)
    accepted = [c for c, ok in zip(candidates, keep) if ok]
    views = {i for c in accepted for i in c['frames']}
    # Require agreeing pairs across several views. Pure rotation, a single
    # plane or nearly constant disparity can satisfy epipolar residuals alone.
    if len(accepted) >= max(3, int(np.ceil(.65 * len(candidates)))) and len(views) >= 4:
        report.update(status='estimated', focalPixels=float(np.median(values[keep])),
                      consensusPairs=len(accepted), consensusViews=len(views))
    return report
