"""Run a two-take, calibration-held-out phone experiment through camera, IFC and Nav2 checks."""
import argparse
import hashlib
import math
import re
import subprocess
from pathlib import Path
import tempfile

from . import comparison_measurements as measures
from . import fleet_field_trial as field
from .doorway_duplicates import reject_duplicate_views
from .fleet_nav2 import json_strict, read_bound
from . import reconstruction_comparison as rc
from ..scene_compiler.nav2_export import _publish_directory

TAKES = ('forward', 'reverse')
ARMS = {'control': ('colmap', 'vggt'), 'tagged': ('vggt',)}
MODES = {'camera-bim-route': ARMS, 'camera-only': {'control': ('colmap',)},
         'slamer-bim-route': {'control': ('slamer-v2',)}}
TARGET_METERS = 0.03
ACCEPTANCE_PROTOCOL = 'native-ifc-and-controlled-route-v1'
SPAN_IDS = ('check_1', 'check_2', 'check_3')  # opening width, opening height, approach width
PLAN = 'brainsnn.doorway-trial.v1'
FIELD_RECORD = 'field-record.json'


def _hash(value):
    return hashlib.sha256(rc.canonical(value)).hexdigest()


def _videos(captures):
    hashes = []
    for capture in captures:
        if len(capture['frames']) != 32 or len(capture['sources']) != 1 or capture['sources'][0]['kind'] != 'video':
            raise ValueError('Each direction requires exactly 32 selected frames from a single video.')
        hashes.append(capture['sources'][0]['sha256'])
    if len(set(hashes)) != 2:
        raise ValueError('Provide two distinct original videos of the same opening.')
    reject_duplicate_views(captures)
    return hashes


def read_field_record(path):
    raw = read_bound(Path(path), 32 * 1024)
    record = json_strict(raw)
    measures._exact(record, ('schema', 'takes', 'readings', 'independentTakesDeclared', 'withheldReadingsDeclared'),
                    ('robot',), 'doorway field record')
    if (record['schema'] != 'brainsnn.doorway-field-record.v1' or record['independentTakesDeclared'] is not True
            or record['withheldReadingsDeclared'] is not True):
        raise ValueError('Confirm independent recordings and withheld readings in the field record.')
    measures._exact(record['takes'], TAKES, (), 'field takes')
    for take in TAKES:
        item = record['takes'][take]
        measures._exact(item, ('name', 'bytes', 'sha256'), (), 'field video')
        name = measures._text(item['name'], 255, 'field filename')
        if (Path(name).name != name or '\\' in name or Path(name).suffix.lower() not in ('.mov', '.mp4')
                or type(item['bytes']) is not int or not 1 <= item['bytes'] <= rc.MAX_SOURCE_BYTES
                or not isinstance(item['sha256'], str) or not re.fullmatch(r'[0-9a-f]{64}', item['sha256'])):
            raise ValueError('Invalid field video name, size or SHA-256.')
    if record['takes']['forward']['sha256'] == record['takes']['reverse']['sha256']:
        raise ValueError('Field record requires distinct original video hashes.')
    readings = record['readings']
    if not isinstance(readings, list) or len(readings) != 4:
        raise ValueError('The field record needs one calibration and three withheld readings.')
    for index, (reading, key) in enumerate(zip(readings, ('calibration', *SPAN_IDS))):
        measures._exact(reading, ('id', 'label', 'role', 'method', 'instrument', 'measuredOn',
                                 'distanceMeters', 'uncertaintyMeters'), (), 'field reading')
        if reading['id'] != key or reading['role'] != ('calibration' if index == 0 else 'held-out'):
            raise ValueError('Use the four declared doorway readings in their original order.')
        measures._text(reading['label'], 120, 'endpoint description')
        measures.validate_reading(reading, 'physical-readings')
    if 'robot' in record:
        _profile(record['robot'])
    return record, raw, hashlib.sha256(raw).hexdigest()


def _check_field_sources(record, captures):
    for take, capture in zip(TAKES, captures):
        point = capture['sources'][0]
        if any(record['takes'][take][key] != point[key] for key in ('sha256', 'bytes')):
            raise ValueError(f'{take} video differs from the original file selected in the field.')


