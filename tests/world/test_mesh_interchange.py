"""Portable visual mesh conversion from the exact embedded texture asset."""
from io import BytesIO
import json
import hashlib

import numpy as np
from PIL import Image
import pytest

trimesh = pytest.importorskip('trimesh')
from robotics.world_worker import mesh_interchange as interchange


def textured(path):
    mat = trimesh.visual.material.PBRMaterial(baseColorTexture=Image.new('RGB',(64,64),(10,90,200)))
    part = trimesh.Trimesh(vertices=[[0,0,0],[1,0,0],[0,1,0]],faces=[[0,1,2]],
        visual=trimesh.visual.TextureVisuals(uv=[[0,0],[1,0],[0,1]],material=mat),process=False)
    scene = trimesh.Scene(part)
    scene.export(path)
    return path


def test_native_textured_obj_is_bound_and_round_trips(tmp_path):
    source = textured(tmp_path/'source.glb')
    target = tmp_path/'exports'
    report = interchange.convert(source,target)
    assert report['sourceGlbSha256'] == hashlib.sha256(source.read_bytes()).hexdigest()
    assert report['formats']['obj']['texturedTriangles'] == 1
    assert report['visualOnly'] and not report['collisionValidated']
    assert 'map_Kd part-0000.png' in (target/'scene.mtl').read_text()
    assert Image.open(target/'part-0000.png').getpixel((32,32)) == (10,90,200)
    restored = trimesh.load_scene(target/'scene.obj',process=False)
    assert sum(len(g.faces) for g in restored.geometry.values()) == 1
    for artifact in report['artifacts']:
        assert hashlib.sha256((target/artifact['name']).read_bytes()).hexdigest() == artifact['sha256']
    with pytest.raises(FileExistsError):
        interchange.convert(source,target)


def test_blender_absent_never_publishes_partial_output(tmp_path):
    source = textured(tmp_path/'source.glb')
    out = tmp_path/'no-blender'
    with pytest.raises(OSError):
        interchange.convert(source,out,['obj','fbx'],blender=str(tmp_path/'does-not-exist'))
    assert not out.exists()


def test_external_asset_is_rejected():
    import struct
    doc = json.dumps({'images':[{'uri':'https://example.invalid/texture.png'}]}).encode()
    doc += b' ' * (-len(doc)%4)
    raw = struct.pack('<4sIIII',b'glTF',2,20+len(doc),len(doc),0x4e4f534a)+doc
    with pytest.raises(ValueError,match='URI'):
        interchange.glb_document(raw)


def test_real_blender_fbx_usdz_roundtrip_when_qualified_runtime_supplied(tmp_path):
    import os
    blender = os.environ.get('BRAINSNN_INTERCHANGE_BLENDER')
    if not blender:
        pytest.skip('Dedicated Blender interchange job supplies the pinned executable.')
    source = textured(tmp_path/'source.glb')
    out = tmp_path/'portable'
    report = interchange.convert(source,out,['obj','fbx','usdz'],blender=blender)
    for kind in ('fbx','usdz'):
        assert report['formats'][kind]['geometryReimported']
        assert report['formats'][kind]['triangles']==1
        assert report['formats'][kind]['boundsErrorM']<1e-4
        assert (out/f'scene.{kind}').stat().st_size>100
    interchange.validate_usdz(out/'scene.usdz',True)
