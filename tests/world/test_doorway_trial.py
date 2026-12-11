"""Authored inputs exercise experiment plumbing. No field measurements or inference are claimed."""

import numpy as np
import pytest

from robotics.scene_compiler import nav2_export
from robotics.scene_compiler.component_graph import attach_component_ids
from robotics.scene_compiler.ifc_export import write_ifc
from robotics.world_worker import doorway_trial as trial
from tests.scene_compiler.test_nav2_export import bind_floor, wall_scene

rc = trial.rc
ROBOT = {'id':'cart','radiusM':.08,'heightM':1.,'marginM':.02}


def tiny_video(path, reverse=False):
    av = pytest.importorskip('av')
    with av.open(str(path), 'w') as out:
        stream = out.add_stream('mpeg4', rate=10)
        stream.width, stream.height, stream.pix_fmt = 320, 256, 'yuv420p'
        for i in range(32):
            raster = np.zeros((256, 320, 3), dtype=np.uint8)
            raster[:,(31-i if reverse else i):80,1] = 240
            frame = av.VideoFrame.from_ndarray(raster, format='rgb24')
            for packet in stream.encode(frame):
                out.mux(packet)
        for packet in stream.encode():
            out.mux(packet)


def worksheet(capture):
    # Values exist solely to exercise the operator form; this fixture never emits a successful physical result.
    return {'schema':trial.measures.ANNOTATION_SCHEMA,'captureSha256':capture['captureSha256'],
            'referenceBasis':'physical-readings',
            'landmarks':[{'id':f'p{i}','observations':[{'image':v['image'],'xy':[45+i,44]} for v in capture['frames'][:2]]}
                         for i in range(8)],
            'spans':[{'id':name,'role':'held-out' if i else 'calibration','label':name,'instrument':'unit test input',
                      'landmarks':[f'p{2*i}',f'p{2*i+1}'],'measuredOn':'2026-11-27','method':'tape',
                      'distanceMeters':length,'uncertaintyMeters':.001}
                     for i,(name,length) in enumerate(zip(('scale',*trial.SPAN_IDS),(.6,1.,2.1,1.3)))]}


def test_prepare_freeze_blocked_score_and_predeclaration_tampering(tmp_path, monkeypatch):
    forward, reverse = tmp_path/'forward.mp4', tmp_path/'reverse.mp4'
    tiny_video(forward)
    tiny_video(reverse, True)
    cases, runs = tmp_path/'cases', tmp_path/'runs'
    trial.prepare(forward, reverse, cases)
    sheets = []
    for take in trial.TAKES:
        capture = rc.validate_capture(cases/take/'challenge/control')
        doc = tmp_path/f'{take}.json'
        rc.write_json(doc, worksheet(capture))
        sheets.append(doc)
    # Exercise the actual comparison runner, only replace the unavailable engine subprocess.
    monkeypatch.setattr(rc, 'bounded_process', lambda *a, **kw:
                        {'status':'failed-to-start','coldWallSeconds':0.,'exitCode':None,'error':'fixture unavailable'})
    trial.run(cases,runs,*sheets,robot=ROBOT)
    builds = tmp_path/'builds'
    trial.compile_arms(cases,runs,builds)
    report = trial.assess(cases,runs,builds=builds)
    assert report['status'] == 'inconclusive' and len(report['runs']) == 6
    assert {r['camera']['execution'] for r in report['runs']} == {'failed-to-start'}
    assert not report['physicalRobotValidated'] and not report['surveyAccuracyValidated']
    assert report['sources']['forward']['sourceVideoSha256'] == rc.sha(forward)
    plan_path = runs/'plan.json'
    plan = rc.read_json(plan_path)
    plan['robot']['radiusM'] += .01
    rc.write_json(plan_path, plan)
    with pytest.raises(ValueError, match='settings changed'):
        trial.assess(cases, runs)
    same = rc.validate_capture(cases/'forward/original')
    with pytest.raises(ValueError, match='distinct'):
        trial._videos([same,same])