def prepare(forward, reverse, out, field_record=None):
    from . import orientation_challenge
    out = Path(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out.parent) as tmp:
        stage = Path(tmp)/'cases'
        record, raw, digest = read_field_record(field_record) if field_record is not None else (None, None, None)
        captures = [rc.prepare(video=src, frames=32, out=stage/take/'original', field_record_sha256=digest)
                    for take, src in zip(TAKES, (forward, reverse))]
        _videos(captures)
        if record is not None:
            _check_field_sources(record, captures)
            (stage / FIELD_RECORD).write_bytes(raw)
        for take in TAKES:
            orientation_challenge.build(stage/take/'original', stage/take/'challenge')
            if raw is not None:
                for folder in ('original', 'challenge/control', 'challenge/tagged'):
                    (stage / take / folder / FIELD_RECORD).write_bytes(raw)
        _publish_directory(stage, out)


def _worksheets(cases, files, arms=ARMS):
    from . import orientation_challenge
    frozen, evidence = {}, {}
    captures = [rc.validate_capture(cases/take/'original') for take in TAKES]
    _videos(captures)
    record = None
    field_file = cases / FIELD_RECORD
    field_hashes = [c['preparation'].get('doorwayFieldRecordSha256') for c in captures]
    if field_file.exists() or any(field_hashes):
        record, _, digest = read_field_record(field_file)
        if field_hashes != [digest, digest]:
            raise ValueError('Prepared captures differ from the original field record.')
        _check_field_sources(record, captures)
    for take, capture, path in zip(TAKES, captures, files):
        root = cases/take
        challenge = orientation_challenge.verify(root/'original', root/'challenge')
        evidence[take] = {'sourceVideoSha256': capture['sources'][0]['sha256'],
                          'parentCaptureSha256': capture['captureSha256'], 'orientationSha256': _hash(challenge)}
        marks = rc.read_json(path)
        if record is not None:
            evidence[take]['fieldRecordSha256'] = digest
        for variant in arms:
            raster = rc.validate_capture(root/'challenge'/variant)
            if variant == 'control' and marks.get('captureSha256') != raster['captureSha256']:
                raise ValueError('Annotate the control frame set for each direction.')
            copied = {**marks, 'captureSha256': raster['captureSha256']}
            measures.validate_annotations(copied, raster)
            if record is not None:
                declared = {r['id']:r for r in record['readings']}
                actual = {s['id']:{k:v for k,v in s.items() if k != 'landmarks'} for s in copied['spans']}
                if actual != declared:
                    raise ValueError('Worksheet readings or endpoint descriptions differ from the field record.')
            if ({s['id'] for s in copied['spans'] if s['role']=='held-out'} != set(SPAN_IDS)
                    or copied['referenceBasis'] != 'physical-readings'):
                raise ValueError('Provide physical calibration and width, height, approach readings as check_1 through check_3.')
            frozen[take, variant] = copied
    # Reading IDs and values are fixed across directions. Pixels and landmark names can differ.
    def readings(take):
        dimensions = frozen[take,'control']['spans']
        return {s['id'] if s['role']=='held-out' else 'calibration': tuple(
                s[key] for key in ('distanceMeters','uncertaintyMeters','method','instrument','measuredOn'))
                for s in dimensions}
    if readings('forward') != readings('reverse'):
        raise ValueError('Use the same calibration and withheld physical readings for both views of the doorway.')
    return frozen, evidence, record


def _profile(robot):
    bounds = {'radiusM': (.01, 2), 'heightM': (.05, 5), 'marginM': (0, 1)}
    if not isinstance(robot, dict) or set(robot) != {'id', *bounds} or not isinstance(robot['id'], str) or not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}',robot['id']):
        raise ValueError('Provide a robot ID and its radiusM, heightM and marginM.')
    for key, (lower, upper) in bounds.items():
        if type(robot[key]) not in (float, int) or not lower <= robot[key] <= upper:
            raise ValueError(f'Invalid {key}.')
    return robot


