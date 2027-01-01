"""Run BrainSNN's monocular mapper on the exact prepared comparison rasters."""
from __future__ import annotations

import hashlib
import io
import math
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path

from . import comparison_measurements as measurements
from . import reconstruction_comparison as comparison
from .geometry import ARENA_CLOUD_MAX_POINTS, write_point_cloud


def camera_parameters(frames, intrinsics):
    width, height = frames[0]['width'], frames[0]['height']
    if any((frame['width'], frame['height']) != (width, height) for frame in frames):
        raise ValueError('SLAMer requires a fixed prepared raster and a single pinhole camera for the clip.')
    if intrinsics is None:
        focal = float(max(width, height))
        return [focal, focal, (width - 1) / 2, (height - 1) / 2], 'heuristic-long-side'
    if (not isinstance(intrinsics, (tuple, list)) or len(intrinsics) != 4
            or any(type(v) not in (int, float) or not math.isfinite(v) or abs(v) > 1e7 for v in intrinsics)
            or min(intrinsics[:2]) <= 0):
        raise ValueError('Supply four finite prepared-pixel pinhole parameters fx fy cx cy with positive focal lengths.')
    return [float(v) for v in intrinsics], 'operator-supplied-prepared-pixel-intrinsics'


def _load_rgb(path, frame):
    import numpy as np
    from PIL import Image

    with path.open('rb') as stream:
        data = stream.read(comparison.MAX_FRAME_BYTES + 1)
    if len(data) != frame['bytes'] or hashlib.sha256(data).hexdigest() != frame['sha256']:
        raise ValueError('Prepared frame bytes differ from the frozen capture.')
    with Image.open(io.BytesIO(data)) as image:
        return np.asarray(image.convert('RGB'))


def _write_cloud(path, points, colors):
    # The established "colmap" axis label denotes OpenCV camera axes. The
    # coordinates are kept in the same world frame as cam_from_world below.
    artifact = write_point_cloud(path, points, colors, coordinate_frame='colmap', max_points=ARENA_CLOUD_MAX_POINTS)
    return {**artifact, 'sha256': comparison.sha(path)}


