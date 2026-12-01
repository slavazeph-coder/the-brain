import base64
import hashlib
import io
import json

import numpy as np
import pytest
from PIL import Image

from robotics.world_worker.depth_reprojection import CAMERA
from robotics.world_worker.surface_handoff import build, main


def inputs(tmp, *, step=False, baseline=.2, missing=False, mismatch=False):
    w, h = 40, 24
    k = {'fx': 20, 'fy': 20, 'cx': 19.5, 'cy': 11.5}
    buf = io.BytesIO()
    Image.new('RGB', (w, h), (40, 90, 150)).save(buf, format='JPEG')
    image = 'data:image/jpeg;base64,'+base64.b64encode(buf.getvalue()).decode()
    frames, track = [], []
    for i in range(2):
        z = np.full((h,w), 2.)
        if step:
            z[:, :20-2*i] = 4.
        depth = z.ravel().tolist()
        if missing and i == 1:
            depth = [None]*(w*h)
        frames.append({'index': i, 'timeSeconds': i*.1, 'timestampBasis': 'source-pts',
                       'width': w, 'height': h, 'camera': k, 'depth': depth, 'imageDataUrl': image})
        pose = np.eye(4)
        pose[0, 3] = i*baseline
        track.append({'index': i, 'timeSeconds': i*.1, 'worldFromCamera': pose.tolist()})
    s = {'schema': 'brainsnn.depth-sequence.v1', 'units': 'm', 'depthConvention': 'camera-z',
         'coordinateFrame': CAMERA, 'scale': {'basis': 'authored-fixture'},
         'source': {'kind': 'video', 'sha256': 'a'*64}, 'frames': frames}
    seq, poses = tmp/'depth.json', tmp/'poses.json'
    seq.write_text(json.dumps(s))
    p = {'schema': 'brainsnn.depth-poses.v1', 'sourceSha256': 'a'*64,
         'depthArtifactSha256': '0'*64 if mismatch else hashlib.sha256(seq.read_bytes()).hexdigest(),
         'coordinateFrame': CAMERA, 'poseConvention': 'camera-to-world',
         'translationUnits': 'm', 'poseSource': 'authored fixture', 'frames': track}
    poses.write_text(json.dumps(p))
    return seq, poses


def test_plane_aligned_textured_surface(tmp_path):
    out = tmp_path/'output'
    report = build(*inputs(tmp_path), out)
    assert report['status'] == 'surface-preview'
    assert report['metricVerified'] is report['lidarMeasured'] is report['collisionValidated'] is False
    assert report['globallyFused'] is False
    with np.load(out/'frame-0.npz') as raster:
        normals = raster['normals_world']
        valid = np.isfinite(normals[...,2])
        assert valid.any()
        assert np.allclose(normals[valid], [0,0,-1])
        assert np.allclose(raster['xyz_world_m'][...,2], raster['depth_z_m'])
        assert raster['ray_range_m'][0,0] > raster['depth_z_m'][0,0]
    assert 'map_Kd frame-0.jpg' in (out/'surface.mtl').read_text()
    assert '\nf ' in (out/'surface.obj').read_text()
    for row in report['artifacts']:
        assert hashlib.sha256((out/row['name']).read_bytes()).hexdigest() == row['sha256']
    with pytest.raises(FileExistsError):
        build(*inputs(tmp_path), out)


def test_depth_discontinuity_not_bridged(tmp_path):
    out = tmp_path/'output'
    build(*inputs(tmp_path, step=True), out)
    vertices = []
    for line in (out/'surface.obj').read_text().splitlines():
        if line.startswith('v '):
            vertices.append(tuple(map(float, line.split()[1:])))
        if line.startswith('f '):
            z = [vertices[int(v.split('/')[0])-1][2] for v in line.split()[1:]]
            assert max(z)-min(z) < .001
    assert vertices


@pytest.mark.parametrize('kwargs', [{'baseline': 0}, {'baseline': 100}, {'missing': True}])
def test_no_independent_support_no_mesh(tmp_path, kwargs):
    out = tmp_path/'output'
    paths = inputs(tmp_path, **kwargs)
    assert main([*map(str, paths), '--out', str(out)]) == 3
    report = json.loads((out/'manifest.json').read_text())
    assert report['status'] == 'insufficient-supported-surface'
    assert not (out/'surface.obj').exists()


def test_mismatched_source_never_exports(tmp_path):
    out = tmp_path/'output'
    with pytest.raises(ValueError):
        build(*inputs(tmp_path, mismatch=True), out)
    assert not out.exists()