def run(cases, out, forward_marks, reverse_marks, *, robot=None, opening='entry', approach=.5,
        vggt_source=None, vggt_checkpoint=None, timeout=1800, camera_only=False,
        slamer_v2=False, slamer_intrinsics=None, slamer_estimate_focal=False):
    if (camera_only and slamer_v2 or (slamer_intrinsics is not None or slamer_estimate_focal) and not slamer_v2
            or slamer_intrinsics is not None and slamer_estimate_focal):
        raise ValueError('Use SLAMer intrinsics with the SLAMer BIM/route trial.')
    mode = 'slamer-bim-route' if slamer_v2 else 'camera-only' if camera_only else 'camera-bim-route'
    arms = MODES[mode]
    marks, sources, record = _worksheets(cases, (forward_marks, reverse_marks), arms)
    field_robot = record.get('robot') if record else None
    if field_robot is not None and robot is not None and field_robot != robot:
        raise ValueError('Robot profile differs from the field record.')
    if robot is None:
        robot = field_robot
    if not isinstance(opening, str) or not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}',opening) or not .05 <= approach <= 3:
        raise ValueError('Declare a bounded opening key and a positive approach distance in metres.')
    plan = {'schema': PLAN, 'mode': mode, 'targetMeters': TARGET_METERS,
            'robot': _profile(robot) if robot is not None or not camera_only else None,
            'openingKey': opening, 'approachM': approach,
            'takes': sources, 'worksheetSha256': {f'{t}/{v}': _hash(m) for (t,v),m in marks.items()}}
    if slamer_v2:
        plan['preparedPixelIntrinsics'] = slamer_intrinsics
        plan['estimateFocalFromImages'] = slamer_estimate_focal
    # Publish both original worksheets and all derived bindings before starting any inference.
    field.publish(out, {'plan.json': field.encoded(plan),
                        **{f'{t}-{v}.json': field.encoded(m) for (t,v),m in marks.items()}})
    for take in TAKES:
        for variant, engines in arms.items():
            target = out/take/variant
            try:
                rc.execute(case=cases/take/'challenge'/variant, out=target, engines=engines,
                           annotations=out/f'{take}-{variant}.json', vggt_source=vggt_source,
                           vggt_checkpoint=vggt_checkpoint, timeout=timeout, slamer_intrinsics=slamer_intrinsics,
                           slamer_estimate_focal=slamer_estimate_focal)
            except (OSError, ImportError, RuntimeError, subprocess.SubprocessError) as exc:
                rc.write_json(out/f'{take}-{variant}-failure.json', {'reason':str(exc)[:500]})
                continue
            rc.write_json(target/'trial-arm.json', {'planSha256': rc.sha(out/'plan.json'), 'runSha256': rc.sha(target/'run.json')})


def _overall(statuses):
    if 'failed' in statuses:
        return 'failed'
    return 'passed' if statuses and all(v == 'passed' for v in statuses) else 'inconclusive'


def _check_distinct_geometry(score, scale):
    """Names may differ for the same point. A complete span cannot serve two roles."""
    positions = {p['id']: p['positionReconstructionUnits'] for p in score['landmarks']
                 if p['status'] == 'available'}
    segments = []
    for span in score['spans']:
        first, second = span['landmarks']
        if first not in positions or second not in positions:
            continue
        a, b = positions[first], positions[second]
        for c, d in segments:
            match = min(max(math.dist(a, c), math.dist(b, d)),
                        max(math.dist(a, d), math.dist(b, c)))
            if match * scale < 1e-6:
                raise ValueError('Duplicate triangulated endpoints across doorway spans; choose distinct dimensions.')
        segments.append((a, b))