def test_real_triangulation_and_camera_gate(tmp_path):
    # Exercise actual DLT camera scoring using uniformly selected, authored 32-frame poses.
    movie = tmp_path/'fixture.mp4'
    tiny_video(movie)
    capture = rc.prepare(video=movie, frames=32, out=tmp_path/'case')
    doc = worksheet(capture)
    points = [(x,y,5.) for x,y in [(-.6,-.5),(.0,-.5),(-.6,0),(.4,0),(0,-1),(0,1.1),(-.7,.3),(.6,.3)]]
    cameras = []
    for i,frame in enumerate(capture['frames']):
        x = (i/31-.5)
        cameras.append({'image':frame['image'],'width':320,'height':256,
                        'camera':{'model':'PINHOLE','params':[100.,100.,80.,64.],'pixelConvention':'integer-centres'},
                        'cam_from_world':[[1,0,0,-x],[0,1,0,0],[0,0,1,0]]})
        if i in (0,15,31):
            for mark,(px,py,pz) in zip(doc['landmarks'], points):
                if i == 0:
                    mark['observations'] = []
                mark['observations'].append({'image':frame['image'],'xy':[100*(px-x)/pz+80,100*py/pz+64]})
    model = {'schema':rc.CAMERA_SCHEMA,'coordinateFrame':'unit-test','metricVerified':False,'frames':cameras}
    measured = trial.measures.score(model, doc, capture)
    row = dict(status='completed',poseCoverage=rc.pose_coverage(capture,model),measurementReport=measured,
               captureConsistency={'status':'consistent','pairsChecked':31,'pairsSkipped':0})
    observed = trial.camera_check(row)
    assert observed['status']=='passed' and observed['nativeScale']['basis']=='arbitrary-units'
    assert observed['heldOut'][0]['triangulatedDistanceReconstructionUnits'] == pytest.approx(1.)
    assert observed['heldOut'][0]['triangulatedDistanceMeters'] == pytest.approx(1.)
    assert all(s['toleranceMeters'] == .03 for s in observed['heldOut'])
    span = measured['spans'][1]
    original = dict(span)
    span['absoluteErrorMeters'] = .03
    span['triangulatedDistanceMeters'] = span['distanceMeters'] + .03
    assert trial.camera_check(row)['status'] == 'passed'
    span['absoluteErrorMeters'] = .03001
    span['triangulatedDistanceMeters'] = span['distanceMeters'] + .03001
    assert trial.camera_check(row)['status'] == 'failed'
    # The larger generic comparison tolerance must not leak into doorway scoring.
    assert measured['spans'][1]['toleranceMeters'] == .05
    with pytest.raises(ValueError, match='disagrees'):
        span['absoluteErrorMeters'] = .0
        trial.camera_check(row)
    span.update(original)
    span['uncertaintyMeters'] = .05
    limited = trial.camera_check(row)
    assert limited['status'] == 'inconclusive'
    assert limited['heldOut'][0]['numericalStatus'] == 'passed'
    assert not limited['heldOut'][0]['referencePrecisionWithinTarget']
    span.update(original)
    assert trial.camera_check({**row, 'syntheticFixture':True})['status'] == 'inconclusive'
    for change,expected in [({'status':'consistent','pairsChecked':1,'pairsSkipped':30},'inconclusive'),
                            ({'status':'unconfirmed','pairsChecked':31,'pairsSkipped':0},'inconclusive'),
                            ({'status':'folded','pairsChecked':31,'pairsSkipped':0},'failed')]:
        assert trial.camera_check({**row,'captureConsistency':change})['status']==expected
    assert trial.camera_check({**row,'poseCoverage':{'selected':32,'withPose':29}})['status']=='failed'
    span.update(status='unavailable', absoluteErrorMeters=None, triangulatedDistanceMeters=None)
    assert trial.camera_check(row)['status']=='inconclusive'
    span.update(status='available', absoluteErrorMeters=.07, triangulatedDistanceMeters=span['distanceMeters']+.07)
    assert trial.camera_check(row)['status']=='failed'
    span.update(original)
    # Renaming and reversing the calibration endpoints must not manufacture a held-out distance.
    points_by_id = {landmark['id']:landmark for landmark in measured['landmarks']}
    for target, source in zip(span['landmarks'], reversed(measured['spans'][0]['landmarks'])):
        points_by_id[target]['positionReconstructionUnits'] = points_by_id[source]['positionReconstructionUnits']
    with pytest.raises(ValueError, match='Duplicate triangulated endpoints'):
        trial.camera_check(row)


