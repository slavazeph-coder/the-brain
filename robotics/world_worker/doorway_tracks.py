"""Supplement split-wall evidence with measured image tracks in a SLAMer video.

A jamb plane selects the search region only. Fit depths from independently tracked
pixels, including the presumed aperture. Never project a return onto the plane.
"""
from pathlib import Path

import cv2
import numpy as np

from . import comparison_measurements as measurements
from . import comparison_slamer, reconstruction_comparison as rc

WINDOW = 5
MAX_CORNERS = 4000
MIN_BASELINE_M = .25
MIN_PARALLAX_DEG = 5.
MAX_REPROJECTION_PX = .7
MAX_ROUND_TRIP_PX = .5
MAX_PATCH_ERROR = 22.
# Columns are start index in the prepared capture, world XYZ, then five (u,v) pairs.
COLUMNS = 4 + 2 * WINDOW


def _cameras(cameras, capture, transform):
    """Require SLAMer's original pinhole rasters. Gaps break tracks."""
    if (cameras.get('captureSha256') != capture['captureSha256']
            or cameras.get('coordinateFrame') != 'slamer-v2-opencv-arbitrary'
            or len(capture['sources']) != 1 or capture['sources'][0]['kind'] != 'video'):
        raise ValueError('Use SLAMer poses bound to one prepared video.')
    views = measurements._cameras(cameras, measurements._frames(capture))
    inverse = np.linalg.inv(np.vstack([transform, [0., 0., 0., 1.]]))
    projections, centres = {}, {}
    for i, frame in enumerate(capture['frames']):
        view = views.get(frame['image'])
        if view is None:
            continue
        model = view['calibration']
        if (model['model'] != 'PINHOLE' or model['pixelConvention'] != 'integer-centres'
                or not np.array_equal(view['transform'], np.eye(3))
                or (view['width'], view['height']) != (frame['width'], frame['height'])):
            raise ValueError('Doorway tracking requires native prepared pinhole coordinates.')
        fx, fy, cx, cy = model['params']
        camera = np.array([[fx, 0, cx], [0, fy, cy], [0, 0, 1]])
        pose = view['pose']
        projections[i] = camera @ pose @ inverse
        centres[i] = transform @ np.r_[-pose[:, :3].T @ pose[:, 3], 1.]
    return projections, centres


def _seed(image, projection, centre, landmarks):
    corners = cv2.goodFeaturesToTrack(image, maxCorners=MAX_CORNERS, qualityLevel=.012, minDistance=3)
    if corners is None:
        return np.empty((0, 2), np.float32)
    corners = corners.reshape(-1, 2)
    a, b = landmarks[:2]
    bottom, top = sorted(landmarks[2:], key=lambda p: p[1])
    along = b - a
    along[1] = 0.
    span = np.linalg.norm(along)
    if span < .25:
        return np.empty((0, 2), np.float32)
    along /= span
    normal = np.cross(along, [0., 1., 0.])
    midpoint = (a + b) / 2
    rays = np.c_[corners, np.ones(len(corners))] @ np.linalg.inv(projection[:, :3]).T
    denom = rays @ normal
    depths = np.divide((midpoint - centre) @ normal, denom,
                       out=np.zeros_like(denom), where=np.abs(denom) > 1e-9)
    hits = centre + depths[:, None] * rays
    keep = ((depths > 0) & (np.abs((hits - midpoint) @ along) < span / 2 + .7)
            & (hits[:, 1] > bottom[1] - .25) & (hits[:, 1] < top[1] + 1.2))
    return corners[keep]


def _follow(images, corners):
    """Keep only bidirectional subpixel tracks observed throughout the window."""
    tracks = [corners]
    options = {'winSize': (15, 15), 'maxLevel': 3}
    for first, second in zip(images, images[1:]):
        if not len(tracks[-1]):
            return None
        start = tracks[-1]
        end, found, error = cv2.calcOpticalFlowPyrLK(first, second, start, None, **options)
        back, returned, _ = cv2.calcOpticalFlowPyrLK(second, first, end, None, **options)
        keep = ((found.ravel() == 1) & (returned.ravel() == 1)
                & (np.linalg.norm(start - back, axis=1) < MAX_ROUND_TRIP_PX)
                & (error.ravel() < MAX_PATCH_ERROR)
                & np.all((end >= 0) & (end < np.array(second.shape[::-1]) - 1), axis=1))
        tracks = [row[keep] for row in tracks] + [end[keep]]
    return np.array(tracks) if len(tracks[-1]) else None