def camera_check(row, annotations=None):
    if row is None or row['status'] != 'completed':
        check = {'status': 'inconclusive', 'execution': row['status'] if row else 'missing'}
        if annotations is not None:
            check['referenceBasis'] = annotations['referenceBasis']
            check['heldOut'] = [{**span, 'status':'unavailable', 'doorwayStatus':'inconclusive',
                                 'numericalStatus':'inconclusive', 'toleranceMeters':TARGET_METERS,
                                 'triangulatedDistanceMeters':None, 'absoluteErrorMeters':None,
                                 'reason':'The requested reconstruction did not complete.'}
                                for span in annotations['spans'] if span['role'] == 'held-out']
        return check
    cover = row['poseCoverage']
    fold = row.get('captureConsistency') or {}
    score = row['measurementReport']
    refs = [s for s in score['spans'] if s['role'] == 'calibration']
    if len(refs) != 1 or refs[0]['id'] != score['scale']['calibrationSpan']:
        raise ValueError('Exactly one named calibration dimension must set the scale.')
    basis = score['referenceBasis']
    measures.validate_reading(refs[0], basis)
    calibration_uncertainty = refs[0]['uncertaintyMeters']
    scale = score['scale']['metresPerReconstructionUnit']
    if scale is not None:
        measures._number(scale, 1e-9, 1e9, 'Calibrated scale')
        _check_distinct_geometry(score, scale)
    spans = []
    for span in score['spans']:
        if span['role'] != 'held-out':
            continue
        measures.validate_reading(span, basis)
        error = span.get('absoluteErrorMeters')
        error_status = 'inconclusive'
        if span['status'] == 'available':
            estimate = measures._number(span.get('triangulatedDistanceMeters'), 0, math.inf, 'Estimated distance')
            measures._number(error, 0, math.inf, 'Absolute distance error')
            if scale is None or not math.isclose(abs(estimate - span['distanceMeters']), error, abs_tol=1e-12, rel_tol=1e-12):
                raise ValueError('Absolute distance error disagrees with the scaled estimate and held-out reading.')
            error_status = 'passed' if error <= TARGET_METERS + 1e-12 else 'failed'
        elif span['status'] != 'unavailable' or error is not None:
            raise ValueError('Unavailable geometry cannot supply a measured distance error.')
        precision = max(calibration_uncertainty, span['uncertaintyMeters']) <= TARGET_METERS
        status = _overall([error_status, 'passed' if precision else 'inconclusive'])
        spans.append({**span, 'toleranceMeters': TARGET_METERS, 'doorwayStatus': status,
                      'numericalStatus': error_status, 'referencePrecisionWithinTarget': precision})
    if len(spans) != 3 or {s['id'] for s in spans} != set(SPAN_IDS):
        raise ValueError('Camera receipt lost a declared span.')
    coverage = 'passed' if cover['selected'] == 32 and type(cover['withPose']) is int and 30 <= cover['withPose'] <= 32 else 'failed'
    turn = {'consistent':'passed','folded':'failed'}.get(fold.get('status'), 'inconclusive')
    if turn == 'passed' and (type(fold.get('pairsChecked')) is not int or type(fold.get('pairsSkipped')) is not int
                             or fold['pairsChecked'] != cover['withPose'] - 1 or fold['pairsSkipped'] != 0):
        turn = 'inconclusive'
    physical = basis == 'physical-readings' and not row.get('syntheticFixture')
    return {'status': _overall([coverage, turn, 'passed' if physical else 'inconclusive',
                                *(s['doorwayStatus'] for s in spans)]),
            'execution': 'completed', 'coverage': cover,
            'referenceBasis':basis, 'captureConsistency': fold, 'nativeScale': score['nativeScale'],
            'sources':score['sources'], 'landmarks':score['landmarks'], 'triangulation':score['triangulation'],
            'calibration': {**score['scale'], 'uncertaintyMeters':calibration_uncertainty,
                            'method':refs[0]['method'], 'instrument':refs[0]['instrument'], 'measuredOn':refs[0]['measuredOn']},
            'heldOut': spans, 'eligibleForSurveyClaim': False}


