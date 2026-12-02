import hashlib
import json

import numpy as np
import pytest
from PIL import Image

from robotics.world_worker.mesh_floorplan import render,export


def square(y):
    return np.array([[[0,y,0],[2,y,0],[2,y,1]],[[0,y,0],[2,y,1],[0,y,1]]],float)


def test_coordinate_mapping_and_highest_visible_surface():
    image,report=render(np.concatenate([square(0),square(2)]),edge=64)
    pixels=np.asarray(image)
    np.testing.assert_allclose(report['surfaceHeightRangeM'],[2.,2.],atol=1e-12)
    assert report['metricVerified'] is False and report['collisionValidated'] is False
    a=np.array(report['pixelToWorldXZ']);b=np.array(report['worldXZToPixel'])
    np.testing.assert_allclose(a@b,np.eye(3),atol=1e-12)
    col,row=np.rint((b@[1.,.5,1])[:2]).astype(int)
    assert pixels[row,col,3]==255
    assert (pixels[0,:,3]==0).all()
    assert report['supportedPixels']+report['unknownPixels']==image.width*image.height
    _,cut=render(np.concatenate([square(0),square(2)]),edge=64,cut_y=1)
    np.testing.assert_allclose(cut['surfaceHeightRangeM'],[0.,0.],atol=1e-12)
    _,empty=render(square(2),edge=64,cut_y=1)
    assert empty['supportedPixels']==0


def test_unknown_vertical_faces_do_not_claim_floor():
    _,r=render(np.array([[[0,0,0],[0,1,0],[0,0,2]]],float),edge=64)
    assert r['supportedPixels']==0
    assert r['unknownEncoding']=='alpha=0'


def test_bound_glb_png_and_fresh_publication(tmp_path):
    trimesh=pytest.importorskip('trimesh')
    mesh=tmp_path/'source.glb'
    geometry=square(1).reshape(-1,3)
    trimesh.Trimesh(vertices=geometry,faces=[[0,1,2],[3,4,5]],process=False).export(mesh)
    out=tmp_path/'map'
    r=export(mesh,out,edge=64)
    assert r['sourceGlb']['sha256']==hashlib.sha256(mesh.read_bytes()).hexdigest()
    assert r['image']['sha256']==hashlib.sha256((out/'floorplan-preview.png').read_bytes()).hexdigest()
    assert json.loads((out/'floorplan-preview.json').read_text())==r
    with Image.open(out/'floorplan-preview.png') as png:
        assert png.size==(r['width'],r['height'])
    with pytest.raises(FileExistsError):
        export(mesh,out)


def test_baked_texture_orthographic_projection_and_unknown_alpha(tmp_path):
    trimesh=pytest.importorskip('trimesh')
    from robotics.world_worker.mesh_appearance import surface_part
    material=trimesh.visual.material.PBRMaterial(baseColorTexture=Image.new('RGB',(16,16),(27,142,209)),
                                                metallicFactor=0.,roughnessFactor=1.,doubleSided=True)
    tris=square(1)
    uv=tris[:,:,[0,2]]/np.array([2.,1.])
    part=surface_part(tris,material,uv)
    mesh=tmp_path/'textured.glb'
    trimesh.Scene(part).export(mesh)
    result=export(mesh,tmp_path/'preview',edge=64)
    assert result['orthophoto']['basis']=='mesh-texture-projection'
    assert result['textureProjection']['projectedTexturePixels']==result['supportedPixels']
    path=tmp_path/'preview/orthophoto-preview.png'
    assert result['orthophoto']['sha256']==hashlib.sha256(path.read_bytes()).hexdigest()
    with Image.open(path) as image:
        pixels=np.asarray(image)
        hit=pixels[...,3]==255
        assert hit.any() and not hit.all()
        assert np.all(pixels[hit,:3]==[27,142,209])
        assert not pixels[0,:,3].any()
    geometry=export(mesh,tmp_path/'geometry',edge=64,geometry_only=True)
    assert 'orthophoto' not in geometry
