"""Analytical fixtures for projecting a static GLB into registered synthetic sensor rasters."""
import base64
import copy
import hashlib
import importlib.util
import json
import math
from pathlib import Path
import struct

import numpy as np
import pytest

from robotics.world_worker.demo_replay import read_mesh
from robotics.world_worker.mesh_views import (
    CONVENTIONS, VIEW_SCHEMA, load_mesh, load_views, rasterize, read_asset, scaled_frame,
)

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('mesh_sensor_operator', ROOT / 'scripts/world-mesh-sensors/render.py')
sensor = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sensor)


def glb(triangles, *, translation=None, edit=None):
    positions = np.asarray(triangles, dtype='<f4').reshape(-1, 3)
    binary = positions.tobytes()
    doc = {'asset': {'version': '2.0'}, 'scene': 0, 'scenes': [{'nodes': [0]}], 'nodes': [{'mesh': 0}],
           'meshes': [{'primitives': [{'attributes': {'POSITION': 0}}]}],
           'buffers': [{'byteLength': len(binary)}],
           'bufferViews': [{'buffer': 0, 'byteLength': len(binary)}],
           'accessors': [{'bufferView': 0, 'componentType': 5126, 'count': len(positions), 'type': 'VEC3',
                          'min': positions.min(axis=0).tolist(), 'max': positions.max(axis=0).tolist()}]}
    if translation:
        doc['nodes'][0]['translation'] = translation
    if edit:
        edit(doc)
    header = json.dumps(doc).encode()
    header += b' ' * (-len(header) % 4)
    return (struct.pack('<4sIIII', b'glTF', 2, 28+len(header)+len(binary), len(header), 0x4e4f534a)
            + header + struct.pack('<I4s', len(binary), b'BIN\x00') + binary)


def frame():
    return dict(id='front', width=7, height=5, fx=4, fy=3, cx=3, cy=2,
                worldFromCamera=np.eye(4).tolist())


def ledger(mesh, frames=None):
    return dict(schema=VIEW_SCHEMA, sourceGlbSha256=hashlib.sha256(mesh.read_bytes()).hexdigest(),
                poseSource='Authored test pose', scaleBasis='Authored coordinates', **CONVENTIONS,
                frames=[frame()] if frames is None else frames)


def write_json(path, obj):
    path.write_text(json.dumps(obj, allow_nan=True))
    return path


TRI = [[-1., -1., 2.], [1., -1., 2.], [-1., 1., 2.]]


def test_analytic_depth_normals_mask_and_off_axis_returns(tmp_path):
    mesh = tmp_path / 'triangle.glb'
    mesh.write_bytes(glb([TRI]))
    views = write_json(tmp_path / 'cameras.json', ledger(mesh))
    out = tmp_path / 'sensors.json'
    result = sensor.export(mesh, views, out, lidar_stride=1)
    assert result == json.loads(out.read_bytes())
    f = result['frames'][0]
    assert result['synthetic'] and result['metricAccuracyVerified'] is False and result['physicalRobotValidated'] is False
    assert result['source'] == dict(name=mesh.name, sha256=hashlib.sha256(mesh.read_bytes()).hexdigest(), bytes=mesh.stat().st_size)
    assert result['viewsSha256'] == hashlib.sha256(views.read_bytes()).hexdigest()

    def unpack(key, dtype, shape):
        raw = base64.b64decode(f[key]['data'], validate=True)
        assert hashlib.sha256(raw).hexdigest() == f[key]['sha256']
        return np.frombuffer(raw, dtype).reshape(shape)
    z = unpack('depthM', '<f4', (5, 7))
    mask = unpack('hitMask', 'u1', (5, 7))
    normals = unpack('normalCamera', '<f4', (5, 7, 3))
    yy, xx = np.mgrid[0:5, 0:7]
    x, y = (xx-3)*2/4, (yy-2)*2/3
    expected = (x >= -1) & (y >= -1) & (x + y <= 0)
    np.testing.assert_array_equal(mask, expected)
    np.testing.assert_array_equal(z, expected * 2)
    assert f['hitCount'] == expected.sum()
    np.testing.assert_array_equal(normals[..., :2], 0)
    np.testing.assert_array_equal(normals[..., 2], -expected.astype(float))
    pts = f['lidar']['points']
    assert len(pts) == f['hitCount']
    assert [row[:2] for row in pts] == [[int(u), int(v)] for v, u in np.argwhere(expected)]
    assert next(row for row in pts if row[:2] == [1, 2]) == pytest.approx([1, 2, -1, 0, 2, math.sqrt(5)])
    with pytest.raises(ValueError, match='exists'):
        sensor.export(mesh, views, out)


def test_nearest_occluder_winding_and_geometry_behind_camera():
    triangles = np.array([np.array(TRI)*2, TRI[::-1], np.array(TRI)*-1])
    z, n, ids = rasterize(triangles, frame())
    assert ids[2, 2] == 1 and z[2, 2] == 2 and np.all(n[2, 2] == [0, 0, -1])
    assert ids[0, 0] == -1 and z[0, 0] == 0
    z, n, ids = rasterize(triangles[2:], frame())
    assert np.all(z == 0) and np.all(n == 0) and np.all(ids == -1)