def _opening_pair(reports):
    """Compare candidate dimensions without feeding either view into the other fit."""
    result = {'schema': 'brainsnn.doorway-review-pair.v1', 'takes': reports,
              'status': 'insufficient-evidence', 'toleranceMeters': TARGET_METERS,
              'routeApproved': False, 'physicalRobotValidated': False, 'metricVerified': False}
    if any(reports.get(k, {}).get('status') not in ('review-candidate', 'needs-operator-review') for k in TAKES):
        return result
    a, b = (reports[k] for k in TAKES)
    if (not a['sourceVideoSha256'] or not b['sourceVideoSha256']
            or a['sourceVideoSha256'] == b['sourceVideoSha256'] or a['syntheticFixture'] != b['syntheticFixture']):
        return result
    diff = {key: abs(a[key] - b[key]) for key in ('widthMeters', 'heightMeters')}
    result.update(difference=diff, status='needs-operator-review' if max(diff.values()) <= TARGET_METERS + 1e-12
                  else 'inconsistent-dimensions')
    return result


def compile_arms(cases, run_dir, out, reviews=None, floor_support=None):
    from . import camera_scene
    plan_file = run_dir / 'plan.json'
    plan = rc.read_json(plan_file) if plan_file.is_file() else {}
    mode = plan.get('mode', 'camera-bim-route')
    if mode not in MODES or mode == 'camera-only':
        raise ValueError('Compilation requires a camera-bim-route trial with a robot profile.')
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out.parent) as tmp:
        stage = Path(tmp)/'builds'
        stage.mkdir()
        recovery = {}
        for take in TAKES:
            for variant, engines in MODES[mode].items():
                case, run_path = cases/take/'challenge'/variant, run_dir/take/variant
                if not (run_path/'trial-arm.json').is_file():
                    continue
                record = rc.read_json(run_path/'run.json')
                if mode == 'slamer-bim-route' and reviews is None:
                    if (rc.read_json(run_path/'trial-arm.json') != {
                            'planSha256': rc.sha(plan_file), 'runSha256': rc.sha(run_path/'run.json')}
                            or record.get('annotationSha256') != plan['worksheetSha256'][f'{take}/{variant}']):
                        raise ValueError('Doorway arm differs from the predeclared plan.')
                for engine in engines:
                    target = stage/take/variant/engine
                    if not any(r['engine']==engine and r['status']=='completed' for r in record['runs']):
                        continue
                    review = reviews/take/variant/f'{engine}.json' if reviews else None
                    try:
                        target.parent.mkdir(parents=True, exist_ok=True)
                        camera_scene.build(case, run_path, engine, target, review=review if review and review.is_file() else None,
                                           floor_support=floor_support)
                    except (ValueError, RuntimeError, ImportError, OSError, subprocess.SubprocessError) as exc:
                        # Preserve failed calibration or export alongside successful engines.
                        rc.write_json(target.parent/f'{engine}-failure.json', {'reason':str(exc)[:500]})
                        continue
                    if mode == 'slamer-bim-route' and reviews is None:
                        from .doorway_assembly import automatic_review
                        review_result = automatic_review(case, run_path, target, target/'opening-review',
                                                         plan['openingKey'])
                        if ('sourceVideoSha256' in review_result and review_result['sourceVideoSha256']
                                != plan['takes'][take]['sourceVideoSha256']):
                            raise ValueError('Doorway review differs from the predeclared video.')
                        recovery[take] = review_result
        if mode == 'slamer-bim-route' and reviews is None:
            rc.write_json(stage/'opening-review.json', _opening_pair(recovery))
        _publish_directory(stage, out)


