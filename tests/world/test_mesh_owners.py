"""Native GLB ownership, exclusion and publication tests on authored captures."""
import hashlib
import json
import shutil

import numpy as np
from PIL import Image
import pytest

trimesh = pytest.importorskip('trimesh')
pytest.importorskip('embreex')
from robotics.world_worker import camera_frames as cf, mesh_appearance, mesh_views, mesh_owners
from robotics.world_worker import registered_mesh_job


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def descriptor(path):
    return {'path': path.name, 'sha256': digest(path)}


def fixture(root):
    scene = trimesh.Scene()
    for i, (x, key) in enumerate([(-1.2, 'west'), (-.4, 'east'), (.4, 'table'), (1.2, None)]):
        z = 2
        face = trimesh.Trimesh(vertices=[[x-.32, -.6, z], [x+.32, -.6, z], [x, .6, z]],
                               faces=[[0, 1, 2]], process=False)
        scene.add_geometry(face, node_name=f'instance-{i}', metadata={
            'componentId': key or 'unknown', 'face': '+z' if i < 2 else 'surface',
            'provenance': 'unknown' if key is None else 'design-preview'})
    path = root/'source.glb'
    scene.export(path)
    photo = root/'photo.png'
    Image.new('RGB', (256, 256), (244, 80, 50)).save(photo)
    frame = {'id': 'one', 'width': 256, 'height': 256, 'fx': 150, 'fy': 150, 'cx': 127.5, 'cy': 127.5,
             'worldFromCamera': np.eye(4).tolist(), 'rgb': descriptor(photo)}
    views = {'schema': mesh_views.VIEW_SCHEMA, 'sourceGlbSha256': digest(path),
             'poseSource': 'authored', 'scaleBasis': 'authored', 'syntheticFixture': True,
             **mesh_views.CONVENTIONS, 'frames': [frame]}
    return path, views


def test_shared_texture_preserves_per_triangle_ids_and_unknowns(tmp_path):
    mesh, views = fixture(tmp_path)
    ledger = tmp_path/'views.json'
    ledger.write_text(json.dumps(views))
    out = tmp_path/'appearance'
    report = mesh_appearance.write_bundle(mesh, ledger, out, 128)
    owners = json.loads((out/'owners.json').read_bytes())
    assert report['ownersSha256'] == digest(out/'owners.json')
    assert owners['sourceGlbSha256'] == digest(mesh)
    assert owners['texturedGlbSha256'] == digest(out/'textured.glb')
    assert owners['metricAccuracyValidated'] is owners['physicalRobotValidated'] is False
    part, = owners['parts']
    assert (part['mesh'], part['primitive'], part['geometry'], part['textured']) == (0, 0, 'photo-0', True)
    scene = trimesh.load_scene(out/'textured.glb', process=False)
    expected = [('west', '+z'), ('east', '+z'), ('table', 'surface'), (None, None)]
    actual = []
    for triangle, row in zip(scene.geometry['photo-0'].triangles, part['sourceFaces'], strict=True):
        actual.append((triangle[:, 0].mean(), (owners['componentByFace'][row], owners['sideByFace'][row])))
    assert [value for _, value in sorted(actual)] == expected


def test_repeated_and_reordered_rows_refuse_publication(tmp_path):
    mesh, views = fixture(tmp_path)
    owner = mesh_owners.SourceFaces()
    tris, source = mesh_views.load_mesh(mesh, on_geometry=owner.collect)
    model = trimesh.Trimesh(vertices=tris.reshape(-1, 3), faces=np.arange(12).reshape(-1, 3), process=False)
    groups = {}
    glb, _ = mesh_appearance.bake(model, views, tmp_path/'views.json', 128, emitted=groups)
    with pytest.raises(ValueError, match='order'):
        owner.bind(source['sha256'], tris, glb, {'photo-0': groups['photo-0'][::-1]})
    with pytest.raises(ValueError, match='Repeated'):
        owner.bind(source['sha256'], tris, glb, {'photo-0': [0, 1, 1, 2]})


def test_binary_exclusion_retries_other_camera_without_foreground_leakage(tmp_path):
    _, views = fixture(tmp_path)
    mask = tmp_path/'mask.png'
    excluded = np.zeros((256, 256), dtype=np.uint8)
    excluded[:, :128] = 255
    Image.fromarray(excluded).save(mask)
    # RGB under excluded pixels has a unique blue sentinel.
    photo = tmp_path/'photo.png'
    raster = np.asarray(Image.open(photo)).copy()
    raster[:, :128] = [0, 0, 255]
    Image.fromarray(raster).save(photo)
    first = views['frames'][0]
    first.update(rgb=descriptor(photo), excludeMask=descriptor(mask))
    second = tmp_path/'second.png'
    Image.new('RGB', (256, 256), (30, 210, 80)).save(second)
    views['frames'].append({**first, 'id': 'two', 'rgb': descriptor(second)})
    del views['frames'][1]['excludeMask']
    ledger = tmp_path/'views.json'
    ledger.write_text(json.dumps(views))
    out = tmp_path/'bundle'
    result = mesh_appearance.write_bundle(tmp_path/'source.glb', ledger, out, 64)
    assert result['recoveredTriangles'] == 2
    assert result['usedViews'][0]['excludeMaskSha256'] == digest(mask)
    scene = trimesh.load_scene(out/'textured.glb', process=False)
    texture = np.asarray(scene.geometry['photo-0'].visual.material.baseColorTexture)
    assert texture[:, :, 2].max() <= 100
    assert len(scene.geometry['photo-1'].faces) == 2
    assert 'excludeMask' not in (out/'mesh-camera-views.json').read_text()