def test_perspective_depth_and_normals_with_rotated_translated_camera():
    # z = 2+.2*x. Each pixel ray (a,b,1) intersects the plane at z = 2/(1-.2*a).
    xy = np.array([[-4., -4.], [6., -4.], [-4., 7.]])
    camera_tri = np.c_[xy, 2+.2*xy[:, 0]]
    f = frame()
    pose = np.array([[0, 0, 1, 5], [1, 0, 0, -2], [0, 1, 0, 4], [0, 0, 0, 1]], dtype=float)
    f['worldFromCamera'] = pose.tolist()
    world_tri = camera_tri @ pose[:3, :3].T + pose[:3, 3]
    z, n, ids = rasterize(world_tri[None], f)
    hit = ids >= 0
    assert hit.any()
    expected = np.broadcast_to(2/(1-.2*(np.arange(7)-3)/4), z.shape)
    np.testing.assert_allclose(z[hit], expected[hit], rtol=1e-6)
    normal = np.array([.2, 0, -1]) / math.sqrt(1.04)
    np.testing.assert_allclose(n[hit], np.broadcast_to(normal, n[hit].shape), atol=1e-6)


def test_triangle_crossing_camera_plane_retains_forward_hits():
    # z=x+y+1 intersects the principal ray at z=1 between the three vertices.
    triangles = np.array([[[-1., -1., -1.], [3., -1., 3.], [-1., 3., 3.]]])
    z, n, ids = rasterize(triangles, frame())
    assert ids[2, 3] == 0 and z[2, 3] == pytest.approx(1., abs=5e-5)
    assert np.isfinite(z).all() and np.isfinite(n).all()


def test_glb_transform_and_loader_budgets(tmp_path):
    path = tmp_path / 'shift.glb'
    path.write_bytes(glb([TRI], translation=[0, 0, 3]))
    t, source = load_mesh(path)
    assert t.shape == (1, 3, 3) and np.all(t[:, :, 2] == 5)
    assert source['bytes'] == path.stat().st_size
    path.write_bytes(glb(np.repeat(np.array([TRI]), 30_001, axis=0)))
    assert len(load_mesh(path)[0]) == 30_001
    with pytest.raises(ValueError, match='triangle budget'):
        read_mesh(path)


@pytest.mark.parametrize('edit', [
    lambda d: d.update(animations=[{}]), lambda d: d.update(skins=[{}]),
    lambda d: d['meshes'][0]['primitives'][0].update(mode=1),
    lambda d: d['meshes'][0]['primitives'][0].update(targets=[{}]),
    lambda d: d['buffers'][0].update(uri='outside.bin'),
    lambda d: d['accessors'][0].update(count=2**30),
])
def test_unsupported_geometry_is_explicit(tmp_path, edit):
    path = tmp_path / 'bad.glb'
    path.write_bytes(glb([TRI], edit=edit))
    with pytest.raises(ValueError):
        load_mesh(path)


@pytest.mark.parametrize('edit', [
    lambda d: d.update(sourceGlbSha256='0'*64), lambda d: d.update(translationUnits='cm'),
    lambda d: d['frames'].append(d['frames'][0]), lambda d: d['frames'][0].update(cx=float('nan')),
    lambda d: d['frames'][0].update(width=True),
    lambda d: d['frames'][0]['worldFromCamera'][0].__setitem__(0, -1),
    lambda d: d['frames'][0]['worldFromCamera'][3].__setitem__(0, 1),
    lambda d: d['frames'][0].update(rgb={'path': '../photo.jpg', 'sha256': '0'*64}),
])
def test_reject_mismatched_or_unusable_camera_inputs(tmp_path, edit):
    mesh = tmp_path / 'mesh.glb'
    mesh.write_bytes(glb([TRI]))
    d = ledger(mesh)
    digest = d['sourceGlbSha256']
    edit(d)
    with pytest.raises(ValueError):
        load_views(write_json(tmp_path / 'views.json', d), digest)


def test_verified_optional_assets(tmp_path):
    mesh = tmp_path / 'mesh.glb'
    mesh.write_bytes(glb([TRI]))
    img = tmp_path / 'image.jpg'
    img.write_bytes(b'opaque test payload')
    d = ledger(mesh)
    desc = {'path': img.name, 'sha256': hashlib.sha256(img.read_bytes()).hexdigest()}
    d['frames'][0]['rgb'] = desc
    path = write_json(tmp_path / 'views.json', d)
    assert load_views(path, d['sourceGlbSha256'])[0] == d
    assert read_asset(path, desc, 1024) == img.read_bytes()
    img.write_bytes(b'changed')
    with pytest.raises(ValueError, match='SHA-256'):
        read_asset(path, desc, 1024)
    link = tmp_path / 'link.jpg'
    link.symlink_to(img)
    with pytest.raises(ValueError):
        read_asset(path, {**desc, 'path': link.name}, 1024)


