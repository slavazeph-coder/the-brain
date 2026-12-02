"""Multi-scan registered fusion contracts on distinct authored capture IDs."""
import hashlib
import json
from pathlib import Path
import sys

import numpy as np
import pytest

sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'scripts/world-mesh-fusion'))
import merge_scans
from test_mesh_rgbd_fusion import capture


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def manifest(tmp_path,shift=0.,tamper=False):
    scans=[]
    for i,name in enumerate(('a','b')):
        root=tmp_path/name
        root.mkdir()
        d,p=capture(root,sensor=True)
        sequence,poses=json.loads(d.read_bytes()),json.loads(p.read_bytes())
        sequence['source']['sha256']=str(i+1)*64
        d.write_text(json.dumps(sequence))
        poses['sourceSha256']=sequence['source']['sha256']
        poses['depthArtifactSha256']=sha(d)
        p.write_text(json.dumps(poses))
        m=np.eye(4);m[0,3]=shift if i else 0
        scans.append(dict(id=name,depth=f'{name}/{d.name}',depthSha256=sha(d),
                          poses=f'{name}/{p.name}',posesSha256=sha(p),
                          worldFromScan=m.tolist(),alignmentBasis='authored fixture'))
    if tamper:
        scans[1]['posesSha256']='0'*64
    path=tmp_path/'multi.json'
    path.write_text(json.dumps(dict(schema=merge_scans.SCHEMA,coordinateFrame='right-handed-y-up',units='m',scans=scans)))
    return path


def test_actual_multi_scan_tsdf_fuses_connected_depth_views(tmp_path):
    pytest.importorskip('open3d')
    path=manifest(tmp_path,.03)
    out=tmp_path/'fused'
    report=merge_scans.build(path,out)
    assert report['sampledFrames']==4
    assert report['triangles']>500
    assert report['multiScanManifestSha256']==sha(path)
    assert report['overlapChecks'][0]['accepted'] is True
    assert report['automaticRegistrationExecuted'] is False and report['metricVerified'] is False
    views=json.loads((out/'camera-views.json').read_text())
    assert [f['id'] for f in views['frames']]==['a-0','a-1','b-0','b-1']
    np.testing.assert_allclose(views['frames'][2]['worldFromCamera'][0][3],.03)


def test_nonoverlap_and_tampered_input_fail_before_publish(tmp_path):
    path=manifest(tmp_path,50.)
    with pytest.raises(ValueError,match='cross-scan overlap'):
        merge_scans.build(path,tmp_path/'refused')
    assert not (tmp_path/'refused').exists()
    data=json.loads(path.read_text());data['scans'][1]['posesSha256']='0'*64
    path.write_text(json.dumps(data))
    with pytest.raises(ValueError,match='changed'):
        merge_scans.build(path,tmp_path/'refused')


def test_improper_transform_not_accepted():
    m=np.eye(4);m[0,0]=2.
    with pytest.raises(ValueError):
        merge_scans.transform(m.tolist())
