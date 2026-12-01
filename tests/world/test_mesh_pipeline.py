"""Orchestration and non-inflated coverage gate for the visual capture pipeline."""
import json

import pytest

pytest.importorskip('trimesh')
pytest.importorskip('embreex')
from robotics.world_worker import mesh_pipeline as pipeline


def test_coverage_target_is_not_room_or_metric_qualification():
    report = pipeline.quality_report({'surfaceAreaCoverage':.81},.8)
    assert report['status'] == 'target-met'
    assert not report['roomCompletenessVerified']
    assert not report['metricAccuracyVerified']
    assert not report['physicalRobotValidated']
    assert pipeline.quality_report({'surfaceAreaCoverage':.03},.8)['status'] == 'review-and-rescan'
    with pytest.raises(ValueError):
        pipeline.quality_report({'surfaceAreaCoverage':1.1},.8)


def test_pipeline_rejects_partial_or_mixed_source_inputs(tmp_path):
    for kwargs in ({'job':'a'}, {'job':'a','handoff':'b','depth':'c','poses':'d'}, {}):
        with pytest.raises(ValueError,match='Supply either'):
            pipeline.build(tmp_path/'result',**kwargs)
    assert not (tmp_path/'result').exists()


def test_pipeline_hash_binding_and_atomic_publication(tmp_path,monkeypatch):
    # Stub only the heavy operators; exercise real orchestration, hashing and publication.
    import hashlib
    def fake_script(script,*args,**kw):
        target = args[args.index('--out')+1]
        if 'fuse_rgbd' in script:
            target.mkdir()
            (target/'fused.glb').write_bytes(b'mesh')
            (target/'camera-views.json').write_text('{}')
            (target/'fusion.json').write_text(json.dumps({'sampledFrames':2}))
        else:
            mesh = args[args.index('--mesh')+1]
            target.write_text(json.dumps({'source':{'sha256':hashlib.sha256(mesh.read_bytes()).hexdigest()}}))
    def fake_bake(mesh,views,out,edge):
        out.mkdir()
        visual = out/'textured.glb'
        visual.write_bytes(b'visual')
        (out/'mesh-camera-views.json').write_text('{}')
        return {'texturedGlbSha256':hashlib.sha256(visual.read_bytes()).hexdigest(),'surfaceAreaCoverage':.6}
    monkeypatch.setattr(pipeline,'run_script',fake_script)
    monkeypatch.setattr(pipeline.mesh_appearance,'write_bundle',fake_bake)
    out = tmp_path/'bundle'
    manifest = pipeline.build(out,depth='a',poses='b',formats=[])
    assert manifest['visualGlbSha256'] == hashlib.sha256(b'visual').hexdigest()
    assert json.loads((out/'quality.json').read_text())['status'] == 'review-and-rescan'
    for row in manifest['artifacts']:
        assert hashlib.sha256((out/row['path']).read_bytes()).hexdigest() == row['sha256']
    with pytest.raises(FileExistsError):
        pipeline.build(out,depth='a',poses='b',formats=[])
