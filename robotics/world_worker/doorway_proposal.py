"""Suggest a BIM passage on one existing wall from identified multi-view camera landmarks.

Run from the repository root, after camera_scene has produced an unreviewed build.

    python -m robotics.world_worker.doorway_proposal propose --case CASE --run RUN --build BUILD --out proposal.json

Only after an operator reviews the images, host and proposed dimensions:

    python -m robotics.world_worker.doorway_proposal confirm --case CASE --run RUN --build BUILD --proposal proposal.json --reviewed --out review.json
    python -m robotics.world_worker.camera_scene --case CASE --run RUN --engine colmap --review review.json --out REVIEWED_BUILD

check_1 identifies the opposing jambs. check_2 identifies the floor and soffit.
Only their pixel observations and the existing one-anchor cloud transform enter
the fit. A suggestion cannot be consumed by the compiler as a reviewed opening.
"""
import argparse
import hashlib
import json
import math
from pathlib import Path
import re

import numpy as np

from . import bim_review, camera_scene, comparison_measurements as meas, reconstruction_comparison as rc

# Tolerances for recognizing approximately coplanar and axis-aligned features
# in an estimated metric cloud. These are decision thresholds, not error bars.
AXIS_TOLERANCE_M = 0.06
WALL_FACE_TOLERANCE_M = 0.04
FLOOR_TOLERANCE_M = 0.06
MAX_SILL_SNAP_M = 0.01
SPANS = ('check_1', 'check_2')


def observed_points(cameras, annotations, capture, cloud):
    marks = meas.validate_annotations(annotations, capture)
    views = meas._cameras(cameras, meas._frames(capture))
    spans = {s['id']: s['landmarks'] for s in marks['spans'] if s['role'] == 'held-out'}
    if not all(key in spans for key in SPANS):
        raise ValueError('Identify the jamb width as check_1 and the clear height as check_2.')
    ids = [landmark for key in SPANS for landmark in spans[key]]
    transform = np.asarray(cloud['fromSource'], dtype=float)
    if transform.shape != (3, 4) or not np.isfinite(transform).all():
        raise ValueError('Invalid source-to-scene transform.')
    positions, diagnostics = {}, {}
    for mark in marks['landmarks']:
        key = mark['id']
        if key not in ids:
            continue
        try:
            point, details = meas._triangulate(mark, views)
            positions[key] = transform @ np.r_[point, 1.]
            diagnostics[key] = details
        except (ValueError, np.linalg.LinAlgError, FloatingPointError) as exc:
            diagnostics[key] = {'unavailable': str(exc)}
    rows = np.asarray([positions[key] for key in ids]) if all(key in positions for key in ids) else None
    return rows, diagnostics


def fit_sill(observed_y, base_y, floor_y):
    """Constrain a below-base endpoint only when it and the wall base agree with the floor."""
    adjustment = max(0.0, base_y - observed_y)
    if adjustment and max(adjustment, abs(observed_y - floor_y), abs(base_y - floor_y)) > MAX_SILL_SNAP_M:
        return None
    return {'observedY': float(observed_y), 'hostBaseY': float(base_y),
            'floorY': float(floor_y), 'fittedY': float(observed_y + adjustment),
            'appliedOffsetMeters': float(adjustment), 'maxSnapMeters': MAX_SILL_SNAP_M}


