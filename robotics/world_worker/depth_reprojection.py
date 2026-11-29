"""Compare adjacent optical-axis depth frames using explicit, source-bound camera poses."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import re
import sys

import numpy as np

from .camera_frames import _pose


CAMERA = 'camera-x-right-y-down-z-forward'
MIN_COMPARISONS = 32
MIN_FRACTION = 0.05


def _read(path, limit):
    with path.open('rb') as stream:
        data = stream.read(limit + 1)
    if not 0 < len(data) <= limit:
        raise ValueError(f'{path.name} exceeds its input budget or is empty.')
    return json.loads(data), hashlib.sha256(data).hexdigest()


def _finite(value):
    return type(value) in (int, float) and math.isfinite(value)


def _intrinsics(camera, width, height):
    if not isinstance(camera, dict) or not all(_finite(camera.get(k)) for k in ('fx', 'fy', 'cx', 'cy')):
        raise ValueError('Provide finite pinhole intrinsics on the depth raster.')
    fx, fy, cx, cy = (camera[k] for k in ('fx', 'fy', 'cx', 'cy'))
    if not (.01 <= fx <= 1e6 and .01 <= fy <= 1e6 and abs(cx) <= width*2 and abs(cy) <= height*2):
        raise ValueError('Camera intrinsics are out of range.')
    return fx, fy, cx, cy


def _source_pair(sequence, poses, artifact_sha):
    if not isinstance(sequence, dict) or sequence.get('schema') not in ('brainsnn.depth-sequence.v1', 'brainsnn.rgbd-reference.v1'):
        raise ValueError('A BrainSNN depth sequence or registered RGB-D reference is required.')
    scale = sequence.get('scale')
    if not isinstance(scale, dict) or not isinstance(scale.get('basis'), str) or not scale['basis'].strip():
        raise ValueError('Declare the depth scale basis.')
    if sequence['schema'] == 'brainsnn.rgbd-reference.v1' and scale['basis'] != 'sensor-reported':
        raise ValueError('Sensor references require explicitly sensor-reported depth.')
    if (sequence.get('units'), sequence.get('coordinateFrame'), sequence.get('depthConvention')) != ('m', CAMERA, 'camera-z'):
        raise ValueError('Expected camera-Z metres and OpenCV camera axes.')
    source = sequence.get('source', {})
    if not isinstance(source, dict) or source.get('kind') != 'video' or not re.fullmatch('[a-f0-9]{64}', str(source.get('sha256'))):
        raise ValueError('A source-bound video sequence is required.')
    if not isinstance(poses, dict) or poses.get('schema') != 'brainsnn.depth-poses.v1':
        raise ValueError('An explicitly bound depth-poses sidecar is required.')
    if (poses.get('sourceSha256'), poses.get('depthArtifactSha256')) != (source['sha256'], artifact_sha):
        raise ValueError('Pose sidecar does not match the source and exact depth artifact.')
    if (poses.get('coordinateFrame'), poses.get('poseConvention'), poses.get('translationUnits')) != (CAMERA, 'camera-to-world', 'm'):
        raise ValueError('Provide camera-to-world poses in metres with OpenCV camera axes.')
    if not isinstance(poses.get('poseSource'), str) or not poses['poseSource'].strip():
        raise ValueError('Describe the pose source and calibration.')
    return source


def _frames(sequence, poses):
    frames, track = sequence.get('frames'), poses.get('frames')
    if not isinstance(frames, list) or not 2 <= len(frames) <= 32 or not isinstance(track, list) or len(frames) != len(track):
        raise ValueError('Match 2–32 depth frames to exactly one pose each.')
    calibrated = 'intrinsicsSource' in poses
    if calibrated and (not isinstance(poses['intrinsicsSource'], str) or not poses['intrinsicsSource'].strip()):
        raise ValueError('Name the calibration used for supplied raster intrinsics.')
    result = []
    last_index, last_time = -1, -math.inf
    for f, p in zip(frames, track):
        if not isinstance(f, dict) or not isinstance(p, dict):
            raise ValueError('Invalid frame entry.')
        index, time = f.get('index'), f.get('timeSeconds')
        if type(index) is not int or index <= last_index or type(p.get('index')) is not int or p['index'] != index:
            raise ValueError('Frame indices must match and increase.')
        if (f.get('timestampBasis') not in ('source-pts', 'sensor-time') or not _finite(time) or time <= last_time
                or not _finite(p.get('timeSeconds')) or abs(time - p['timeSeconds']) > 1e-6):
            raise ValueError('Pose timestamps must match the original increasing depth frame times.')
        last_index, last_time = index, time
        matrix = p.get('worldFromCamera')
        if not isinstance(matrix, list) or len(matrix) != 4 or matrix[-1] != [0, 0, 0, 1]:
            raise ValueError('Provide a 4×4 homogeneous worldFromCamera matrix.')
        _pose(matrix[:3])
        w, h = f.get('width'), f.get('height')
        if any(type(n) is not int or not 1 <= n <= 160 for n in (w, h)):
            raise ValueError('Depth raster dimensions must be between 1 and 160.')
        values = f.get('depth')
        if not isinstance(values, list) or len(values) != w*h or any(
                v is not None and (not _finite(v) or not 0 < v <= 1000) for v in values):
            raise ValueError('Use positive bounded camera-Z depths or null for missing pixels.')
        if calibrated != ('rasterCamera' in p):
            raise ValueError('Use one intrinsics basis consistently for the whole sequence.')
        camera = p['rasterCamera'] if calibrated else f.get('camera')
        if calibrated and (not isinstance(camera, dict) or (camera.get('width'), camera.get('height')) != (w, h)):
            raise ValueError('Calibrated rasterCamera dimensions must match the depth grid.')
        result.append((index, np.asarray(values, dtype=float).reshape(h, w), _intrinsics(camera, w, h),
                       np.asarray(matrix, dtype=float)))
    return result


def _direction(a, b, abs_m, rel):
    index, depth, (fx, fy, cx, cy), source_pose = a
    target_index, target, (tx, ty, ox, oy), target_pose = b
    h, w = target.shape
    rows, cols = np.where(np.isfinite(depth))
    z = depth[rows, cols]
    pts = np.vstack(((cols-cx)*z/fx, (rows-cy)*z/fy, z))
    # Rigid camera-to-world -> target camera, respecting optical-axis depth.
    pts = target_pose[:3, :3].T @ (source_pose[:3, :3] @ pts + (source_pose[:3, 3]-target_pose[:3, 3])[:, None])
    x, y, z = pts[:, pts[2] > 1e-8]
    u = tx*x/z + ox
    v = ty*y/z + oy
    inside = (u >= -.5) & (u < w-.5) & (v >= -.5) & (v < h-.5)
    pixels = np.floor(v[inside]+.5).astype(int)*w + np.floor(u[inside]+.5).astype(int)
    raster = np.full(target.size, np.inf)
    np.minimum.at(raster, pixels, z[inside])  # Keep the closest projected source point per target pixel.
    projected = np.isfinite(raster)
    observed = np.isfinite(target.ravel())
    valid = projected & observed
    count = int(np.count_nonzero(valid))
    fraction = count/target.size
    supported = count >= MIN_COMPARISONS and fraction >= MIN_FRACTION
    expected, actual = raster[valid], target.ravel()[valid]
    delta = expected - actual
    tolerance = np.maximum(abs_m, rel*actual)
    target_nearer = int(np.count_nonzero(delta > tolerance))
    source_nearer = int(np.count_nonzero(delta < -tolerance))
    visible_source = int(projected.sum())
    return {
        'from': index, 'to': target_index, 'status': 'supported' if supported else 'insufficient-overlap',
        'sourceValidPixels': len(rows), 'inViewSourcePoints': len(pixels), 'uniqueProjectedPixels': visible_source,
        'sourceZBufferCollisions': len(pixels)-visible_source, 'targetValidPixels': int(observed.sum()),
        'targetPixels': target.size, 'projectedOnMissingTarget': visible_source - count,
        'validTargetWithoutProjection': int(observed.sum()) - count, 'comparedPixels': count,
        'targetAreaFraction': fraction,
        'targetNearerCount': target_nearer, 'sourceNearerCount': source_nearer,
        'agreementCount': count - target_nearer - source_nearer,
        'agreementFraction': float((count - target_nearer - source_nearer)/count) if supported else None,
        'medianSignedResidualM': float(np.median(delta)) if supported else None,
        'medianAbsoluteResidualM': float(np.median(np.abs(delta))) if supported else None,
        'p90AbsoluteResidualM': float(np.percentile(np.abs(delta), 90)) if supported else None,
    }


def evaluate(sequence_path, poses_path, abs_m=.05, rel=.02):
    if not _finite(abs_m) or not 0 < abs_m <= 10 or not _finite(rel) or not 0 <= rel <= 1:
        raise ValueError('Choose a positive absolute tolerance up to 10 m and relative tolerance in [0,1].')
    sequence, artifact_sha = _read(Path(sequence_path), 16*1024**2)
    poses, poses_sha = _read(Path(poses_path), 256*1024)
    source = _source_pair(sequence, poses, artifact_sha)
    frames = _frames(sequence, poses)
    pairs = []
    for i, (a, b) in enumerate(zip(frames, frames[1:])):
        rotation = a[3][:3, :3].T @ b[3][:3, :3]
        pairs.append({'startTimeSeconds': sequence['frames'][i]['timeSeconds'],
                      'endTimeSeconds': sequence['frames'][i + 1]['timeSeconds'],
                      'baselineMetres': float(np.linalg.norm(a[3][:3, 3]-b[3][:3, 3])),
                      'rotationDegrees': float(np.rad2deg(np.arccos(np.clip((rotation.trace()-1)/2, -1, 1)))),
                      'forward': _direction(a, b, abs_m, rel), 'reverse': _direction(b, a, abs_m, rel)})
    supported = sum(row[d]['status'] == 'supported' for row in pairs for d in ('forward', 'reverse'))
    status = 'supported' if supported == 2*len(pairs) else 'partial' if supported else 'insufficient-overlap'
    return {'schema': 'brainsnn.depth-reprojection.v1', 'status': status, 'supportedDirections': supported,
            'sourceSha256': source['sha256'], 'depthArtifactSha256': artifact_sha, 'posesArtifactSha256': poses_sha,
            'poseSource': poses['poseSource'], 'intrinsicsSource': poses.get('intrinsicsSource', 'depth-artifact-pinhole'),
            'depthSchema': sequence['schema'], 'scaleBasis': sequence['scale']['basis'], 'accuracyVerified': False,
            'absoluteToleranceM': abs_m, 'relativeTolerance': rel, 'minComparedPixels': MIN_COMPARISONS,
            'minTargetAreaFraction': MIN_FRACTION, 'pairs': pairs,
            'interpretation': 'Per-direction residuals include all mutually sampled pixels after source z-buffering. '
                'Nearer surfaces can reflect visibility, motion, calibration, pose or depth error. '
                'The two directions share observations. Agreement does not verify physical scale.'}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('sequence', type=Path)
    parser.add_argument('poses', type=Path)
    parser.add_argument('--out', type=Path, help='New JSON file (defaults to standard output)')
    parser.add_argument('--absolute-tolerance-m', type=float, default=.05)
    parser.add_argument('--relative-tolerance', type=float, default=.02)
    args = parser.parse_args(argv)
    try:
        report = evaluate(args.sequence, args.poses, args.absolute_tolerance_m, args.relative_tolerance)
        payload = json.dumps(report, allow_nan=False, indent=2) + '\n'
        if args.out:
            with args.out.open('x', encoding='utf-8') as stream:
                stream.write(payload)
        else:
            sys.stdout.write(payload)
    except (ValueError, OSError) as error:
        parser.exit(2, f'{parser.prog}: {error}\n')
    return 0 if report['status'] == 'supported' else 3


if __name__ == '__main__':
    raise SystemExit(main())
