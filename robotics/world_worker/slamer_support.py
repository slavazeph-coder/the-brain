"""Screen a frozen SLAMer map for offline review and sparse pointmap export.

Use the same camera worksheet, floor alignment and object separation as the IFC
path. A pixel projected from the map is a hypothesis about visibility, even
after z-buffering. Missing pixels and gaps below clusters are unknown space.
"""
import math
from pathlib import Path

import numpy as np

from . import comparison_measurements as measures
from . import reconstruction_comparison as rc
from .geometry import ARENA_CLOUD_MAX_POINTS
from .measurement_check import points_sha256

MAX_ERROR_M = .03
MAX_TILT_DEG = 2.


def _basis(base):
    measures._exact(base, ('origin', 'forward', 'up'), (), 'simulation base')
    origin, forward, up = measures._matrix([base[k] for k in ('origin', 'forward', 'up')],
                                           3, 3, 1e7, 'simulation base vectors')
    axes = np.stack((forward, np.cross(up, forward), up))
    if not np.allclose(axes @ axes.T, np.eye(3), atol=1e-5, rtol=0):
        raise ValueError('Supply orthogonal unit forward and up vectors in the reconstruction frame.')
    return origin, axes


def _cloud(cameras, arm_dir, factor, *, sparse=False):
    from . import scene_usd
    dense = not sparse and 'densePointCloudSha256' in cameras
    name = 'dense.ply' if dense else 'points.ply'
    path = rc.regular_source(Path(arm_dir) / name, 16 * 1024**2)
    digest = rc.sha(path)
    if digest != cameras.get('densePointCloudSha256' if dense else 'pointCloudSha256'):
        raise ValueError('SLAMer geometry differs from its camera ledger.')
    rows = scene_usd.read_ply(path)
    if len(rows) > ARENA_CLOUD_MAX_POINTS or rc.sha(path) != digest or not np.isfinite(rows).all():
        raise ValueError('Expected unchanged, finite SLAMer geometry within the point budget.')
    cloud = scene_usd.to_arena_cloud(rows, coordinate_frame='colmap', source=name, metres_per_unit=factor)
    return cloud, digest


def _support(cloud):
    """Keep compiler object identities, separate observed heights from inferred bases."""
    from robotics.scene_compiler import scene_compiler as compiler
    pts = cloud['points']
    floor = compiler.floor_plane(pts, cloud['floorEstimate'])
    extents = np.percentile(np.asarray(pts)[:, [0, 2]], [2, 98], axis=0)
    if compiler.grid_cells(*extents.T) > compiler.MAX_GRID_CELLS:
        raise ValueError('Scaled geometry exceeds the scene compiler grid budget.')
    margin, walls, _, objects = compiler.analyse(pts, floor, metric=True)
    array = np.asarray(pts)
    floor_mask = np.abs(array[:, 1] - floor) <= margin
    xz = array[floor_mask][:, [0, 2]]
    # The compiler can align a narrow stripe or a tiny outlying patch. Require
    # a genuine two-dimensional floor footprint before relying on its tilt.
    minor = 0.
    if len(xz) >= 3:
        _, _, axes = np.linalg.svd(xz - xz.mean(axis=0), full_matrices=False)
        minor = float(np.ptp(np.percentile(xz @ axes[1], [5, 95])))
    labels = np.zeros(len(pts), dtype=np.uint16)
    records = []
    for i, obj in enumerate(objects, 1):
        members = obj['members']
        labels[members] = i
        direction = np.array([math.cos(obj['yaw']), math.sin(obj['yaw'])])
        local = xz - obj['centre']
        inside = ((np.abs(local @ direction) <= obj['length'] / 2) &
                  (np.abs(local @ [-direction[1], direction[0]]) <= obj['thickness'] / 2))
        gap = float(array[members, 1].min() - floor)
        records.append({'id': i, 'points': len(members), 'observedGapM': gap,
                        'floorPointsBelow': int(inside.sum()), 'baseInference': obj['y0'] == floor,
                        'box': {k: obj[k] for k in ('centre', 'length', 'thickness', 'yaw', 'y0', 'y1')}})
    return {'coordinateFrame': cloud['coordinateFrame'], 'fromSource': cloud['fromSource'],
            'pointsSha256': points_sha256(cloud), 'floorY': floor, 'floorMarginM': margin,
            'floorPoints': len(xz), 'minorFloorSpreadM': minor, 'wallCount': len(walls), 'objects': records,
            'clearanceVerified': False, 'contactVerified': False,
            'scope': 'Cluster gap is the lowest observed point above the estimated floor. Unseen volume remains unknown.'}, labels


