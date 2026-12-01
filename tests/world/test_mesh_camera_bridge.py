"""Native ledger camera bridge and actual Blender export on an authored source plane."""
from pathlib import Path
import importlib.util
import io
import json
import shutil

import numpy as np
import pytest
from PIL import Image

from robotics.world_worker import camera_frames, object_names

spec = importlib.util.spec_from_file_location('mesh_camera_bridge',
    Path(__file__).resolve().parents[2] / 'scripts/world-mesh-cameras/from_ledger.py')
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)


def fixture(root):
    out = root/'output'
    out.mkdir()
    images = root/'images'
    images.mkdir()
    src = dict(name='fixture.mp4',kind='video',sha256='a'*64)
    (out/'reconstruction.json').write_text(json.dumps({'sources':[src],'syntheticFixture':True}))
    xyz = [[i/8,0,j/8,12,30,45] for i in range(-8,9) for j in range(16,33)]
    ply = out/'preview.ply'
    ply.write_text('ply\nformat ascii 1.0\nelement vertex '+str(len(xyz))+'\nproperty float x\nproperty float y\n'
                   'property float z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n'
                   +''.join(' '.join(map(str, row))+'\n' for row in xyz))
    t = [[2,0,0,1],[0,-2,0,0],[0,0,-2,.5]]
    cloud = dict(version=1,kind='colmap-sparse-point-cloud',units='m',coordinateFrame='right-handed-y-up',
                 sourceFrame='colmap',source='preview.ply',fromSource=t,
                 points=[[2*x+1,-2*y,-2*z+.5,*rgb] for x,y,z,*rgb in xyz],
                 scale=dict(source='user-measured',metresPerUnit=2,selfReported=True,verified=False))
    handoff = root/'handoff.json'
    bridge.write_json(handoff,cloud)
    frames = []
    for i in range(3):
        path=images/f'{i}.png'
        Image.new('RGB',(64,48),(24,i,42)).save(path)
        image=camera_frames.file_record(root,path,width=64,height=48)
        cam=dict(model='SIMPLE_RADIAL',params=[40,32,24,.1],pixelConvention='colmap-half-pixel')
        pose=[[1,0,0,i/4],[0,1,0,.35],[0,0,1,0]]
        frames.append(dict(frame_id=camera_frames.frame_id(src['sha256'],image['sha256'],cam,pose),image=image,
                           origin=dict(sourceIndex=0,sourceWidth=None,sourceHeight=None,exifOrientation=None,
                                       sourceToFramePixelCenter=None),timestamp=None,camera=cam,cam_from_world=pose))
    camera_frames.write(root,dict(schema=camera_frames.SCHEMA,sources=[src],
        reconstruction=camera_frames.file_record(root,out/'reconstruction.json'),
        clouds=[camera_frames.file_record(root,ply,coordinate_frame='colmap')],frames=frames,metric_verified=False))
    return handoff, frames


@pytest.mark.skipif(not shutil.which('blender'),reason='Native compiler needs local Blender')
def test_compiled_mesh_pose_crop_and_hashes(tmp_path):
    handoff, ledger = fixture(tmp_path)
    bundle=tmp_path/'mesh'
    result=bridge.build(tmp_path,handoff,bundle,count=2,edge=32)
    assert result['syntheticFixture'] is True
    assert result['sourceGlbSha256']==bridge.digest((bundle/'scene.glb').read_bytes())
    assert len(result['frames']) == 2
    assert len({f['id'] for f in result['frames']}) == 2
    by_id = {f['frame_id']: f for f in ledger}
    for a in result['frames']:
        b = by_id[a['id']]
        pose = np.array(a['worldFromCamera'])
        np.testing.assert_allclose(pose[:3,:3],np.diag([1,-1,-1]))
        np.testing.assert_allclose(pose[:3,3],[1-2*b['cam_from_world'][0][3],.7,.5])
        raw=(bundle/a['rgb']['path']).read_bytes()
        assert bridge.digest(raw)==a['rgb']['sha256']
        with Image.open(io.BytesIO(raw)) as img:
            assert img.size==(a['width'],a['height']) and max(img.size)<=32
            assert np.asarray(img)[:,:,0].min()==24
    provenance=json.loads((bundle/'source.json').read_text())
    assert not provenance['physicalScaleVerified']
    with pytest.raises(FileExistsError):
        bridge.build(tmp_path,handoff,bundle)