def test_cpu_only_two_walks_do_not_require_gpu_bim_or_robot(tmp_path, monkeypatch):
    movies = [tmp_path / f'{take}.mp4' for take in trial.TAKES]
    tiny_video(movies[0])
    tiny_video(movies[1], reverse=True)
    cases, runs = tmp_path / 'cases', tmp_path / 'runs'
    trial.prepare(*movies, cases)
    sheets = []
    for take in trial.TAKES:
        document = tmp_path / f'{take}.json'
        rc.write_json(document, worksheet(rc.validate_capture(cases / take / 'challenge/control')))
        sheets.append(document)
    requested = []
    def offline_engine(command, *args, **kwargs):
        requested.append(command[command.index('--engine') + 1])
        return {'status':'failed-to-start', 'coldWallSeconds':0., 'exitCode':None, 'error':'test unavailable'}
    monkeypatch.setattr(rc, 'bounded_process', offline_engine)
    trial.run(cases, runs, *sheets, camera_only=True)
    report = trial.assess(cases, runs)
    assert requested == ['colmap', 'colmap']
    assert report['mode'] == 'camera-only' and report['targetMeters'] == .03
    assert report['status'] == 'inconclusive' and report['robot'] is None
    assert set(report['betweenTakes'].values()) == {None}
    assert [(r['take'],r['engine']) for r in report['runs']] == [(t,'colmap') for t in trial.TAKES]
    assert all(r['camera']['execution'] == 'failed-to-start' for r in report['runs'])
    with pytest.raises(ValueError, match='camera-only trial'):
        trial.assess(cases, runs, builds=tmp_path / 'unbound')
    plan = rc.read_json(runs / 'plan.json')
    plan['targetMeters'] = .05
    rc.write_json(runs / 'plan.json', plan)
    with pytest.raises(ValueError, match='measurement target'):
        trial.assess(cases, runs)


def test_first_party_trial_freezes_two_control_arms_and_keeps_refusals(tmp_path, monkeypatch):
    sources = [tmp_path / f'{take}.mp4' for take in trial.TAKES]
    for take, path in zip(trial.TAKES, sources):
        tiny_video(path, reverse=take == 'reverse')
    cases, runs, builds = (tmp_path / name for name in ('cases', 'runs', 'builds'))
    trial.prepare(*sources, cases)
    marks = [tmp_path / f'{take}.json' for take in trial.TAKES]
    for take, path in zip(trial.TAKES, marks):
        rc.write_json(path, worksheet(rc.validate_capture(cases / take / 'challenge/control')))
    commands = []
    def failed_engine(command, *args, **kwargs):
        commands.append(command)
        return {'status': 'failed', 'coldWallSeconds': .1, 'exitCode': 1}
    monkeypatch.setattr(rc, 'bounded_process', failed_engine)
    trial.run(cases, runs, *marks, robot=ROBOT, slamer_v2=True, slamer_intrinsics=[300.,300.,159.5,127.5])
    trial.compile_arms(cases, runs, builds)
    result = trial.assess(cases, runs, builds=builds)
    assert result['mode'] == 'slamer-bim-route' and result['status'] == 'inconclusive'
    assert len(commands) == 2
    assert all(c[c.index('--engine') + 1] == 'slamer-v2' and '--slamer-intrinsics' in c for c in commands)
    assert [r['engine'] for r in result['runs']] == ['slamer-v2'] * 2
    assert all(r['camera']['execution'] == 'failed' for r in result['runs'])
    assert not result['physicalRobotValidated']