def _project(xyz, view):
    """Nearest positive-depth sample per prepared pixel, with deterministic ties."""
    pose = view['pose']
    camera = xyz @ pose[:, :3].T + pose[:, 3]
    ids = np.flatnonzero(camera[:, 2] > 0)
    visible = camera[ids]
    fx, fy, cx, cy = view['calibration']['params']
    uv = visible[:, :2] / visible[:, 2:] * [fx, fy] + [cx, cy]
    size = np.array([view['width'], view['height']])
    valid = ((uv >= -.5) & (uv < size - .5)).all(axis=1)
    pixels = np.floor(uv[valid] + .5).astype(np.int32)
    ids = ids[valid]
    linear = pixels[:, 1] * size[0] + pixels[:, 0]
    order = np.lexsort((ids, camera[ids, 2], linear))
    take = order[np.unique(linear[order], return_index=True)[1]]
    return pixels[take], ids[take]


def _export(out, cloud, digest, views, frames, measurements, labels, origin, axes):
    # Undo only the scene transform. Retain the same trimmed map rows and object IDs.
    transform = np.asarray(cloud['fromSource'])
    xyz = (np.asarray(cloud['points'])[:, :3] - transform[:, 3]) @ np.linalg.inv(transform[:, :3]).T
    scale = measurements['scale']['metresPerReconstructionUnit']
    xyz_base = (xyz - origin) @ axes.T * scale
    offsets, pixels, indices, records = [0], [], [], []
    for image, view in views.items():
        uv, ids = _project(xyz, view)
        pixels.append(uv)
        indices.append(ids)
        offsets.append(offsets[-1] + len(ids))
        records.append({'image': image, 'imageSha256': frames[image]['sha256'], 'samples': len(ids),
                        'width': view['width'], 'height': view['height']})
    if not offsets[-1]:
        return None
    path = Path(out) / 'pointmap.npz'
    with path.open('xb') as stream:
        np.savez_compressed(stream, xyz_base_m=xyz_base.astype('<f4'), object_id=labels,
                            uv=np.concatenate(pixels), point_index=np.concatenate(indices).astype('<i4'),
                            offsets=np.asarray(offsets, dtype='<i4'))
    return {'name': path.name, 'sha256': rc.sha(path), 'sources': measurements['sources'],
            'sourcePlySha256': digest, 'frames': records, 'samples': offsets[-1],
            'originReconstructionUnits': origin.tolist(), 'forwardLeftUp': axes.tolist(),
            'metresPerReconstructionUnit': scale, 'referenceBasis': measurements['referenceBasis'],
            'scope': 'Sparse projected estimates for offline simulation only. Unlisted pixels are unknown.',
            'metricVerified': False, 'collisionQualified': False, 'policyExecuted': False}


