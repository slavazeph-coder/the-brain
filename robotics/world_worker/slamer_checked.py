"""Run SLAMer locally with three reserved views, a bounded retry and optional simulation exports."""
import argparse
import hashlib
from pathlib import Path
import subprocess

from . import reconstruction_comparison as rc
from . import slamer_support

ENGINE = 'slamer-v2'
SCHEMA = 'brainsnn.slamer-checked.v1'


def _camera_holds(selected, audit, consistency):
    reasons = []
    if selected['mappingFramesRegistered'] < .9 * selected['mappingFrames']:
        reasons.append('Under 90% of mapping frames registered. Capture a slower walk with more overlap.')
    if selected['temporalStatus'] != 'consistent':
        reasons.append('Too few reliable tracks or conflicting camera motion. Check the marked frame pairs.')
    if consistency.get('status') == 'folded':
        reasons.append('The two-view rotation check detected a possible fold in the walk.')
    if selected['scoredViews'] != 3:
        reasons.append('All three reserved views need disjoint localization and scoring observations.')
    if selected['worstP90Px'] is None or selected['worstP90Px'] > 10.:
        reasons.append('The worst reserved-view p90 is missing or exceeds 10 prepared pixels.')
    if any(view['score'] and view['score']['invalidOrBehind'] for view in audit['heldoutViews']):
        reasons.append('Some scored landmarks project behind the camera or outside finite coordinates.')
    return reasons


def _bound_json(path, expected):
    value = rc.read_json(path)
    if rc.sha(path) != expected:
        raise ValueError(f'Changed evidence in {path.name}.')
    return value


def _compile(case, out, report, robot, opening, direction, review):
    from . import camera_scene, doorway_route_controls
    build = out / 'build'
    checks = report['checks']
    geometry = {'sourcePlyName': checks['sourcePlyName'], 'sourcePlySha256': checks['sourcePlySha256'],
                'pointsSha256': checks['support']['pointsSha256']}
    identity = camera_scene.build(case, out / 'run', ENGINE, build, review=review, checked_geometry=geometry)
    report['bundle'] = identity
    if robot is None:
        return
    goal = {'id': 'cross', 'openingKey': opening, 'direction': direction, 'approachM': .5}
    route, proof = doorway_route_controls.assess(build / 'scene/scene.json', build / 'nav2', goal, robot)
    report['routeControls'] = proof
    if proof['status'] == 'passed':
        rc.write_json(out / 'simulated-route.json', {'robot': robot, 'goal': goal, 'route': route, 'controls': proof})
        report['route'] = {'status': 'static-replay', 'sha256': rc.sha(out / 'simulated-route.json')}
    else:
        reason = proof['cases'][0]['reason'] or 'A clear crossing and both negative controls are required.'
        report['route'] = {'status': 'held', 'reason': reason}
        if review is None and reason == 'missing-reviewed-opening':
            from . import doorway_assembly
            report['doorwayReview'] = doorway_assembly.automatic_review(
                case, out / 'run', build, out / 'doorway-review', opening)


def _finish(case, out, capture, run, *, base=None, compile_scene=False, robot=None,
            opening='entry', direction=1, review=None):
    arm = out / 'run' / ENGINE
    row = run['runs'][0]
    if row['status'] != 'completed':
        # Only a deliberate no-map result counts as a normal refusal. Never
        # interpret a partial report left behind by a crash as a usable map.
        if row['status'] != 'failed' or not (arm / 'attempts.json').is_file():
            raise RuntimeError(f"Mapping {row['status']}. Inspect the SLAMer engine log.")
        program = rc.read_json(arm / 'attempts.json')
        if program['selected'] is not None:
            raise RuntimeError('Mapping was interrupted during export. Inspect the SLAMer engine log.')
    else:
        result, cameras = rc.completed_cameras(out / 'run', row, capture)
        program = _bound_json(arm / 'attempts.json', result['detail']['attemptsSha256'])
    if program['captureSha256'] != capture['captureSha256']:
        raise ValueError('Mapping program belongs to a different capture.')
    reasons = []
    report = {**program, 'schema': SCHEMA, 'status': 'held', 'reasons': reasons,
              'runSha256': rc.sha(out / 'run/run.json'), 'checks': None, 'bundle': None,
              'route': {'status': 'held' if robot is not None else 'not-requested'},
              'modelWeightsUsed': False, 'metricVerified': False, 'physicalRobotValidated': False,
              'surveyAccuracyValidated': False, 'policyExecuted': False}
    if program['selected'] is None:
        reasons.append('No attempt produced a connected map. Film textured surfaces from more positions.')
        return report
    selected = next(a for a in program['attempts'] if a['id'] == program['selected'])
    audit = _bound_json(arm / (selected['id'] + '-audit.json'), selected['auditSha256'])
    if (audit['captureSha256'] != capture['captureSha256']
            or set(program['reservedImages']) & {f['image'] for f in cameras['frames']}):
        raise ValueError('The reserved split does not match the published cameras.')
    report['heldoutViews'] = audit['heldoutViews']
    report['camerasSha256'] = result['cameras']['sha256']
    report['captureConsistency'] = result['detail']['captureConsistency']
    reasons.extend(_camera_holds(selected, audit, report['captureConsistency']))
    if base is not None and (not isinstance(base, dict) or base.get('captureSha256') != capture['captureSha256']
                             or base.get('camerasSha256') != report['camerasSha256'] or not base.get('base')):
        raise ValueError('Simulation base must name this capture and selected camera ledger.')
    marks = None
    if run['annotationsPredeclared']:
        marks = rc.read_json(out / 'run/annotations.json')
        if hashlib.sha256(rc.canonical(marks)).hexdigest() != run['annotationSha256']:
            raise ValueError('Predeclared measurement sheet changed.')
    checks = slamer_support.assess(capture, cameras, arm, marks, base=base['base'] if base else None,
                                   out=None if reasons else out)
    report['checks'] = checks
    reasons.extend(checks['reasons'])
    if not reasons and checks['passed']:
        report['status'] = 'review'
        if compile_scene:
            try:
                _compile(case, out, report, robot, opening, direction, review)
            except (ValueError, RuntimeError, OSError, ImportError, subprocess.SubprocessError) as exc:
                report['exportError'] = str(exc)[:1000]
    return report