def _scene_checks(root, camera, engine, run_path, record, take, plan, marks, *, camera_result=None):
    from . import camera_scene
    from . import doorway_route_controls, room_pilot
    from .measurement_check import points_sha256
    build = rc.read_json(root/'build.json')
    cloud = rc.read_json(root/'arena-cloud.json', 16*1024**2)
    scene, ifc, nav = root/'scene/scene.json', root/'scene/scene.ifc', root/'nav2'
    arm = next(r for r in rc.read_json(run_path/'run.json')['runs'] if r['engine'] == engine)
    engine_dir = run_path/engine
    inference = rc.read_json(engine_dir/'engine-result.json')
    descriptor = camera_scene.point_cloud_descriptor(engine, inference['detail'])
    ply_name = descriptor['name']
    if (rc.sha(engine_dir/'engine-result.json') != arm.get('engineResultSha256')
            or rc.sha(engine_dir/ply_name) != descriptor.get('sha256')):
        raise ValueError('Retained camera point cloud or engine receipt changed.')
    expected = {'engineResultSha256':arm['engineResultSha256'], 'sourcePlySha256':descriptor['sha256'],
                'mapSha256':rc.sha(nav/'nav2-map.json'), 'sourcePlyName':ply_name,
                'annotationSha256':record['annotationSha256'], 'syntheticFixture':False, 'schema':'brainsnn.camera-scene.v1', 'engine':engine, 'runSha256':record['runReceiptSha256'],
                'captureSha256':camera['captureSha256'], 'sourceVideoSha256':camera['sources'][0]['sha256'],
                'sceneSha256':rc.sha(scene), 'ifcSha256':rc.sha(ifc), 'cloudSha256':rc.sha(root/'arena-cloud.json'),
                'pointsSha256':points_sha256(cloud)}
    if any(build.get(k)!=v for k,v in expected.items()):
        raise ValueError('Camera scene differs from the declared arm or on-disk artifacts.')
    lineage = {'captureReceiptSha256':expected['captureSha256'], 'sourceVideoSha256':expected['sourceVideoSha256'],
               'fusionPlySha256':build['sourcePlySha256']}
    k = plan['openingKey']
    approach = None
    if camera_result is not None:
        from .ifc_approach import from_camera
        span = next(s for s in marks['spans'] if s['id'] == 'check_3')
        endpoints = from_camera(camera_result.get('landmarks', []), span, cloud.get('fromSource'))
        approach = {'spanId': span['id'], 'endpoints': endpoints}
    bim = room_pilot.opening_checks(ifc, lineage, expected['pointsSha256'], marks,
                                    {'check_1':{'openingKey':k,'axis':'width'}, 'check_2':{'openingKey':k,'axis':'height'}},
                                    scale_basis='user-measured', absolute_tolerance_m=TARGET_METERS,
                                    approach_section=approach)
    statuses = [{'within-tolerance':'passed','outside-tolerance':'failed'}.get(r['status'],'inconclusive')
                if r.get('reason') != 'No exported opening with this key.' else 'failed' for r in bim['checks']]
    result = {'bim':bim, 'bimStatus':_overall(statuses), 'mapStatus':'inconclusive',
              'sceneBuildSha256':rc.sha(root/'build.json')}
    result['bimApproachStatus'] = {'within-tolerance':'passed', 'outside-tolerance':'failed'}.get(
        (bim.get('approach') or {}).get('status'), 'inconclusive')
    if type(build.get('reviewSupplied')) is not bool:
        raise ValueError('Camera scene lacks the opening review declaration.')
    result['operatorReviewedOpeningSupplied'] = build['reviewSupplied']
    result['unassistedBimStatus'] = 'inconclusive' if build['reviewSupplied'] else result['bimStatus']
    result['bimReferenceIndependenceVerified'] = False
    nav_manifest = rc.read_json(nav/'nav2-map.json')
    result['floorPolicy'] = nav_manifest['policy']
    result['floorSupport'] = nav_manifest.get('floorEvidence', {'mode':'four-quadrants'})
    result['artifactSha256'] = {key:expected[key] for key in (
        'engineResultSha256','sourcePlySha256','pointsSha256','cloudSha256','sceneSha256','ifcSha256','mapSha256')}
    goal = {'id':'cross','openingKey':k,'approachM':plan['approachM'],'direction':1 if take=='forward' else -1}
    route, controls = doorway_route_controls.assess(scene, nav, goal, plan['robot'])
    if (controls['map']['sceneSha256'] != expected['sceneSha256']
            or controls['map']['cloudSha256'] != expected['cloudSha256']
            or controls['map']['revisionSha256'] != expected['mapSha256']):
        raise ValueError('Nav2 sources differ from the camera-derived scene.')
    result.update(route=route, routeControlEvidence=controls, mapStatus=controls['status'])
    return result


