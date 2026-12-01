"""Exercise native GLB output, nearest-surface visibility, and texture provenance."""
import hashlib
from io import BytesIO
import json

import numpy as np
from PIL import Image
import pytest

trimesh = pytest.importorskip('trimesh')
pytest.importorskip('embreex')
from robotics.world_worker import mesh_appearance as appearance


def photo(path, color):
    raster = Image.new('RGB', (128, 128), color)
    raster.save(path)
    return {'path': path.name, 'sha256': hashlib.sha256(path.read_bytes()).hexdigest()}


def frame(photo_record, name='fixture'):
    return {'id': name, 'width': 128, 'height': 128, 'fx': 100, 'fy': 100, 'cx': 63.5, 'cy': 63.5,
            'worldFromCamera': np.eye(4).tolist(), 'rgb': photo_record}


def faced_mesh():
    vertices = [[-.65, -.55, 2], [.65, -.55, 2], [0, .64, 2],
                [-.38, -.265, 3], [.38, -.265, 3], [0, .39, 3]]
    return trimesh.Trimesh(vertices=vertices, faces=[[0, 1, 2], [3, 4, 5]], process=False)


def test_occluded_triangle_stays_neutral_and_original_geometry_survives(tmp_path):
    red = photo(tmp_path / 'camera.png', (215, 40, 17))
    mesh = faced_mesh()
    glb, report = appearance.bake(mesh, {'frames': [frame(red)]}, tmp_path / 'views.json', 64)
    assert report['texturedTriangles'] == report['untexturedTriangles'] == 1
    assert report['usedViews'][0]['photoSha256'] == red['sha256']
    assert max(report['usedViews'][0]['textureSize']) <= 64
    scene = trimesh.load_scene(BytesIO(glb), file_type='glb', process=False)
    visible = scene.geometry['photo-0']
    far = scene.geometry['no-photo-coverage']
    assert np.allclose(visible.triangles, mesh.triangles[:1])
    assert np.allclose(far.triangles, mesh.triangles[1:])
    assert far.visual.material.baseColorTexture is None
    texture = visible.visual.material.baseColorTexture
    assert tuple(np.asarray(texture)[texture.height // 2, texture.width // 2][:3]) == (215, 40, 17)


def test_bake_binds_photos_and_requires_projectable_triangles(tmp_path):
    path = tmp_path / 'camera.png'
    view = frame(photo(path, (24, 190, 81)))
    original = path.read_bytes()
    path.write_bytes(b'tampered')
    with pytest.raises(ValueError, match='SHA-256'):
        appearance.bake(faced_mesh(), {'frames': [view]}, tmp_path / 'views.json')
    path.write_bytes(original)
    view['worldFromCamera'][0][3] = 10
    with pytest.raises(ValueError, match='No triangle'):
        appearance.bake(faced_mesh(), {'frames': [view]}, tmp_path / 'views.json')


def test_reference_bundle_can_be_opened_with_its_rebound_pose_sidecar(tmp_path):
    from robotics.world_worker import mesh_views

    mesh = tmp_path / 'source.glb'
    faced_mesh().export(mesh)
    p = frame(photo(tmp_path / 'camera.png', (18, 17, 215)))
    views = tmp_path / 'views.json'
    views.write_text(json.dumps({
        'schema': 'brainsnn.mesh-camera-views.v1', 'sourceGlbSha256': hashlib.sha256(mesh.read_bytes()).hexdigest(),
        'poseSource': 'Authored projection fixture', 'scaleBasis': 'authored-fixture',
        'coordinateFrame': 'right-handed-y-up', 'cameraAxes': 'camera-x-right-y-down-z-forward',
        'poseConvention': 'camera-to-world', 'translationUnits': 'm', 'frames': [p],
    }))
    out = tmp_path / 'appearance'
    report = appearance.write_bundle(mesh, views, out, 64)
    assert report['metricAccuracyValidated'] is False
    new_geometry, source = mesh_views.load_mesh(out / 'textured.glb')
    assert len(new_geometry) == 2
    assert source['sha256'] == report['texturedGlbSha256']
    poses, _ = mesh_views.load_views(out / 'mesh-camera-views.json', source['sha256'])
    assert poses['frames'] == [{key:value for key,value in p.items() if key != 'rgb'}]
    with pytest.raises(FileExistsError):
        appearance.write_bundle(mesh, views, out, 64)


def test_texel_mask_rejects_rear_projection_hidden_between_probes(tmp_path):
    """A small foreground triangle never becomes an imprint on the rear triangle."""
    points = [[-1, -1, 2], [1, -1, 2], [0, 1, 2],
              [-.105, -.035, 1], [-.055, -.035, 1], [-.08, .015, 1]]
    mesh = trimesh.Trimesh(vertices=points, faces=[[0, 1, 2], [3, 4, 5]], process=False)
    raster = tmp_path / 'camera.png'
    Image.new('RGB', (161, 161), (215, 40, 17)).save(raster)
    camera = frame({'path': raster.name, 'sha256': hashlib.sha256(raster.read_bytes()).hexdigest()})
    camera.update(width=161, height=161, cx=80, cy=80)
    glb, report = appearance.bake(mesh, {'frames': [camera]}, tmp_path / 'views.json')
    assert report['texturedTriangles'] == report['untexturedTriangles'] == 1
    scene = trimesh.load_scene(BytesIO(glb), file_type='glb', process=False)
    assert np.allclose(scene.geometry['no-photo-coverage'].triangles, mesh.triangles[:1])


def test_alternate_camera_recovers_texel_rejected_surface(tmp_path, monkeypatch):
    mesh = faced_mesh()
    red = photo(tmp_path/'first.png', (215,40,17))
    blue = photo(tmp_path/'second.png', (20,40,215))
    frames = [frame(red,'first'), frame(blue,'second')]
    original = appearance.texture
    def reject_first(image, pixels, faces, camera, raycaster, edge_limit, depth):
        if camera['id'] == 'first':
            return image, np.zeros_like(pixels), np.zeros(len(faces), dtype=bool), 0
        return original(image,pixels,faces,camera,raycaster,edge_limit,depth)
    monkeypatch.setattr(appearance,'texture',reject_first)
    _, report = appearance.bake(mesh,{'frames':frames},tmp_path/'views.json',64)
    assert report['texturedTriangles'] == 1
    assert report['recoveredTriangles'] == 1
    assert report['usedViews'][0]['id'] == 'second'
    assert report['evaluatedViews'][0]['rejectedTriangles'] == 1
    assert report['noCandidateTriangles'] == 1
    assert report['untexturedRegions']


def test_accepts_more_than_eight_registered_views(tmp_path):
    record = photo(tmp_path/'camera.png',(24,190,81))
    frames = [frame(record,str(i)) for i in range(10)]
    _, report = appearance.bake(faced_mesh(),{'frames':frames},tmp_path/'views.json',64)
    assert report['candidateViews'] == 10
    assert report['texturedTriangles'] == 1
    assert report['untexturedTriangles'] == 1
    assert report['candidateAreaCoverage'] == pytest.approx(report['surfaceAreaCoverage'])


def test_region_receipt_distinguishes_no_candidate_and_rejected():
    triangles = np.array([[[0,0,0],[.1,0,0],[0,.1,0]],
                          [[2,0,0],[2.1,0,0],[2,.1,0]]])
    rows = appearance.coverage_regions(triangles,np.array([.005,.005]),np.array([-1,-1]),
                                       np.array([False,True]))
    assert sum(r['noCandidateTriangles'] for r in rows) == 1
    assert sum(r['texelRejectedTriangles'] for r in rows) == 1
