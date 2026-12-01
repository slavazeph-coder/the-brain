"""Bounded CPU integration on authored planar depth. No images or readings from a real site."""
import base64
import hashlib
from io import BytesIO
import json
from pathlib import Path
import struct
import sys

import numpy as np
from PIL import Image
import pytest

sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'scripts/world-mesh-fusion'))
import fuse_rgbd as fusion


def capture(root, *, sensor=False):
    w,h = 56,40
    seq = dict(schema='brainsnn.rgbd-reference.v1' if sensor else 'brainsnn.depth-sequence.v1',
               units='m',source=dict(kind='video',sha256='f'*64),
               coordinateFrame='camera-x-right-y-down-z-forward',depthConvention='camera-z',
               syntheticFixture=True,scale=dict(basis='sensor-reported' if sensor else 'model-estimated'),frames=[])
    poses = dict(schema='brainsnn.depth-poses.v1',sourceSha256='f'*64,coordinateFrame=seq['coordinateFrame'],
                 worldFrame='right-handed-y-up',poseConvention='camera-to-world',translationUnits='m',poseSource='Authored cameras',frames=[])
    for n in range(2):
        pixels=np.zeros((h,w,3),dtype=np.uint8); pixels[:,:,:]=[150,40,75]
        out=BytesIO();Image.fromarray(pixels).save(out,format='JPEG')
        image='data:image/jpeg;base64,'+base64.b64encode(out.getvalue()).decode()
        values = [None if i%w < 5 else 2. for i in range(w*h)]
        row=dict(index=n,timeSeconds=n/10,timestampBasis='source-pts',width=w,height=h,
                 camera=dict(fx=60.,fy=60.,cx=25.,cy=18.),depth=values,imageDataUrl=image)
        seq['frames'].append(row)
        # World Y-up and camera +Z pointing toward world -Z. Shift second camera along world X.
        pose=np.diag([1.,-1.,-1.,1.]);pose[:3,3]=[.09*n,1.,.4]
        poses['frames'].append(dict(index=n,timeSeconds=n/10,worldFromCamera=pose.tolist()))
    depths,track = root/'depth.json',root/'poses.json'
    depths.write_text(json.dumps(seq));poses['depthArtifactSha256']=hashlib.sha256(depths.read_bytes()).hexdigest()
    track.write_text(json.dumps(poses))
    return depths,track


def test_actual_tsdf_reopened_coordinates_and_mask(tmp_path):
    pytest.importorskip('open3d')
    depth,poses=capture(tmp_path)
    out=tmp_path/'out'
    rc=fusion.fuse(depth,poses,out,.04,4.)
    assert rc['sampledFrames']==2 and rc['triangles']>500 and rc['metricVerified'] is False
    assert rc['syntheticFixture'] and rc['scaleBasis']=='model-estimated'
    raw=(out/'fused.glb').read_bytes()
    assert hashlib.sha256(raw).hexdigest()==rc['glbSha256']
    size,=struct.unpack_from('<I',raw,12)
    gltf=json.loads(raw[20:20+size]); acc=gltf['accessors'][0]
    points=np.frombuffer(raw,dtype='<f4',count=acc['count']*3,offset=28+size).reshape(-1,3)
    # For this pose, a constant camera-Z of 2 m maps to world Z of -1.6 m.
    np.testing.assert_allclose(points[:,2], -1.6, atol=5e-4)
    assert len(points) == rc['vertices']
    v=json.loads((out/'camera-views.json').read_text())
    assert v['syntheticFixture'] is True
    assert v['sourceGlbSha256']==rc['glbSha256']
    for frame in v['frames']:
        assert frame['height']==40 and frame['width']==56
        for descriptor in (frame['rgb'],frame['depth']):
            assert hashlib.sha256((out/descriptor['path']).read_bytes()).hexdigest()==descriptor['sha256']
        z=np.load(out/frame['depth']['path'],allow_pickle=False)
        assert np.isnan(z[:,:5]).all() and np.min(z[:,5:])==2.
    with pytest.raises(FileExistsError):
        fusion.fuse(depth,poses,out)