def assess(capture, cameras, arm_dir, annotations=None, *, base=None, out=None):
    """Score the one calibration and all withheld spans. Never refit from a check."""
    reasons = []
    report = {'schema': 'brainsnn.slamer-support.v1', 'status': 'held', 'passed': False,
              'reasons': reasons, 'measurements': None, 'spanErrorM': None, 'floorTiltDeg': None,
              'floorReference': None, 'support': None, 'pointmap': None,
              'metricVerified': False, 'independentGravityValidated': False,
              'surveyAccuracyValidated': False, 'physicalRobotValidated': False}
    if base is not None:
        origin, axes = _basis(base)
    if annotations is None:
        reasons.append('A calibration reading and a distinct withheld span are required.')
        return report
    frames = measures._frames(capture)
    if cameras.get('captureSha256') != capture['captureSha256']:
        raise ValueError('SLAMer cameras must match the checked capture.')
    views = measures._cameras(cameras, frames)
    for image, view in views.items():
        calibration = view['calibration']
        if (calibration['model'] != 'PINHOLE' or calibration['pixelConvention'] != 'integer-centres'
                or not np.array_equal(view['transform'], np.eye(3))
                or any(view[k] != frames[image][k] for k in ('width', 'height'))):
            raise ValueError('Use SLAMer pinhole cameras in the original prepared raster.')
    measured = report['measurements'] = measures.score(cameras, annotations, capture)
    summary = measured['summary']
    factor = measured['scale']['metresPerReconstructionUnit']
    if factor is None:
        reasons.append('Calibration did not triangulate.')
        return report
    if any(s['uncertaintyMeters'] > MAX_ERROR_M for s in measured['spans']):
        reasons.append('Reading uncertainty exceeds the 3 cm comparison limit.')
    if not summary['allRequestedHeldOutAvailable']:
        reasons.append('Require at least one withheld span and all withheld spans to triangulate.')
    else:
        error = report['spanErrorM'] = summary['heldOutMaxAbsoluteErrorMeters']
        if error > MAX_ERROR_M:
            reasons.append('Maximum withheld span error exceeds 3 cm.')
        # Different landmark IDs can still duplicate the original calibration pixels.
        positions = {p['id']: np.asarray(p['positionReconstructionUnits']) for p in measured['landmarks']}
        endpoints = [np.array([positions[k] for k in s['landmarks']]) for s in measured['spans']]
        for i, pair in enumerate(endpoints):
            if any(np.max(np.linalg.norm(pair - other, axis=1)) * factor < .001
                   for prior in endpoints[:i] for other in (prior, prior[::-1])):
                reasons.append('Duplicate reconstructed span endpoints within 1 mm.')
                break
    cloud, digest = _cloud(cameras, arm_dir, factor)
    if (cloud['source'] == 'dense.ply' and cloud['provenance']['totalPoints'] >= 30
            and not cloud['provenance']['floorAligned']):
        # Only a failed floor fit allows a fallback. Never retry a checksum
        # failure, or choose a cloud by looking at withheld distances.
        report['rejectedDenseFloor'] = {'sourcePlySha256': digest, 'floorAligned': False,
                                        'inliers': cloud['provenance']['floorInlierFraction']}
        cloud, digest = _cloud(cameras, arm_dir, factor, sparse=True)
    report.update(sourcePlySha256=digest, sourcePlyName=cloud['source'])
    if not cloud['provenance']['floorAligned'] or cloud['provenance']['totalPoints'] < 30:
        reasons.append('Insufficient evidence for automatic floor alignment.')
        return report
    normal = np.asarray(cloud['fromSource'])[1, :3] / factor
    floor = measured['floor']
    if floor['status'] == 'unavailable':
        reasons.append('Annotated floor could not be triangulated.')
    if floor['status'] == 'available':
        annotated = abs(normal @ floor['normalInReconstructionFrame'])
        angle = math.degrees(math.acos(np.clip(annotated, -1., 1.)))
        report['annotatedFloorTiltDeg'] = angle
        if floor['planeRmsMeters'] > MAX_ERROR_M:
            reasons.append('Annotated floor plane RMS exceeds 3 cm.')
        if base is not None and angle > MAX_TILT_DEG:
            reasons.append('Annotated and automatically estimated floors disagree by more than 2 degrees.')
    if base is not None:
        reference = 'declared-base-up'
        cosine = normal @ axes[2]
    elif floor['status'] == 'available':
        reference = 'annotated-geometry'
        cosine = annotated
    else:
        reference = 'seed-camera-minus-y'
        cosine = -normal[1]
        reasons.append('Seed camera up is assumed. Supply floor landmarks or a declared simulation base.')
    tilt = math.degrees(math.acos(np.clip(cosine, -1., 1.)))
    report.update(floorTiltDeg=tilt, floorReference=reference)
    if tilt > MAX_TILT_DEG:
        reasons.append('Estimated floor differs from the reference by more than 2 degrees.')
    report['support'], labels = _support(cloud)
    if report['support']['floorPoints'] < 20 or report['support']['minorFloorSpreadM'] < .2:
        reasons.append('Require 20 floor samples spanning at least 20 cm along the minor floor axis.')
    if out is not None and base is not None and not reasons:
        report['pointmap'] = _export(out, cloud, digest, views, frames, measured, labels, origin, axes)
        if report['pointmap'] is None:
            reasons.append('No points could be projected into registered cameras.')
    if not reasons:
        report.update(status='passed', passed=True)
    return report