def assess(cases, run_dir, *, builds=None):
    plan = rc.read_json(run_dir/'plan.json')
    if plan.get('schema') != PLAN:
        raise ValueError('Unknown experiment plan.')
    mode = plan.get('mode', 'camera-bim-route')
    if mode not in MODES or plan.get('targetMeters', TARGET_METERS) != TARGET_METERS:
        raise ValueError('Unknown doorway trial mode or measurement target.')
    camera_only = mode == 'camera-only'
    if camera_only and builds is not None:
        raise ValueError('A camera-only trial has no bound BIM or map build.')
    arms = MODES[mode]
    frozen, sources, record = _worksheets(cases, [run_dir/f'{t}-control.json' for t in TAKES], arms)
    if record and 'robot' in record and plan.get('robot') != record['robot']:
        raise ValueError('Planned footprint differs from the field record.')
    if plan['takes'] != sources:
        raise ValueError('Sources differ from the declared two-take trial.')
    rows = []
    for (take,variant), marks in frozen.items():
        path, case = run_dir/take/variant, cases/take/'challenge'/variant
        if _hash(marks)!=plan['worksheetSha256'][f'{take}/{variant}']:
            raise ValueError('Declared worksheet changed.')
        comparison = None
        failure = run_dir/f'{take}-{variant}-failure.json'
        if (path/'run.json').is_file() and not failure.is_file():
            if rc.read_json(path/'trial-arm.json') != {'planSha256':rc.sha(run_dir/'plan.json'),
                                                     'runSha256':rc.sha(path/'run.json')}:
                raise ValueError('Arm or predeclared trial settings changed after execution.')
            comparison = rc.score_run(case=case,run=path,annotations=run_dir/f'{take}-{variant}.json',write_outputs=False)
            if (comparison['annotationSha256']!=_hash(marks) or not comparison['annotationsPredeclared']
                    or comparison.get('syntheticFixture') or comparison['referenceBasis']!='physical-readings'):
                raise ValueError('Arm lacks a matching worksheet frozen before inference.')
        for engine in arms[variant]:
            arm = next((r for r in (comparison or {}).get('runs',[]) if r['engine']==engine),None)
            check = camera_check(arm, marks)
            row = {'take':take,'variant':variant,'engine':engine,'camera':check,
                   'bimStatus':'inconclusive','unassistedBimStatus':'inconclusive','bimApproachStatus':'inconclusive',
                   'mapStatus':'inconclusive'}
            if failure.is_file():
                row['executionFailure'] = rc.read_json(failure)
            elif arm and arm['status'] != 'completed':
                raw = next(r for r in rc.read_json(path/'run.json')['runs'] if r['engine'] == engine)
                row['executionFailure'] = {k:raw[k] for k in ('status','error','exitCode','log') if k in raw}
            root = builds/take/variant/engine if builds else None
            if root and (root/'build.json').is_file() and arm and arm['status']=='completed':
                row.update(_scene_checks(root, rc.validate_capture(case),engine,path,comparison,take,plan,marks,
                                         camera_result=check))
            elif root and (root.parent/f'{engine}-failure.json').is_file():
                row['compileFailure'] = rc.read_json(root.parent/f'{engine}-failure.json')
            row['status'] = (check['status'] if camera_only else
                             _overall([check['status'],row['bimStatus'],row['bimApproachStatus'],row['mapStatus']]))
            rows.append(row)
    for take in TAKES:
        vg = [r for r in rows if r['take']==take and r['engine']=='vggt']
        if len(vg)==2 and all('heldOut' in r['camera'] for r in vg):
            one,two = [{s['id']:s.get('triangulatedDistanceMeters') for s in r['camera']['heldOut']} for r in vg]
            vg[1]['differenceFromControlMeters'] = {k:two[k]-one[k] if one[k] is not None and two[k] is not None else None for k in SPAN_IDS}
    control_distances = {r['take']: {s['id']: s.get('triangulatedDistanceMeters')
                                     for s in r['camera'].get('heldOut', [])}
                         for r in rows if r['variant'] == 'control' and r['engine'] == arms['control'][0]}
    differences = {}
    for span_id in SPAN_IDS:
        a, b = (control_distances[take].get(span_id) for take in TAKES)
        differences[span_id] = abs(a - b) if a is not None and b is not None else None
    return {'schema':'brainsnn.doorway-trial-result.v1','status':_overall([r['status'] for r in rows]),
            'mode':mode, 'targetMeters':TARGET_METERS, 'betweenTakes':differences,
            **({} if camera_only else {'acceptanceProtocol':ACCEPTANCE_PROTOCOL}),
            'unassistedStatus':'inconclusive' if camera_only else
                _overall([_overall([r['camera']['status'],r['unassistedBimStatus'],r['bimApproachStatus'],r['mapStatus']]) for r in rows]),
            'runs':rows,'planSha256':rc.sha(run_dir/'plan.json'),'sources':sources,
            'robot':plan['robot'],'openingKey':plan['openingKey'],'approachM':plan['approachM'],
            'physicalReadingsSelfReported':True,'captureDirectionsSelfReported':True,'physicalRobotValidated':False,
            'surveyAccuracyValidated':False,'referenceIndependenceVerified':False,
            'scope': ('Two camera tracks and three held-out distances at one operator-identified doorway.'
                      if camera_only else 'One doorway, two operator-identified directions. Native IFC dimensions and static map controls. Opening authoring may be manual.')}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    subs = parser.add_subparsers(dest='operation',required=True)
    prep = subs.add_parser('prepare')
    for key in ('forward','reverse','out'):
        prep.add_argument('--'+key, required=True, type=Path)
    prep.add_argument('--field-record', type=Path)
    execute = subs.add_parser('run')
    for key in ('cases','out','forward-marks','reverse-marks'):
        execute.add_argument('--'+key, required=True, type=Path)
    mode = execute.add_mutually_exclusive_group()
    mode.add_argument('--camera-only', action='store_true',
                         help='Run CPU COLMAP on both control takes and assess only camera-derived distances.')
    mode.add_argument('--slamer-v2', action='store_true',
                      help='Run the first-party SLAMer on both control takes through IFC and route assessment.')
    focal = execute.add_mutually_exclusive_group()
    focal.add_argument('--slamer-estimate-focal', action='store_true', help='Estimate focal length from each take.')
    focal.add_argument('--slamer-intrinsics', type=float, nargs=4, metavar=('FX', 'FY', 'CX', 'CY'),
                         help='Optional shared intrinsics in prepared JPEG pixel coordinates for both takes.')
    execute.add_argument('--robot', type=Path, help='Full trial robot profile, unless included in the field record.')
    execute.add_argument('--opening', default='entry')
    execute.add_argument('--approach', type=float, default=.5)
    execute.add_argument('--vggt-source', type=Path)
    execute.add_argument('--vggt-checkpoint', type=Path)
    execute.add_argument('--timeout', type=int, default=1800)
    build = subs.add_parser('compile')
    report = subs.add_parser('assess')
    for sub in (build,report):
        for key in ('cases','run-dir','out'):
            sub.add_argument('--'+key, required=True, type=Path)
    build.add_argument('--reviews', type=Path)
    build.add_argument('--floor-support',choices=['sample-neighborhood'], default=None,
                       help='Optional estimated floor support. Default uses the strict map policy.')
    report.add_argument('--builds',type=Path)
    args = vars(parser.parse_args(argv))
    command = args.pop('operation')
    try:
        if command == 'prepare':
            prepare(**args)
        elif command == 'run':
            if args['robot'] is not None:
                args['robot'] = rc.read_json(args['robot'])
            run(**args)
        elif command == 'compile':
            compile_arms(**args)
        else:
            out = args.pop('out')
            result = assess(**args)
            field.publish(out, {'doorway-trial.json':field.encoded(result)})
            print(result['status'], out/'doorway-trial.json')
            return {'passed':0,'failed':2,'inconclusive':3}[result['status']]
        return 0
    except (ValueError, OSError, RuntimeError, KeyError, ImportError, subprocess.SubprocessError) as error:
        parser.exit(1, f'{error}\n')


if __name__ == '__main__':
    raise SystemExit(main())