def _triangulate(tracks, projections, first, last):
    """End frames estimate depth. Three intervening frames test the solution."""
    raw = cv2.triangulatePoints(projections[0], projections[-1],
                                tracks[0].T.astype(float), tracks[-1].T.astype(float)).T
    finite = np.isfinite(raw).all(axis=1) & (np.abs(raw[:, 3]) > 1e-9)
    points = raw[finite] / raw[finite, 3:]
    tracks = tracks[:, finite]
    visible = np.ones(len(points), dtype=bool)
    for projection, observed in zip(projections, tracks):
        camera = points @ projection.T
        positive = camera[:, 2] > 1e-6
        residual = camera[:, :2] / np.where(positive, camera[:, 2], 1.)[:, None] - observed
        visible &= positive & (np.linalg.norm(residual, axis=1) < MAX_REPROJECTION_PX)
    xyz = points[:, :3]
    a, b = xyz - first, xyz - last
    lengths = np.linalg.norm(a, axis=1) * np.linalg.norm(b, axis=1)
    visible &= np.abs(np.sum(a * b, axis=1)) < np.cos(np.radians(MIN_PARALLAX_DEG)) * lengths
    return np.column_stack([xyz[visible], *(row[visible] for row in tracks)])


def recover(case, capture, cameras, transform, landmarks):
    try:
        return _recover(case, capture, cameras, transform, landmarks)
    except (cv2.error, np.linalg.LinAlgError) as exc:
        raise ValueError('Cannot triangulate this camera sequence.') from exc


def _recover(case, capture, cameras, transform, landmarks):
    frames = capture['frames']
    if len({(r['width'], r['height']) for r in frames}) != 1:
        raise ValueError('Use one fixed raster throughout a doorway video.')
    projections, centres = _cameras(cameras, capture, np.asarray(transform, dtype=float))
    images, rows, windows = {}, [], []
    for i in range(len(frames) - WINDOW + 1):
        images.pop(i - 1, None)
        indices = range(i, i + WINDOW)
        if not all(j in projections for j in indices):
            continue
        first, last = centres[i], centres[i + WINDOW - 1]
        baseline = np.linalg.norm(first - last)
        if baseline < MIN_BASELINE_M or len({frames[j]['sha256'] for j in indices}) != WINDOW:
            continue
        for j in indices:
            if j not in images:
                path = Path(case) / 'frames' / frames[j]['image']
                images[j] = cv2.cvtColor(comparison_slamer._load_rgb(path, frames[j]), cv2.COLOR_RGB2GRAY)
        corners = _seed(images[i], projections[i], first, landmarks)
        tracks = _follow([images[j] for j in indices], corners)
        summary = {'startIndex': i, 'baselineMeters': float(baseline), 'corners': len(corners), 'accepted': 0}
        windows.append(summary)
        if tracks is None:
            continue
        matches = _triangulate(tracks, [projections[j] for j in indices], first, last)
        summary['accepted'] = len(matches)
        rows.append(np.column_stack([np.full(len(matches), i), matches]))
    result = np.vstack(rows) if rows else np.empty((0, COLUMNS))
    return result, {
        'schema': 'brainsnn.doorway-tracks.v1', 'algorithmSha256': rc.sha(__file__),
        'opencv': cv2.__version__, 'numpy': np.__version__, 'windowFrames': WINDOW,
        'maxCorners': MAX_CORNERS, 'minBaselineMeters': MIN_BASELINE_M, 'minParallaxDegrees': MIN_PARALLAX_DEG,
        'maxReprojectionPixels': MAX_REPROJECTION_PX, 'maxRoundTripPixels': MAX_ROUND_TRIP_PX,
        'maxPatchError': MAX_PATCH_ERROR, 'windows': windows, 'acceptedTracks': len(result),
        'columns': 'prepared start index (0-based), world X Y Z in metres, then five prepared u v pixel pairs',
        'basis': 'Five consecutive video views using the original SLAMer poses and scale. Overlapping tracks can repeat features.',
        'metricVerified': False, 'usesHeldOutReadingsForDimensions': False,
    }