@pytest.mark.parametrize('mutation',['wrong-scale','wrong-rgb','shifted','survey','changed-image','worker-fold'])
def test_mismatched_evidence_stops_before_compilation(tmp_path,mutation):
    handoff, frames = fixture(tmp_path)
    cloud=json.loads(handoff.read_text())
    if mutation=='wrong-scale': cloud['scale']['metresPerUnit']=1
    if mutation=='wrong-rgb': cloud['points'][0][3]+=1
    if mutation=='shifted': cloud['points'][0][0]+=.5
    if mutation=='survey': cloud.update(sourceFrame='survey-scan',kind='survey-scan-point-cloud')
    if mutation=='changed-image': (tmp_path/frames[0]['image']['name']).write_bytes(b'stale')
    if mutation=='worker-fold':
        ledger_path=tmp_path/'output/camera-frames.json'
        ledger=json.loads(ledger_path.read_text())
        receipt_path=tmp_path/ledger['reconstruction']['name']
        receipt=json.loads(receipt_path.read_text())
        receipt['capture']={'consistency':{'status':'folded'}}
        bridge.write_json(receipt_path,receipt)
        ledger['reconstruction']=camera_frames.file_record(tmp_path,receipt_path)
        bridge.write_json(ledger_path,ledger)
    bridge.write_json(handoff,cloud)
    with pytest.raises((ValueError, object_names.NamingSkipped)):
        bridge.build(tmp_path,handoff,tmp_path/'mesh',blender='must-not-run')
    assert not (tmp_path/'mesh').exists()


def test_radial_remap_matches_source_pixel_for_gradient():
    w,h=101,81
    col,row=np.meshgrid(np.arange(w,dtype=np.uint8),np.arange(h,dtype=np.uint8))
    rgb=np.stack([col,row,col*0+40],axis=-1)
    buf=io.BytesIO()
    Image.fromarray(rgb).save(buf,format='PNG')
    frame={'image':{'width':w,'height':h},'camera':{'model':'SIMPLE_RADIAL','params':[52.,50.5,40.5,.2],'pixelConvention':'colmap-half-pixel'}}
    rect,k=bridge.rectify(buf.getvalue(),frame,101)
    rot=np.array(rect); y,x=8,10
    u=(x-k['cx'])/k['fx']; v=(y-k['cy'])/k['fy']
    native=np.array([u,v])*52*(1+.2*(u*u+v*v))+[50,40]
    np.testing.assert_allclose(rot[y,x,:2],native,atol=.501)
    assert rect.width<w and rect.height<h


def test_large_retained_pinhole_raster_is_not_upscaled_or_limited_to_1024():
    w,h = 1600,900
    image = Image.new('RGB',(w,h),(12,23,34))
    buf=io.BytesIO()
    image.save(buf,format='PNG')
    camera={'image':{'width':w,'height':h},'camera':{'model':'PINHOLE',
            'params':[900.,900.,799.5,449.5]}}
    result,k=bridge.rectify(buf.getvalue(),camera,4096)
    assert result.size == (w,h)
    assert k['fx'] == 900 and k['cx'] == 799.5
    assert result.getpixel((0,0)) == (12,23,34)


def test_camera_selection_prefers_complementary_visible_points(monkeypatch):
    points = np.array([[0,0,1],[1,0,1],[2,0,1],[3,0,1]],float)
    pose = np.c_[np.eye(3),np.zeros(3)]
    views = [{'width':100,'height':100,'cam_from_world':pose,'which':i} for i in range(3)]
    def projection(view, points):
        groups = [[0,1],[0,1],[2,3]]
        uv = np.full((4,2),-1.,dtype=float)
        for j in groups[view['which']]:
            uv[j] = [10+j*16,10]
        return uv,np.ones(4)
    monkeypatch.setattr(object_names,'project',projection)
    assert bridge.choose_camera_indices(points,views,1.,2) == [0,2]