def test_downsampled_intrinsics_keep_pixel_boundary_rays_and_pose():
    f = {**frame(), 'width': 1201, 'height': 900, 'fx': 942, 'fy': 941, 'cx': 599.1, 'cy': 449.3}
    down = scaled_frame(f, 256)
    assert (down['width'], down['height']) == (256, 192)
    assert down['worldFromCamera'] == f['worldFromCamera']
    for extent, focal, principal in [('width', 'fx', 'cx'), ('height', 'fy', 'cy')]:
        for frac in (0., .3, .5, 1.):
            old_pixel, new_pixel = frac*f[extent]-.5, frac*down[extent]-.5
            assert (old_pixel-f[principal])/f[focal] == pytest.approx((new_pixel-down[principal])/down[focal])


def test_reject_oversized_sensor_export_and_invalid_sampling_without_writing(tmp_path):
    mesh = tmp_path / 'mesh.glb'
    mesh.write_bytes(glb([TRI]))
    big = {**frame(), 'width': 600, 'height': 480}
    d = ledger(mesh, [big])
    path = write_json(tmp_path / 'views.json', d)
    out = tmp_path / 'sensors.json'
    for stride in (0, 1):
        with pytest.raises(ValueError):
            sensor.export(mesh, path, out, edge=600, lidar_stride=stride)
    d['frames'].append({**copy.deepcopy(big), 'id': 'other'})
    write_json(path, d)
    with pytest.raises(ValueError, match='524288'):
        sensor.export(mesh, path, out, edge=600)
    assert not out.exists()


def test_dense_raster_agrees_with_independent_ray_triangle_intersections():
    # Fixed seed covers partially clipped, off-screen, overlapping and back-facing triangles.
    rng = np.random.default_rng(80317)
    vertices = rng.uniform(-3, 3, size=(52, 3, 3))
    vertices[:, :, 2] += 1
    f = frame()
    depth, _, faces = rasterize(vertices, f)
    for v, u in np.ndindex(depth.shape):
        ray = np.array([(u-f['cx'])/f['fx'], (v-f['cy'])/f['fy'], 1.])
        nearest, nearest_face = np.inf, -1
        for i, (a, b, c) in enumerate(vertices):
            # t*ray = a + v1*(b-a) + v2*(c-a). Cramer's solution is independent of screen rasterization.
            system = np.column_stack((ray, a-b, a-c))
            if abs(np.linalg.det(system)) < 1e-12:
                continue
            t, v1, v2 = np.linalg.solve(system, a)
            if t >= 1e-6 and v1 >= 0 and v2 >= 0 and v1+v2 <= 1 and t < nearest:
                nearest, nearest_face = t, i
        assert faces[v, u] == nearest_face
        assert depth[v, u] == pytest.approx(nearest if nearest_face >= 0 else 0, abs=1e-5)


@pytest.mark.parametrize('origin', [True, False, None, 'authored'])
def test_synthetic_rays_preserve_optional_source_origin(tmp_path, origin):
    mesh = tmp_path / 'mesh.glb'
    mesh.write_bytes(glb([TRI]))
    document = ledger(mesh)
    if origin is not None:
        document['syntheticFixture'] = origin
    views = write_json(tmp_path / 'views.json', document)
    if isinstance(origin, str):
        with pytest.raises(ValueError, match='syntheticFixture'):
            sensor.render(mesh, views)
    else:
        result = sensor.render(mesh, views)
        assert result['synthetic'] is True
        assert ('syntheticFixture' in result) == (origin is not None)
        if origin is not None:
            assert result['syntheticFixture'] is origin


def test_explicit_sensor_subset_preserves_original_ledger_identity(tmp_path):
    mesh = tmp_path/'mesh.glb'
    mesh.write_bytes(glb([TRI]))
    frames = [{**frame(),'id':f'view-{i}'} for i in range(32)]
    path = write_json(tmp_path/'views.json',ledger(mesh,frames))
    with pytest.raises(ValueError,match='16 frames'):
        sensor.render(mesh,path)
    report = sensor.render(mesh,path,max_views=4)
    assert [f['id'] for f in report['frames']] == ['view-0','view-10','view-21','view-31']
    assert report['viewsSha256'] == hashlib.sha256(path.read_bytes()).hexdigest()


def test_depth_raster_dimensions_must_match_known_photo_resize(tmp_path):
    mesh = tmp_path/'mesh.glb'
    mesh.write_bytes(glb([TRI]))
    f = {**frame(),'width':120,'height':90}
    f['depth'] = dict(path='depth.npy',sha256='a'*64,units='m',convention='camera-z',width=60,height=45)
    path = write_json(tmp_path/'views.json',ledger(mesh,[f]))
    load_views(path,hashlib.sha256(mesh.read_bytes()).hexdigest())
    f['depth']['height']=30
    write_json(path,ledger(mesh,[f]))
    with pytest.raises(ValueError,match='pixel-boundary'):
        load_views(path,hashlib.sha256(mesh.read_bytes()).hexdigest())