def test_native_solids_exact_map_crossing_and_lineage(tmp_path):
    from robotics.world_worker import camera_scene
    engine = 'colmap'
    scene = wall_scene(kind='opening', yaw=30)
    scene['scale'] = {'source':'user-measured','selfReported':True,'metresPerUnit':1.,'verified':False}
    cloud = bind_floor(scene)
    output = tmp_path/'build'
    scene_dir = output/'scene'
    scene_dir.mkdir(parents=True)
    run = tmp_path/'run'
    (run/engine).mkdir(parents=True)
    ply_name = camera_scene.PLY_FILES[engine]
    ply = run/engine/ply_name
    ply.write_bytes(b'fixture camera points already processed by separately tested compiler')
    preview = dict(name=ply_name,sha256=rc.sha(ply),units='arbitrary',coordinate_frame='colmap')
    engine_file = run/engine/'engine-result.json'
    rc.write_json(engine_file, {'detail':{'preview':preview}})
    rc.write_json(run/'run.json',{'runs':[{'engine':engine,'engineResultSha256':rc.sha(engine_file)}]})
    camera = {'captureSha256':'a'*64,'sources':[{'sha256':'b'*64}],'frames':[{'image':'image1'},{'image':'image2'}]}
    marks = worksheet(camera)
    record = {'runReceiptSha256':rc.sha(run/'run.json'),'annotationSha256':trial._hash(marks)}
    evidence = dict(captureReceiptSha256='a'*64,sourceVideoSha256='b'*64,fusionPlySha256=rc.sha(ply))
    cloud['provenance'] = {'comparisonEvidence':evidence}
    scene['comparisonEvidence'] = evidence
    scene = attach_component_ids(scene, scene['cloudPointsSha256'])
    scene_path = scene_dir/'scene.json'
    rc.write_json(scene_path,scene)
    cloud_path = output/'arena-cloud.json'
    rc.write_json(cloud_path,cloud)
    write_ifc(scene_dir/'scene.ifc',scene)
    nav2_export.export(scene,output/'nav2',cloud=cloud,resolution=.25,
                       scene_bytes=scene_path.read_bytes(), cloud_bytes=cloud_path.read_bytes())
    manifest = {'schema':'brainsnn.camera-scene.v1','engine':engine,'runSha256':record['runReceiptSha256'],
                'sourceVideoSha256':'b'*64,'captureSha256':'a'*64,'syntheticFixture':False,
                'engineResultSha256':rc.sha(engine_file),'sourcePlyName':ply_name,'sourcePlySha256':rc.sha(ply),
                'mapSha256':rc.sha(output/'nav2/nav2-map.json'),'annotationSha256':record['annotationSha256'],
                'sceneSha256':rc.sha(scene_path),'ifcSha256':rc.sha(scene_dir/'scene.ifc'),'cloudSha256':rc.sha(cloud_path),
                'pointsSha256':scene['cloudPointsSha256'],'reviewSupplied':True}
    rc.write_json(output/'build.json',manifest)
    plan = {'openingKey':'entry','robot':ROBOT,'approachM':.35}
    def check(take='forward'):
        return trial._scene_checks(output,camera,engine,run,record,take,plan,marks)
    for take in trial.TAKES:
        result = check(take)
        assert result['bimStatus'] == result['mapStatus'] == 'passed'
        assert [r['exportedMeters'] for r in result['bim']['checks']] == pytest.approx([1.,2.1])
        assert result['bim']['unmappedHeldOutSpanIds']==['check_3']
        assert result['route']['plan']['status']=='planned'
        assert result['floorSupport']['mode'] == 'four-quadrants'
        assert result['unassistedBimStatus'] == 'inconclusive'
    plan['openingKey'] = 'missing'
    assert check()['bimStatus'] == check()['mapStatus'] == 'failed'
    for key in ('engineResultSha256','sourcePlySha256','mapSha256'):
        rc.write_json(output/'build.json',{**manifest,key:'0'*64})
        with pytest.raises(ValueError,match='differs'):
            check()
    rc.write_json(output/'build.json',manifest)
    ply.write_bytes(b'altered')
    with pytest.raises(ValueError,match='cloud or engine'):
        check()


def test_one_failed_native_export_preserves_other_arms(tmp_path, monkeypatch):
    from robotics.world_worker import camera_scene
    runs = tmp_path/'runs'
    for take in trial.TAKES:
        for variant, engines in trial.ARMS.items():
            folder = runs/take/variant
            folder.mkdir(parents=True)
            rc.write_json(folder/'trial-arm.json', {})
            rc.write_json(folder/'run.json', {'runs':[{'engine':e,'status':'completed'} for e in engines]})
    def compile_stub(case, run, engine, target, *, review, floor_support):
        if 'forward' in run.parts and engine=='colmap':
            raise FileNotFoundError('Blender unavailable')
        target.mkdir()
        rc.write_json(target/'build.json', {'engine':engine,'support':floor_support})
    monkeypatch.setattr(camera_scene,'build',compile_stub)
    out = tmp_path/'builds'
    trial.compile_arms(tmp_path/'cases',runs,out,floor_support='sample-neighborhood')
    assert len(list(out.rglob('build.json'))) == 5
    assert rc.read_json(out/'forward/control/colmap-failure.json')['reason']=='Blender unavailable'
    assert rc.read_json(out/'reverse/control/vggt/build.json')['support']=='sample-neighborhood'
