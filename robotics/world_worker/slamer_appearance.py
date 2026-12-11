"""Fit local Gaussian footprints at reconstructed landmarks for visual comparison."""
from hashlib import sha256
from pathlib import Path

import numpy as np

from .geometry import ARENA_CLOUD_MAX_POINTS, MAX_PREVIEW_COORDINATE
from .gaussian_shards import ply_header
from .splat_compact import SH_C0

FIELDS = ('x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity',
          'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3')


def fit_preview(path, points, colors):
    """Return a standard SH0 Gaussian PLY descriptor, or None without local support."""
    path = Path(path)
    xyz = np.asarray(points, dtype=np.float64)
    rgb = np.asarray(colors)
    if (xyz.ndim != 2 or xyz.shape[1] != 3 or len(xyz) > ARENA_CLOUD_MAX_POINTS
            or rgb.shape != xyz.shape or not np.isfinite(xyz).all() or not np.isfinite(rgb).all()
            or (np.abs(xyz) > MAX_PREVIEW_COORDINATE).any() or (rgb < 0).any() or (rgb > 255).any()):
        raise ValueError('Expected bounded finite XYZ landmarks and their observed RGB colours.')
    if len(xyz) < 6:
        return None
    try:
        from scipy.spatial import cKDTree
        from scipy.spatial.transform import Rotation
    except ImportError:
        return None
    # Repeated landmarks can share a centre. Duplicates do not provide new
    # directional support; fit once per distinct location, then restore the
    # original landmark order (and its individual colours) on output.
    centres, membership = np.unique(xyz, axis=0, return_inverse=True)
    membership = membership.reshape(-1)
    if len(centres) < 6:
        return None
    neighbours = min(12, len(centres))
    distances, indices = cKDTree(centres).query(centres, k=neighbours)
    radius = distances[:, -1]
    support = radius[radius > 0]
    if len(support) == 0:
        return None
    # Prevent isolated far-away landmarks from turning into broad sheets that
    # span unobserved space. Preserve their positions and colours in the PLY.
    max_scale = min(float(np.median(support)) * .6, float(np.exp(8)))
    min_scale = float(np.exp(-12))  # smallest supported scale in the browser
    if max_scale < min_scale:
        return None
    offsets = centres[indices] - centres[:, None, :]
    offsets -= offsets.mean(axis=1, keepdims=True)
    eigenvalues, axes = np.linalg.eigh(offsets.swapaxes(1, 2) @ offsets / neighbours)
    # Columns of axes are the ellipsoid directions. A quaternion encodes
    # a proper rotation. Flipping one principal axis preserves the covariance.
    axes[np.linalg.det(axes) < 0, :, 0] *= -1
    widths = np.sqrt(np.maximum(eigenvalues, 0))
    upper = np.clip(radius * .5, min_scale, max_scale)[:, None]
    widths = np.clip(widths, np.maximum(min_scale, upper * .06), upper)
    xyzw = Rotation.from_matrix(axes).as_quat()
    data = np.empty((len(xyz), len(FIELDS)), dtype='<f4')
    data[:, :3] = xyz
    data[:, 3:6] = (rgb.astype(float) / 255 - .5) / SH_C0
    data[:, 6] = np.log(.7 / .3)  # fixed logit opacity, unoptimized
    data[:, 7:10] = np.log(widths)[membership]
    data[:, 10:14] = xyzw[:, [3, 0, 1, 2]][membership]
    encoded = ply_header(len(data), FIELDS) + data.tobytes()
    with path.open('xb') as stream:
        stream.write(encoded)
    return {'name': path.name, 'kind': 'visual', 'representation': 'gaussian-splat',
            'role': 'appearance', 'coordinate_frame': 'colmap', 'units': 'arbitrary',
            'point_count': len(xyz), 'bytes': len(encoded), 'sha256': sha256(encoded).hexdigest(),
            'fit': 'local-neighbourhood-covariance', 'neighbours': neighbours,
            'colour': 'observed-landmark-rgb-as-sh0', 'opacity': .7,
            'photometricallyTrained': False, 'metricVerified': False, 'collisionGeometry': False}