def match_host(points, walls, floor_y, opening):
    """Project to a host's local axes. A gap between two hosts is not an IFC void on one host."""
    if points is None or points.shape != (4, 3) or not np.isfinite(points).all():
        return {'status': 'insufficient-landmarks'}
    width_points = points[:2]
    bottom, top = sorted(points[2:], key=lambda p: p[1])
    if (np.linalg.norm((top - bottom)[[0, 2]]) > AXIS_TOLERANCE_M
            or abs(width_points[0, 1] - width_points[1, 1]) > AXIS_TOLERANCE_M):
        return {'status': 'landmarks-off-axis'}
    if (abs(bottom[1] - floor_y) > FLOOR_TOLERANCE_M or top[1] - bottom[1] < .05
            or min(width_points[:, 1]) < bottom[1] - AXIS_TOLERANCE_M
            or max(width_points[:, 1]) > top[1] + AXIS_TOLERANCE_M):
        return {'status': 'landmarks-outside-passage-height'}
    candidates = []
    sill_fits = {}
    rejected_sills = []
    flank_names = [set(), set()]
    for wall in walls:
        cx, cy, cz = wall['centre']
        length, height, thickness = wall['size']
        angle = math.radians(wall.get('yaw_degrees', 0))
        c, s = math.cos(angle), math.sin(angle)
        dx, dz = points[:, 0] - cx, points[:, 2] - cz
        along = c * dx + s * dz + length / 2
        normal = -s * dx + c * dz
        if (max(abs(normal)) > thickness / 2 + WALL_FACE_TOLERANCE_M
                or np.ptp(normal) > AXIS_TOLERANCE_M):
            continue
        left, right = sorted(along[:2])
        if (right - left < .05 or min(along[2:]) < left - AXIS_TOLERANCE_M
                or max(along[2:]) > right + AXIS_TOLERANCE_M):
            continue
        wall_base = cy - height / 2
        if top[1] > wall_base + height + 1e-9:
            continue
        fit = fit_sill(bottom[1], wall_base, floor_y)
        if fit is None:
            if any(-WALL_FACE_TOLERANCE_M <= x <= length + WALL_FACE_TOLERANCE_M for x in along[:2]):
                rejected_sills.append({'hostWall': wall['name'], 'observedY': float(bottom[1]),
                                       'hostBaseY': float(wall_base), 'floorY': float(floor_y),
                                       'requiredOffsetMeters': float(wall_base - bottom[1]),
                                       'maxSnapMeters': MAX_SILL_SNAP_M})
            continue
        for index in range(2):
            if -WALL_FACE_TOLERANCE_M <= along[index] <= length + WALL_FACE_TOLERANCE_M:
                flank_names[index].add(wall['name'])
        if left < 0 or right > length:
            continue
        sill_fits[wall['name']] = fit
        candidates.append({'id': opening, 'hostWall': wall['name'], 'kind': 'opening', 'reviewed': False,
                           'offsetMeters': float(left), 'widthMeters': float(right - left),
                           'heightMeters': float(top[1] - fit['fittedY']), 'sillMeters': max(0., fit['fittedY'] - wall_base),
                           'host': {'centre': wall['centre'], 'size': wall['size'],
                                    'yaw_degrees': wall.get('yaw_degrees', 0)}})
    if len(candidates) == 1:
        return {'status': 'needs-operator-review', 'candidate': candidates[0], 'sillFit': sill_fits[candidates[0]['hostWall']]}
    if candidates:
        return {'status': 'ambiguous-host', 'possibleWalls': [c['hostWall'] for c in candidates]}
    if all(flank_names) and flank_names[0].isdisjoint(flank_names[1]):
        return {'status': 'split-host', 'jambHosts': [sorted(names) for names in flank_names]}
    if rejected_sills:
        return {'status': 'unsupported-sill-offset', 'rejectedSills': rejected_sills}
    return {'status': 'no-containing-host'}


def check_interior(match, cloud):
    if match['status'] != 'needs-operator-review':
        return match
    opening = match['candidate']
    host = opening['host']
    length, height, thickness = host['size']
    cx, cy, cz = host['centre']
    points = np.asarray(cloud['points'], dtype=float)
    angle = math.radians(host['yaw_degrees'])
    c, s = math.cos(angle), math.sin(angle)
    dx, dz = points[:, 0] - cx, points[:, 2] - cz
    x = c * dx + s * dz + length / 2 - opening['offsetMeters']
    y = points[:, 1] - (cy - height / 2 + opening['sillMeters'])
    depth = -s * dx + c * dz
    # Exclude a 6 cm border to avoid counting returns on the jamb, soffit or floor.
    # One retained interior return can be an obstacle or an outlier. Both need review.
    margin = AXIS_TOLERANCE_M
    if min(opening['widthMeters'], opening['heightMeters']) <= 2 * margin:
        return {'status': 'insufficient-aperture-interior'}
    hits = int(np.count_nonzero((x > margin) & (x < opening['widthMeters'] - margin)
                                & (y > margin) & (y < opening['heightMeters'] - margin)
                                & (np.abs(depth) <= thickness / 2 + WALL_FACE_TOLERANCE_M)))
    evidence = {'sourcePointsInside': hits, 'interiorBorderMeters': margin,
                'outsideWallFaceToleranceMeters': WALL_FACE_TOLERANCE_M}
    if hits:
        return {'status': 'conflicting-aperture-returns', 'possibleWall': opening['hostWall'],
                'interiorEvidence': evidence}
    return {**match, 'interiorEvidence': evidence}