@pytest.mark.parametrize('defect', ['sha', 'size', 'gray', 'missing-rgb'])
def test_bad_mask_fails_closed(tmp_path, defect):
    mesh, views = fixture(tmp_path)
    mask = tmp_path/'mask.png'
    Image.new('L', (32, 32) if defect == 'size' else (256, 256), 128 if defect == 'gray' else 0).save(mask)
    first = views['frames'][0]
    first['excludeMask'] = descriptor(mask)
    if defect == 'sha':
        first['excludeMask']['sha256'] = '0' * 64
    if defect == 'missing-rgb':
        del first['rgb']
    ledger = tmp_path/'views.json'
    ledger.write_text(json.dumps(views))
    with pytest.raises(ValueError, match='mask|SHA-256'):
        mesh_appearance.write_bundle(mesh, ledger, tmp_path/'bundle', 64)
    assert not (tmp_path/'bundle').exists()


def room_job(root):
    # The native bridge requires actual retained camera ledgers and ordered RGB source points.
    job, out = root/'job', root/'published'
    (job/'output').mkdir(parents=True)
    (job/'images').mkdir()
    out.mkdir()
    source = {'name': 'authored.mp4', 'kind': 'video', 'sha256': 'a'*64}
    record = job/'output/reconstruction.json'
    record.write_text(json.dumps({'sources': [source], 'syntheticFixture': True}))
    points = [[x/8, 0, z/8, 100, 90, 80] for z in range(-24, 25) for x in range(-16, 17)]
    for y in range(1, 22):
        points.extend([[x/8, y/8, z, 120, 140, 150] for z in (-3, 3) for x in range(-16, 17)])
        points.extend([[x, y/8, z/8, 120, 140, 150] for x in (-2, 2) for z in range(-24, 25)])
    ply = job/'output/preview.ply'
    ply.write_text(f'ply\nformat ascii 1.0\nelement vertex {len(points)}\nproperty float x\nproperty float y\n'
                   'property float z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n'
                   + ''.join(' '.join(map(str, row))+'\n' for row in points))
    handoff = root/'handoff.json'
    handoff.write_text(json.dumps(dict(version=1, kind='colmap-sparse-point-cloud', units='m',
        coordinateFrame='right-handed-y-up', sourceFrame='colmap', source='preview.ply', points=points,
        fromSource=np.eye(4)[:3].tolist(), floorEstimate={'y': 0, 'units': 'm'},
        scale=dict(source='user-measured', metresPerUnit=1, selfReported=True, verified=False))))
    frames = []
    for i, pose in enumerate(([[1,0,0,0],[0,-1,0,1.3],[0,0,-1,0]],
                              [[-1,0,0,0],[0,-1,0,1.3],[0,0,1,0]],
                              [[1,0,0,0],[0,0,1,0],[0,-1,0,1.3]])):
        path = job/f'images/{i}.png'
        Image.new('RGB', (320, 240), (120, 100+i, 80)).save(path)
        img = cf.file_record(job, path, width=320, height=240)
        cam = dict(model='PINHOLE', params=[50, 50, 160, 120], pixelConvention='colmap-half-pixel')
        frames.append(dict(frame_id=cf.frame_id(source['sha256'],img['sha256'],cam,pose), image=img,
            origin=dict(sourceIndex=0, sourceWidth=None, sourceHeight=None, exifOrientation=None,
                        sourceToFramePixelCenter=None), timestamp=None, camera=cam, cam_from_world=pose))
    cf.write(job, dict(schema=cf.SCHEMA, sources=[source], reconstruction=cf.file_record(job, record),
        clouds=[cf.file_record(job, ply, coordinate_frame='colmap')], frames=frames, metric_verified=False))
    return dict(schema='brainsnn.adapter.v1', inputs=[dict(kind='cloud', path=str(handoff))],
                source=dict(job='b'*32, engine='colmap-sparse', path=str(job)), output_dir=str(out))


@pytest.mark.skipif(not shutil.which('blender'), reason='Native compiler needs local Blender')
def test_native_camera_job_retains_compiler_ids_in_published_bake(tmp_path):
    receipt = registered_mesh_job.run(room_job(tmp_path), blender='blender', room_surfaces=True)
    folder = tmp_path/'published'
    owners = json.loads((folder/'owners.json').read_bytes())
    design = json.loads((folder/'room-input.json').read_bytes())
    appearance = json.loads((folder/'appearance.json').read_bytes())
    assert receipt['visualGlbSha256'] == owners['texturedGlbSha256'] == digest(folder/'textured.glb')
    assert appearance['ownersSha256'] == digest(folder/'owners.json')
    assert owners['cloudPointsSha256'] == design['binding']['sourceSha256']
    assert appearance['syntheticFixture'] and not receipt['metricVerified']
    assert 'no-photo-coverage' in [p['geometry'] for p in owners['parts']]
    rows = [i for part in owners['parts'] if part['textured'] for i in part['sourceFaces']]
    assignments = {(owners['componentByFace'][i], owners['sideByFace'][i]) for i in rows}
    floor = next(o for o in design['scene']['objects'] if o['name'] == 'floor_observed')
    assert (floor['componentId'], 'top') in assignments
    assert {face for _, face in assignments} >= {'top', '-z', '+z'}
    for wall in design['scene']['walls']:
        sides = [face for owner, face in zip(owners['componentByFace'], owners['sideByFace'])
                 if owner == wall['componentId']]
        assert sorted(sides) == sorted(['+x', '-x', '+y', '-y', '+z', '-z'] * 2)
    assert len(design['scene']['walls']) == 4
