"""Authored camera receipts test the path from a PLY through the real IFC exporter."""
import hashlib
from pathlib import Path
import shutil

import numpy as np
import pytest

from robotics.world_worker import camera_scene as layer
from robotics.world_worker.geometry import write_point_cloud

rc = layer.rc


@pytest.fixture()
def arm(tmp_path):
    fixture = tmp_path / 'capture'
    rc.self_test(fixture)
    run = fixture/'run'
    shutil.copyfile(fixture/'annotations.json', run/'annotations.json')
    ply = run/'colmap'/'points.ply'
    points = np.array([[x/10,0.,z/10] for x in range(22) for z in range(27)]
                      + [[0.,y/10,z/10] for y in range(1,20) for z in range(27)]
                      + [[2.1,y/10,z/10] for y in range(1,20) for z in range(27)])
    preview = write_point_cloud(ply, points, np.zeros_like(points), coordinate_frame='colmap')
    preview['sha256'] = rc.sha(ply)
    result = run/'colmap'/'engine-result.json'
    engine = rc.read_json(result)
    engine['detail'] = {'preview':preview}
    rc.write_json(result, engine)
    record = rc.read_json(run/'run.json')
    record['runs'][0]['engineResultSha256'] = rc.sha(result)
    rc.write_json(run/'run.json',record)
    return fixture/'case',run


def test_calibration_uses_only_one_anchor_and_binds_point_file(arm):
    case,run = arm
    cloud,info = layer.calibrated_cloud(case,run,'colmap')
    assert cloud['scale']['metresPerUnit'] == pytest.approx(1)
    assert info['sourceUnits']=='arbitrary' and info['syntheticFixture']
    marks = rc.read_json(run/'annotations.json')
    for span in marks['spans']:
        if span['role']=='held-out':
            span['distanceMeters'] += .5
    rc.write_json(run/'annotations.json',marks)
    with pytest.raises(ValueError,match='annotations have changed'):
        layer.calibrated_cloud(case,run,'colmap')
    record = rc.read_json(run/'run.json')
    record['annotationSha256'] = hashlib.sha256(rc.canonical(marks)).hexdigest()
    rc.write_json(run/'run.json',record)
    assert layer.calibrated_cloud(case,run,'colmap')[0] == cloud
    with (run/'colmap'/'points.ply').open('ab') as stream:
        stream.write(b' ')
    with pytest.raises(ValueError,match='PLY checksum'):
        layer.calibrated_cloud(case,run,'colmap')


@pytest.mark.parametrize('dense', [False, True])
def test_slamer_compiler_uses_the_registered_cloud_and_matching_camera_ledger(arm, dense, tmp_path):
    case, run = arm
    folder = run / 'slamer-v2'
    shutil.copytree(run / 'colmap', folder)
    preview = rc.read_json(folder / 'engine-result.json')['detail']['preview']
    cloud_name = 'dense.ply' if dense else 'points.ply'
    dense_detail = {'status': 'insufficient-stereo-support'}
    if dense:
        shutil.copyfile(folder / 'points.ply', folder / cloud_name)
        dense_detail = {'status': 'available', 'cloud': {**preview, 'name': cloud_name}}
    camera_path, engine_path = folder / 'cameras.json', folder / 'engine-result.json'
    cameras, engine = rc.read_json(camera_path), rc.read_json(engine_path)
    if dense:
        cameras['pointCloudSha256'] = rc.sha(folder / 'points.ply')
    key = 'densePointCloudSha256' if dense else 'pointCloudSha256'
    record = rc.read_json(run / 'run.json')
    record['runs'][0]['engine'] = engine['engine'] = 'slamer-v2'
    engine['detail']['dense'] = dense_detail
    def bind(camera_digest):
        cameras[key] = camera_digest
        rc.write_json(camera_path, cameras)
        engine['cameras']['sha256'] = rc.sha(camera_path)
        rc.write_json(engine_path, engine)
        record['runs'][0]['engineResultSha256'] = rc.sha(engine_path)
        rc.write_json(run / 'run.json', record)
    bind(rc.sha(folder / cloud_name))
    cloud, info = layer.calibrated_cloud(case, run, 'slamer-v2')
    assert info['sourcePlyName'] == cloud_name and info['sourceUnits'] == 'arbitrary'
    assert cloud['scale']['source'] == 'synthetic-fixture' and not info['metricVerified']
    if dense:
        _, sparse = layer.calibrated_cloud(case, run, 'slamer-v2', prefer_sparse=True)
        assert sparse['sourcePlyName'] == 'points.ply'
        with pytest.raises(ValueError, match='checked point cloud'):
            layer.build(case, run, 'slamer-v2', tmp_path / 'wrong',
                        checked_geometry={**sparse, 'pointsSha256': '0' * 64})
        assert not (tmp_path / 'wrong').exists()
    if dense and shutil.which('blender'):
        out = tmp_path / 'slamer-scene'
        compiled = layer.build(case, run, 'slamer-v2', out)
        assert compiled['ifcSha256'] == rc.sha(out / 'scene/scene.ifc')
        assert compiled['mapSha256'] == rc.sha(out / 'nav2/nav2-map.json')
        assert not compiled['physicalRobotValidated']
    bind('0' * 64)
    with pytest.raises(ValueError, match='camera ledger'):
        layer.calibrated_cloud(case, run, 'slamer-v2')


@pytest.mark.skipif(not shutil.which('blender'),reason='headless Blender required')
def test_calibrated_materialized_exports(arm,tmp_path):
    out = tmp_path/'room'
    result = layer.build(*arm,'colmap',out)
    assert result['ifcSha256']==rc.sha(out/'scene/scene.ifc')
    assert result['usdSha256']==rc.sha(out/'scene/scene.usda')
    assert result['glbSha256']==rc.sha(out/'scene/scene.glb')
    assert result['floorSupport']=='four-quadrants'
    assert result['pointsSha256']==rc.read_json(out/'scene/scene.json')['cloudPointsSha256']
    assert result['sceneSha256']==rc.read_json(out/'nav2/nav2-map.json')['source']['sceneSha256']
    assert result['scale']['source']=='synthetic-fixture'
    with pytest.raises(FileExistsError):
        layer.build(*arm,'colmap',out)