def run(case, out, capture, *, intrinsics=None, estimate_focal=False, holdout=None):
    import cv2
    import numpy as np
    from . import phone_vo, slamer_appearance, slamer_dense, slamer_focal, slamer_geometry, slamer_refine

    case, out = Path(case).resolve(), Path(out)
    receipt = comparison.validate_capture(case)
    if receipt['captureSha256'] != capture['captureSha256']:
        raise ValueError('SLAMer input differs from the frozen comparison.')
    if not out.is_dir() or any(out.iterdir()):
        raise ValueError('SLAMer needs an empty output directory.')
    frames = receipt['frames']
    params, basis = camera_parameters(frames, intrinsics)
    if estimate_focal and intrinsics is not None:
        raise ValueError('Choose estimated or operator-supplied focal length.')
    selected = None
    if holdout is not None:
        from . import slamer_program
        if estimate_focal:
            raise ValueError('The checked program estimates the shared lens on training views only.')
        selected = slamer_program.solve(case, receipt, out, holdout, intrinsics)
        if selected is None:
            raise ValueError('No checked candidate initialized a sparse map. See attempts.json.')
        frames, images, result, params, basis = selected
    else:
        images = [_load_rgb(case / 'frames' / row['image'], row) for row in frames]
    tracking_path = out / 'tracking.json'
    focal = slamer_focal.estimate(images) if estimate_focal else None
    if focal is not None:
        basis = 'multi-view-estimated' if focal['focalPixels'] is not None else 'unavailable'
        params = [focal['focalPixels'], focal['focalPixels'], *params[2:]]
    coordinate_frame = 'slamer-v2-opencv-arbitrary'
    tracking = {
        'schema': 'brainsnn.slamer-tracking.v1',
        'captureSha256': receipt['captureSha256'], 'scaleBasis': 'arbitrary-units',
        'coordinateFrame': coordinate_frame,
        'implementation': {'trackingSha256': comparison.sha(slamer_geometry.__file__),
                           'refinementSha256': comparison.sha(slamer_refine.__file__),
                           'geometryPrimitivesSha256': comparison.sha(phone_vo.__file__),
                           'denseSha256': comparison.sha(slamer_dense.__file__),
                           'focalSha256': comparison.sha(slamer_focal.__file__),
                           'appearanceSha256': comparison.sha(slamer_appearance.__file__),
                           'adapterSha256': comparison.sha(__file__)},
        'intrinsics': {'basis': basis, 'params': params, 'model': 'PINHOLE', 'pixelConvention': 'integer-centres'},
        'inputs': [{'image': row['image'], 'imageSha256': row['sha256'], 'registered': False} for row in frames],
        'metricVerified': False, 'surveyAccuracyValidated': False, 'physicalRobotValidated': False,
    }
    if focal is not None:
        tracking['intrinsics']['estimation'] = focal
        if focal['focalPixels'] is None:
            tracking['tracking'] = {'status': 'intrinsics-unobservable'}
            comparison.write_json(tracking_path, tracking)
            raise ValueError('Insufficient multi-view evidence to estimate shared focal length. See tracking.json.')
    fx, fy, cx, cy = params
    K = np.array([[fx, 0., cx], [0., fy, cy], [0., 0., 1.]])
    if selected is None:
        result = slamer_geometry.reconstruct(images, K, max_points=ARENA_CLOUD_MAX_POINTS)
    else:
        tracking['reservedImages'] = holdout
        tracking['implementation']['programSha256'] = comparison.sha(slamer_program.__file__)
        tracking['attemptsSha256'] = comparison.sha(out / 'attempts.json')
    tracking['tracking'] = result.diagnostics
    for i in result.poses:
        tracking['inputs'][i]['registered'] = True
    if not result.poses or not len(result.points):
        comparison.write_json(tracking_path, tracking)
        raise ValueError('SLAMer could not initialize a supported sparse map. See tracking.json for frame outcomes.')

    camera = {'model': 'PINHOLE', 'pixelConvention': 'integer-centres', 'params': params}
    rows = []
    for index, pose in sorted(result.poses.items()):
        frame = frames[index]
        rows.append({'image': frame['image'], 'imageSha256': frame['sha256'],
                     'width': frame['width'], 'height': frame['height'],
                     'preparedWidth': frame['width'], 'preparedHeight': frame['height'],
                     'preparedToCameraPixelCenter': np.eye(3).tolist(), 'camera': camera,
                     'cam_from_world': pose[:3].tolist()})
    cameras = {'schema': comparison.CAMERA_SCHEMA, 'coordinateFrame': coordinate_frame,
               'captureSha256': receipt['captureSha256'], 'metricVerified': False, 'frames': rows}
    measurements._cameras(cameras, {row['image']: row for row in frames})
    xyz, colors, dense = slamer_dense.densify(images, K, result.poses, result.points, max_points=ARENA_CLOUD_MAX_POINTS)
    if comparison.validate_capture(case)['captureSha256'] != receipt['captureSha256']:
        raise ValueError('Shared capture changed during SLAMer reconstruction.')
    preview = _write_cloud(out / 'points.ply', result.points, result.colors)
    cameras['pointCloudSha256'] = preview['sha256']
    if len(xyz):
        dense_cloud = _write_cloud(out / 'dense.ply', xyz, colors)
        dense = {**dense, 'cloud': dense_cloud}
        cameras['densePointCloudSha256'] = dense_cloud['sha256']
    appearance = slamer_appearance.fit_preview(out / 'appearance.ply', result.points, result.colors)
    if appearance is not None:
        cameras['appearanceSha256'] = appearance['sha256']
        tracking['appearance'] = appearance
    tracking['dense'] = dense
    comparison.write_json(out / 'cameras.json', cameras)
    comparison.write_json(tracking_path, tracking)
    try:
        scipy_version = version('scipy')
    except PackageNotFoundError:
        scipy_version = None
    return {
        'engine': 'slamer-v2', 'device': {'type': 'cpu'},
        'implementation': tracking['implementation'],
        'dependencies': {'opencv': cv2.__version__, 'numpy': np.__version__, 'scipy': scipy_version},
        'scaleBasis': tracking['scaleBasis'], 'intrinsics': tracking['intrinsics'],
        **({'attemptsSha256': tracking['attemptsSha256']} if selected is not None else {}),
        'tracking': {'name': tracking_path.name, 'sha256': comparison.sha(tracking_path)},
        'registeredFrames': len(rows), 'inputFrames': len(frames),
        'registrationFraction': len(rows) / len(frames),
        'points': len(result.points), 'preview': preview, 'dense': dense,
        **({'appearance': appearance} if appearance is not None else {}),
        'referenceCamerasUsed': False, 'heldOutReferencesUsedForInference': False,
        'metricVerified': False, 'surveyAccuracyValidated': False, 'physicalRobotValidated': False,
    }