def run_checked(case, out, *, holdout=None, intrinsics=None, annotations=None, base=None,
                compile_scene=False, robot=None, opening='entry', direction=1, review=None):
    case, out = Path(case), Path(out)
    capture = rc.validate_capture(case)
    frames = capture['frames']
    if len(frames) < 6:
        raise ValueError('Use at least six frames to keep three views out of mapping.')
    if holdout is None:
        holdout = [frames[len(frames) * q // 4]['image'] for q in (1, 2, 3)]
    if (robot is not None or review is not None) and not compile_scene:
        raise ValueError('A robot profile or reviewed openings require --compile.')
    if robot is not None:
        from . import route_memory
        route_memory._robot(robot)
        route_memory._id(opening)
        if direction not in (-1, 1):
            raise ValueError('Choose direction 1 or -1.')
    out.mkdir(parents=True, exist_ok=False)
    run = rc.execute(case=case, out=out / 'run', engines=[ENGINE], slamer_intrinsics=intrinsics,
                     checked_views=holdout, annotations=annotations)
    report = _finish(case, out, capture, run, base=base, compile_scene=compile_scene,
                     robot=robot, opening=opening, direction=direction, review=review)
    if rc.validate_capture(case)['captureSha256'] != capture['captureSha256']:
        raise ValueError('Prepared capture changed during review.')
    rc.write_json(out / 'checked.json', report)
    return report


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--case', required=True, type=Path, help='Frozen reconstruction_comparison prepare folder.')
    parser.add_argument('--out', required=True, type=Path, help='Fresh destination.')
    parser.add_argument('--holdout', action='append', help='Repeat three times. Defaults to the quarter points.')
    parser.add_argument('--intrinsics', type=float, nargs=4, metavar=('FX', 'FY', 'CX', 'CY'))
    parser.add_argument('--annotations', type=Path, help='Predeclared comparison worksheet.')
    parser.add_argument('--base', type=Path, help='Simulation origin and axes bound to the selected cameras.')
    parser.add_argument('--compile', action='store_true', help='On passing review checks, build IFC, USD and Nav2.')
    parser.add_argument('--robot', type=Path, help='Local robot footprint JSON for static doorway controls.')
    parser.add_argument('--review', type=Path, help='Operator-reviewed BIM openings bound to this exact cloud.')
    parser.add_argument('--opening', default='entry')
    parser.add_argument('--direction', type=int, choices=(-1, 1), default=1)
    args = parser.parse_args(argv)
    try:
        base = rc.read_json(args.base, 16384) if args.base else None
        robot = rc.read_json(args.robot, 16384) if args.robot else None
        if (args.base and not isinstance(base, dict)) or (args.robot and not isinstance(robot, dict)):
            raise ValueError('The simulation base and robot profile must be JSON objects.')
        report = run_checked(args.case, args.out, holdout=args.holdout, intrinsics=args.intrinsics,
                             annotations=args.annotations, compile_scene=args.compile,
                             base=base, robot=robot, review=args.review,
                             opening=args.opening, direction=args.direction)
    except (ValueError, OSError, RuntimeError, TypeError, KeyError, ImportError) as exc:
        parser.exit(2, f'{exc}\n')
    print(report['status'], args.out / 'checked.json')
    for reason in report['reasons']:
        print(reason)
    if report['route'].get('reason'):
        print('Route held.', report['route']['reason'])
    if 'exportError' in report:
        parser.exit(2, report['exportError'] + '\n')
    return int(report['status'] != 'review' or report['route']['status'] == 'held')


if __name__ == '__main__':
    raise SystemExit(main())