@pytest.mark.parametrize('problem', ['hash','unregistered','huge','timing','basis','rgb','no-valid'])
def test_refuses_unbound_inputs_before_publishing(tmp_path,problem):
    d,p=capture(tmp_path,sensor=True)
    s=json.loads(d.read_bytes()); poses=json.loads(p.read_bytes())
    if problem=='hash':
        poses['sourceSha256']='0'*64
    elif problem=='unregistered':
        del poses['worldFrame']
    elif problem=='huge':
        poses['frames'][1]['worldFromCamera'][0][3]=9000
    elif problem=='timing':
        poses['frames'][0]['timeSeconds']=1.
    elif problem=='basis':
        s['scale']['basis']='surveyed'
    elif problem=='rgb':
        s['frames'][0]['width']=40;s['frames'][0]['height']=56
    else:
        s['frames'][0]['depth']=[None]*2240
    d.write_text(json.dumps(s));poses['depthArtifactSha256']=hashlib.sha256(d.read_bytes()).hexdigest()
    p.write_text(json.dumps(poses))
    with pytest.raises(ValueError):
        fusion.fuse(d,p,tmp_path/'refused',.04)
    assert not (tmp_path/'refused').exists()


def test_fusion_bake_and_sensor_export_share_the_textured_mesh(tmp_path):
    pytest.importorskip('open3d')
    pytest.importorskip('trimesh')
    pytest.importorskip('embreex')
    from robotics.world_worker.mesh_appearance import write_bundle
    import importlib.util

    script = Path(__file__).resolve().parents[2] / 'scripts/world-mesh-sensors/render.py'
    spec = importlib.util.spec_from_file_location('render_mesh_sensors', script)
    sensors = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(sensors)

    depth, poses = capture(tmp_path)
    fused = tmp_path / 'fused'
    fusion.fuse(depth, poses, fused)
    appearance = tmp_path / 'appearance'
    receipt = write_bundle(fused / 'fused.glb', fused / 'camera-views.json', appearance, 64)
    assert receipt['texturedTriangles'] > 0
    assert all(view['depthChecked'] for view in receipt['usedViews'])
    mesh = appearance / 'textured.glb'
    views = appearance / 'mesh-camera-views.json'
    bundle = sensors.export(mesh, views, tmp_path / 'sensors.json', edge=48)
    assert bundle['source']['sha256'] == receipt['texturedGlbSha256']
    assert bundle['viewsSha256'] == receipt['meshCameraViewsSha256']
    assert bundle['synthetic'] is True
    assert len(bundle['frames']) == 2 and all(frame['hitCount'] > 0 for frame in bundle['frames'])
    with pytest.raises(ValueError, match='source GLB hash mismatch'):
        sensors.render(fused / 'fused.glb', views)


def test_high_resolution_photo_keeps_low_resolution_depth_grid(tmp_path):
    pytest.importorskip('open3d')
    pytest.importorskip('trimesh')
    pytest.importorskip('embreex')
    from robotics.world_worker.mesh_appearance import registered_depth,sample_depth,write_bundle
    from robotics.world_worker.mesh_views import load_views, load_mesh
    d,p = capture(tmp_path)
    seq,poses = json.loads(d.read_bytes()),json.loads(p.read_bytes())
    from robotics.world_worker.depth_reprojection import _frames
    frames = _frames(seq,poses)
    rows = [fusion._rgb(row,f[1].shape) for row,f in zip(seq['frames'],frames)]
    photo_views = {}
    for idx,z,k,pose in frames:
        h,w = z.shape
        path = tmp_path/f'photo-{idx}.png'
        Image.new('RGB',(w*3,h*3),(150,40,75)).save(path)
        photo_views[idx] = dict(id=f'frame-{idx}',width=w*3,height=h*3,fx=k[0]*3,fy=k[1]*3,
                                cx=(k[2]+.5)*3-.5,cy=(k[3]+.5)*3-.5,worldFromCamera=pose.tolist(),
                                rgb=dict(path=path.name,sha256=hashlib.sha256(path.read_bytes()).hexdigest()))
    out=tmp_path/'hi'
    fusion.integrate(frames,rows,out,.04,4.,'model-estimated','Authored fixture',{}, {'syntheticFixture':True},
                     photo_views=photo_views,photo_ledger=tmp_path/'views.json')
    _,mesh=load_mesh(out/'fused.glb')
    views,_=load_views(out/'camera-views.json',mesh['sha256'])
    f=views['frames'][0]
    assert f['width']==168 and f['depth']['width']==56
    depth=registered_depth(out/'camera-views.json',f)
    assert depth.shape==(40,56)
    got=sample_depth(depth,f,np.array([1.,31.]),np.array([31.,31.]))
    assert np.isnan(got[0]) and got[1]==2.
    assert views['frames'][0]['rgb']['sha256']==photo_views[0]['rgb']['sha256']
    rc=write_bundle(out/'fused.glb',out/'camera-views.json',tmp_path/'appearance',256)
    assert rc['texturedTriangles']>0
    assert all(v['depthChecked'] for v in rc['usedViews'])
    assert max(max(v['textureSize']) for v in rc['usedViews'])>56
