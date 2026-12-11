"""Stereo samples in the registered sparse map's OpenCV world and baseline units."""
from __future__ import annotations

import cv2
import numpy as np


def _matcher(disparities, minimum):
    return cv2.StereoSGBM_create(
        minDisparity=minimum, numDisparities=disparities, blockSize=5,
        P1=200, P2=800, uniquenessRatio=12, speckleWindowSize=60,
        speckleRange=2, disp12MaxDiff=1, mode=cv2.STEREO_SGBM_MODE_SGBM_3WAY)


def _pair(images, k, poses, sparse, left, right, budget):
    row = {'frames': [int(left), int(right)], 'status': 'insufficient-stereo-support',
           'retainedPoints': 0}
    # Work on bounded rasters. Apply the half-pixel correction after resizing.
    first, second = images[left], images[right]
    h, w = first.shape[:2]
    ratio = min(1., 640. / max(w, h))
    size = round(w * ratio), round(h * ratio)
    sx, sy = size[0] / w, size[1] / h
    k = np.array([[sx, 0, (sx - 1) / 2], [0, sy, (sy - 1) / 2], [0, 0, 1]]) @ k
    a, b = poses[left], poses[right]
    rel_r = b[:3, :3] @ a[:3, :3].T
    rel_t = b[:3, 3] - rel_r @ a[:3, 3]
    if np.linalg.norm(rel_t) < 1e-6 or np.trace(rel_r) < 1 + 2 * np.cos(np.deg2rad(30)):
        row['status'] = 'insufficient-baseline-or-overlap'
        return None, row
    r1, r2, p1, p2, *_ = cv2.stereoRectify(
        k, None, k, None, size, rel_r, rel_t, flags=cv2.CALIB_ZERO_DISPARITY, alpha=0)
    if not np.isfinite(p1).all() or not .4 * k[0, 0] < p1[0, 0] < 2.5 * k[0, 0]:
        row['status'] = 'poor-rectification'
        return None, row
    # Put vertical and negative disparities into the matcher's horizontal positive convention.
    vertical = abs(p2[1, 3]) > abs(p2[0, 3])
    axis = int(vertical)
    flip = p2[axis, 3] > 0
    width = size[axis]

    def rectify(image, rot, proj):
        mx, my = cv2.initUndistortRectifyMap(k, None, rot, proj, size, cv2.CV_32FC1)
        raster = cv2.remap(cv2.resize(image, size, interpolation=cv2.INTER_AREA),
                           mx, my, cv2.INTER_LINEAR)
        valid = (mx >= 2) & (my >= 2) & (mx < size[0]-3) & (my < size[1]-3)
        if vertical:
            raster, valid = raster.swapaxes(0, 1), valid.T
        if flip:
            raster, valid = raster[:, ::-1], valid[:, ::-1]
        return np.ascontiguousarray(raster), valid

    rgb, mask_a = rectify(first, r1, p1)
    other, mask_b = rectify(second, r2, p2)
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY) if rgb.ndim == 3 else rgb
    gray_b = cv2.cvtColor(other, cv2.COLOR_RGB2GRAY) if other.ndim == 3 else other
    steps = min(96, (width // 4 // 16) * 16)
    if steps < 16:
        return None, row
    disparity = _matcher(steps, 0).compute(gray, gray_b).astype(np.float32) / 16
    backward = _matcher(steps, -steps).compute(gray_b, gray).astype(np.float32) / 16
    yy, xx = np.indices(gray.shape)
    target = np.clip(np.rint(xx - disparity).astype(int), 0, width - 1)
    reverse = backward[yy, target]
    mean = cv2.blur(gray.astype(np.float32), (5, 5))
    variance = cv2.blur(gray.astype(np.float32) ** 2, (5, 5)) - mean ** 2
    valid = (mask_a & mask_b[yy, target] & (disparity >= 2) & (disparity < steps-1)
             & (xx-disparity >= 0) & (reverse > -steps) & (reverse < 0)
             & (np.abs(disparity + reverse) <= 1.) & (variance >= 20.))
    # Test stereo depths against projected sparse features in this same relative map.
    cam = sparse @ a[:3, :3].T + a[:3, 3]
    rect = cam @ r1.T
    rect = rect[rect[:, 2] > 1e-5]
    if len(rect) == 0:
        return None, row
    pix = rect @ p1[:, :3].T
    uv = pix[:, :2] / pix[:, 2:3]
    u, v = (uv[:, 1], uv[:, 0]) if vertical else (uv[:, 0], uv[:, 1])
    if flip:
        u = width - 1 - u
    visible = (u >= 0) & (v >= 0) & (u < width - 1) & (v < gray.shape[0] - 1)
    i, j = np.rint(v[visible]).astype(int), np.rint(u[visible]).astype(int)
    support = valid[i, j]
    expected = abs(p2[axis, 3]) / rect[visible, 2][support]
    agreement = np.abs(disparity[i[support], j[support]] - expected) <= np.maximum(1.5, .12 * expected)
    row.update(sparseCompared=int(support.sum()), sparseAgreed=int(agreement.sum()),
               consistentPixels=int(valid.sum()))
    if agreement.sum() < 8 or agreement.mean() < .5 or valid.sum() < 30:
        return None, row
    i, j = np.nonzero(valid)
    take = np.linspace(0, len(i) - 1, min(budget, len(i)), dtype=int)
    i, j = i[take], j[take]
    along = width - 1 - j if flip else j
    u, v = (i, along) if vertical else (along, i)
    z = abs(p2[axis, 3]) / disparity[i, j]
    xyz_rect = np.column_stack(((u-p1[0, 2])*z/p1[0, 0], (v-p1[1, 2])*z/p1[1, 1], z))
    xyz = (xyz_rect @ r1 - a[:3, 3]) @ a[:3, :3]
    colors = rgb[i, j]
    if colors.ndim == 1:
        colors = np.repeat(colors[:, None], 3, axis=1)
    row.update(status='accepted', retainedPoints=len(xyz))
    return (xyz, colors), row


def densify(images, intrinsics, poses, sparse_points, *, max_points=50_000):
    """Sample up to eight stereo pairs. Blank/occluded pixels receive no geometry."""
    if type(max_points) is not int or not 1 <= max_points <= 50_000:
        raise ValueError('Stereo point budget must be between 1 and 50000.')
    indices = sorted(poses)
    rows, points, colors = [], [], []
    if len(indices) >= 2 and len(sparse_points) >= 8:
        anchors = np.linspace(0, len(indices)-2, min(8, len(indices)-1, max_points), dtype=int)
        for slot, anchor in enumerate(anchors):
            left, right = indices[anchor:anchor+2]
            budget = max_points // len(anchors) + int(slot < max_points % len(anchors))
            samples, row = _pair(images, intrinsics, poses, sparse_points, left, right, budget)
            rows.append(row)
            if samples is not None:
                points.append(samples[0])
                colors.append(samples[1])
    xyz = np.concatenate(points) if points else np.empty((0, 3))
    rgb = np.concatenate(colors) if colors else np.empty((0, 3), dtype=np.uint8)
    return xyz, rgb, {'schema': 'brainsnn.slamer-stereo.v1', 'method': 'rectified-pair-sgbm',
                      'status': 'available' if len(xyz) else 'insufficient-stereo-support',
                      'scaleBasis': 'arbitrary-units', 'metricVerified': False,
                      'collisionQualified': False, 'points': len(xyz), 'pairs': rows}