def propose(case, run, build, opening='entry'):
    if not isinstance(opening, str) or not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}', opening):
        raise ValueError('Supply a bounded opening ID.')
    case, run, build = Path(case), Path(run), Path(build)
    manifest = rc.read_json(build / 'build.json')
    engine = manifest.get('engine')
    if engine not in camera_scene.PLY_FILES or manifest.get('reviewSupplied') is not False:
        raise ValueError('Use an original unreviewed camera-scene build.')
    sparse = engine == 'slamer-v2' and manifest.get('sourcePlyName') == 'points.ply'
    cloud, identity = camera_scene.calibrated_cloud(case, run, engine, prefer_sparse=sparse)
    checks = {**identity, 'runSha256': rc.sha(run / 'run.json'),
              'sceneSha256': rc.sha(build / 'scene/scene.json'), 'cloudSha256': rc.sha(build / 'arena-cloud.json')}
    if any(manifest.get(k) != v for k, v in checks.items()):
        raise ValueError('Build receipt differs from the retained camera run, scene or calibrated cloud.')
    if rc.read_json(build / 'arena-cloud.json', 16 * 1024**2) != cloud:
        raise ValueError('Retained cloud differs from the cloud reconstructed from the camera evidence.')
    scene = rc.read_json(build / 'scene/scene.json')
    if (scene.get('cloudPointsSha256') != identity['pointsSha256'] or scene.get('scale') != cloud['scale']
            or scene.get('units') != 'm' or scene.get('openings')):
        raise ValueError('Compiled scene has different source, scale or pre-existing openings.')
    capture = rc.validate_capture(case)
    record = rc.read_json(run / 'run.json')
    arm = next(r for r in record['runs'] if r['engine'] == engine)
    result, cameras = rc.completed_cameras(run, arm, capture)
    marks = rc.read_json(run / 'annotations.json')
    if (identity['captureSha256'] != capture['captureSha256']
            or identity['engineResultSha256'] != arm['engineResultSha256']
            or identity['annotationSha256'] != hashlib.sha256(rc.canonical(marks)).hexdigest()
            or checks['runSha256'] != rc.sha(run / 'run.json')):
        raise ValueError('Camera trial changed during proposal generation.')
    report = {'schema': 'brainsnn.doorway-proposal.v1', 'openingKey': opening, 'engine': engine,
              'basis': 'operator-identified pixel landmarks triangulated from estimated camera poses',
              'scale': cloud['scale'], 'syntheticFixture': identity['syntheticFixture'],
              'source': {k: v for k, v in checks.items() if k.endswith('Sha256')},
              'physicalRobotValidated': False, 'surveyAccuracyValidated': False,
              'routeApproved': False, 'usesHeldOutReadingsForDimensions': False}
    # A plausible transform in an unrelated or folded reconstruction cannot support authoring.
    if cloud['provenance'].get('floorAligned') is not True:
        return {**report, 'status': 'gravity-alignment-unavailable'}
    consistency = result['detail'].get('captureConsistency', {})
    complete_turns = (consistency.get('status') == 'consistent'
                      and consistency.get('pairsSkipped') == 0
                      and consistency.get('pairsChecked', 0) >= max(1, len(cameras['frames']) - 1))
    if identity['sourceVideoSha256'] and not complete_turns:
        return {**report, 'status': 'camera-turn-check-unavailable-or-failed',
                'captureConsistency': consistency.get('status')}
    points, evidence = observed_points(cameras, marks, capture, cloud)
    match = match_host(points, scene['walls'], scene['floor_y'], opening)
    return {**report, 'landmarkSupport': evidence,
            'observedLandmarksWorldYUp': points.tolist() if points is not None else None,
            **check_interior(match, cloud)}


def confirm(case, run, build, proposal, *, reviewed=False):
    if reviewed is not True:
        raise ValueError('Explicit operator review is required.')
    current = propose(case, run, build, proposal['openingKey'])
    if current != proposal or current['status'] != 'needs-operator-review':
        raise ValueError('The proposal is stale, altered or lacks a unique supporting wall.')
    review = {'schema': bim_review.SCHEMA, 'cloudPointsSha256': current['source']['pointsSha256'],
              'openings': [{**current['candidate'], 'reviewed': True}]}
    cloud = rc.read_json(Path(build) / 'arena-cloud.json', 16 * 1024**2)
    return bim_review.validate_review(review, cloud)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    cmds = parser.add_subparsers(dest='cmd', required=True)
    proposal = cmds.add_parser('propose')
    review = cmds.add_parser('confirm')
    for cmd in (proposal, review):
        for name in ('case', 'run', 'build', 'out'):
            cmd.add_argument('--' + name, required=True, type=Path)
    proposal.add_argument('--opening', default='entry')
    review.add_argument('--proposal', required=True, type=Path)
    review.add_argument('--reviewed', action='store_true', required=True, help='The operator checked the landmarks and host.')
    args = parser.parse_args(argv)
    try:
        value = (propose(args.case, args.run, args.build, args.opening) if args.cmd == 'propose'
                 else confirm(args.case, args.run, args.build, rc.read_json(args.proposal), reviewed=args.reviewed))
        with args.out.open('x', encoding='utf-8') as file:
            file.write(json.dumps(value, indent=2, allow_nan=False) + '\n')
        return 0 if args.cmd == 'confirm' or value['status'] == 'needs-operator-review' else 3
    except (OSError, ValueError, KeyError) as error:
        parser.exit(2, str(error)+'\n')


if __name__ == '__main__':
    raise SystemExit(main())
