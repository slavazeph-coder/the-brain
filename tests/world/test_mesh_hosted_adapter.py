"""Hosted adapter admission and publication on a private authored worker fixture."""
import hashlib
import json
from pathlib import Path
import zipfile

import pytest
pytest.importorskip('trimesh')
pytest.importorskip('embreex')
from robotics.world_worker import registered_mesh_job as adapter


def request(tmp_path):
    job=tmp_path/'source-job'
    (job/'output').mkdir(parents=True)
    (job/'output/camera-frames.json').write_text('{}')
    cloud=tmp_path/'cloud.json'
    cloud.write_text('{}')
    out=tmp_path/'output'
    out.mkdir()
    return dict(schema='brainsnn.adapter.v1',inputs=[dict(kind='cloud',path=str(cloud))],
                source=dict(job='a'*32,engine='colmap-sparse',path=str(job)),output_dir=str(out))


@pytest.mark.parametrize('problem',['missing','wrong-engine','wrong-kind','relative-path'])
def test_rejects_invalid_source_before_compute(tmp_path,problem):
    body=request(tmp_path)
    if problem=='missing':
        body['source']['missing']=True
    elif problem=='wrong-engine':
        body['source']['engine']='scene-usd'
    elif problem=='wrong-kind':
        body['inputs'][0]['kind']='video'
    else:
        body['source']['path']='relative'
    with pytest.raises(ValueError):
        adapter.inputs(body)


@pytest.mark.parametrize('depth,defect', [(False,None), (True,None), (True,'bytes'), (True,'ledger'), (True,'symlink')])
def test_publishes_flat_bound_artifacts_without_raw_photos(tmp_path,monkeypatch,depth,defect):
    body=request(tmp_path)
    def build(bundle,**kwargs):
        (bundle/'appearance').mkdir(parents=True)
        (bundle/'portable').mkdir()
        (bundle/'floorplan').mkdir()
        (bundle/'appearance/textured.glb').write_bytes(b'authored mock')
        sha=hashlib.sha256(b'authored mock').hexdigest()
        (bundle/'appearance/appearance.json').write_text('{}')
        (bundle/'appearance/mesh-camera-views.json').write_text('{}')
        (bundle/'mesh-sensors.json').write_text(json.dumps({'source':{'sha256':sha}}))
        (bundle/'quality.json').write_text('{}')
        (bundle/'floorplan/floorplan-preview.png').write_bytes(b'mock')
        (bundle/'floorplan/floorplan-preview.json').write_text(json.dumps({'sourceGlb':{'sha256':sha},'image':{'sha256':hashlib.sha256(b'mock').hexdigest()}}))
        (bundle/'portable/scene.obj').write_text('mock')
        manifest = {'visualGlbSha256':sha}
        assert kwargs['surface_detail'] is depth
        if depth:
            native = bundle/'registered-depth-fusion'
            native.mkdir()
            path = native/'observed-points.ply'
            path.write_bytes(b'authored depth sample')
            frames = ['f-1','f-2']
            original = Path(body['source']['path'])/'output/camera-frames.json'
            original.write_text(json.dumps({'frames':[{'frame_id':name} for name in frames]}))
            (native/'camera-views.json').write_text(json.dumps({'frames':[{'id':name} for name in frames]}))
            cloud = {'file':path.name,'points':2,'bytes':path.stat().st_size,
                     'sha256':hashlib.sha256(path.read_bytes()).hexdigest(),'coordinateFrame':'right-handed-y-up',
                     'units':'m','scaleBasis':'reconstruction-anchored-model-estimated','depthBasis':'model-estimated',
                     'sourceFrameIds':frames}
            (bundle/'quality.json').write_text(json.dumps({'surfaceDetail':{'pointCloud':cloud}}))
            manifest['observedPointCloud'] = path.relative_to(bundle).as_posix()
            if defect=='bytes':
                path.write_bytes(b'changed depth samples')
            if defect=='ledger':
                original.write_text(json.dumps({'frames':[{'frame_id':'other'}]}))
            if defect=='symlink':
                path.rename(native/'redirect')
                path.symlink_to(native/'redirect')
        return manifest
    monkeypatch.setattr(adapter.mesh_pipeline,'build',build)
    if defect:
        with pytest.raises(ValueError, match='point cloud'):
            adapter.run(body,blender='blender',depth_model=Path('native'))
        assert not list(Path(body['output_dir']).iterdir())
        return
    receipt=adapter.run(body,blender='blender',depth_model=Path('native') if depth else None)
    out=Path(body['output_dir'])
    assert receipt['metricVerified'] is False
    assert receipt['collisionValidated'] is False
    entries=json.loads((out/'manifest.json').read_text())['artifacts']
    assert len(entries)==9+int(depth)
    assert receipt['depthInferenceExecuted'] is depth
    if depth:
        cloud = next(a for a in entries if a['name']=='observed-points.ply')
        assert (cloud['representation'],cloud['coordinate_frame'],cloud['units']) == ('point-cloud','right-handed-y-up','m')
        assert receipt['sourceJob']==body['source']['job']
    assert {a['name'] for a in entries}=={p.name for p in out.iterdir() if p.name!='manifest.json'}
    assert all(p.is_file() for p in out.iterdir())
    with zipfile.ZipFile(out/'textured-obj.zip') as archive:
        assert archive.namelist()==['scene.obj']
