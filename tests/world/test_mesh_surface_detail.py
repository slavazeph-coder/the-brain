"""Fixture with a measured depth step, distinct viewpoints, and an unused test camera."""
from io import BytesIO
import hashlib
from pathlib import Path
import sys

import numpy as np
from PIL import Image
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2]/'scripts/world-mesh-fusion'))
import fuse_rgbd
import redwood_check
import surface_detail


def stepped_plane(camera_x):
    width, height = 96, 64
    fx = fy = 130.
    cx, cy = (width-1)/2, (height-1)/2
    y, x = np.indices((height, width))
    # A 17 cm-wide vertical object centred in front of a wall, with 30 cm separation.
    front = np.abs(camera_x + (x-cx) * 1.7 / fx) < .085
    depth = np.where(front, 1.7, 2.)
    rgb = np.zeros((height, width, 3), np.uint8)
    rgb[front], rgb[~front] = [40, 80, 150], [200, 60, 20]
    pose = np.diag([1., -1., -1., 1.])
    pose[0, 3] = camera_x
    return depth, (fx, fy, cx, cy), pose, rgb


def test_sampling_refinement_fits_limits_and_never_upsamples_coarse_rasters():
    span = np.array([2., 2., 2.])
    voxel, record = surface_detail.select_voxel(.04, [.08, .09], span, 8, 4096)
    assert voxel == .04 and record['selectionReason'] == 'source-pixel-spacing'
    span = np.array([3., 3., 3.])
    voxel, record = surface_detail.select_voxel(.04, [.01, .01], span, 8, 4096)
    assert .02 < voxel <= .04 and record['selectionReason'] == 'block-budget'
    assert surface_detail.block_bound(span, voxel, 8) <= 4096


def test_detail_reprojects_original_pixels_and_preserves_depth_edge(tmp_path):
    pytest.importorskip('open3d')
    cameras, rows = [], []
    for i, x in enumerate((-.09, 0., .09)):
        z, k, pose, rgb = stepped_plane(x)
        jpeg = BytesIO()
        Image.fromarray(rgb).save(jpeg, format='JPEG')
        rows.append((jpeg.getvalue(), rgb))
        cameras.append((i, z, k, pose))
    result = {}
    for detail, dirname in [(False, 'default'), (True, 'detail')]:
        result[dirname] = fuse_rgbd.integrate(cameras, rows, tmp_path/dirname, .055, 5., 'sensor-reported',
            'Authored test coordinates', {}, {'syntheticFixture': True}, surface_detail=detail)
    assert 'surfaceDetail' not in result['default'] and not (tmp_path/'default/observed-points.ply').exists()
    record = result['detail']['surfaceDetail']
    assert record['effectiveVoxelMeters'] == .0275
    cloud = record['pointCloud']
    data = (tmp_path/'detail'/cloud['file']).read_bytes()
    assert cloud['sha256'] == hashlib.sha256(data).hexdigest() and cloud['bytes'] == len(data)
    p = np.frombuffer(data.split(b'end_header\n', 1)[1], dtype=surface_detail.POINT_TYPE)
    assert len(p) == cloud['points'] <= min(cloud['sourcePixels'], surface_detail.MAX_POINTS)
    assert cloud['sourceFrameIds'] == ['frame-0', 'frame-1', 'frame-2']
    for i, z, k, pose in cameras:
        sample = p[p['source_view'] == i]
        x, y = sample['source_x'].astype(int), sample['source_y'].astype(int)
        assert len(sample)
        d = z[y, x]
        fx, fy, cx, cy = k
        world = np.column_stack(((x-cx)*d/fx, (y-cy)*d/fy, d)) @ pose[:3,:3].T + pose[:3,3]
        np.testing.assert_allclose(world, np.column_stack([sample[a] for a in ('x','y','z')]), atol=2e-7)
        np.testing.assert_array_equal(rows[i][1][y, x], np.column_stack([sample[a] for a in ('red','green','blue')]))
    truth, k, pose, _ = stepped_plane(.043)
    camera = {'camera': dict(zip(('fx','fy','cx','cy'), k)), 'width': truth.shape[1], 'height': truth.shape[0]}
    predicted = [redwood_check.render_depth(tmp_path/mode/'fused.glb', camera, pose) for mode in ('default', 'detail')]
    stats = redwood_check.compare_surfaces(*predicted, truth)
    assert stats['detail']['comparedPixels'] >= stats['default']['comparedPixels']
    assert stats['commonEdgePixels']['detail']['comparedPixels'] > 0
    # Typical edge depth improves, although an individual foreground/background swap can still span 30 cm.
    edge = stats['commonEdgePixels']
    assert edge['detail']['medianAbsoluteErrorMeters'] < edge['default']['medianAbsoluteErrorMeters']
    common = stats['commonPixels']
    assert common['detail']['p95AbsoluteErrorMeters'] < common['default']['p95AbsoluteErrorMeters']
    assert result['detail']['triangles'] > result['default']['triangles']


def test_coarsening_point_output_preserves_sample_identity_and_model_basis(tmp_path, monkeypatch):
    # Two depth observations fall into the same coarse voxel. Keep the nearer original sample.
    monkeypatch.setattr(surface_detail, 'MAX_POINTS', 2)
    coords = np.array([[0.01, .1, .1], [.13, .1, .1], [.21, .1, .1]])
    colors = np.array([[1,2,3], [4,5,6], [7,8,9]], np.uint8)
    pixels = np.array([[0,0,0], [0,1,0], [0,2,0]], np.uint8)
    dest = tmp_path/'observed.ply'
    report = surface_detail.observed_cloud(dest, [(coords, colors, pixels)], .1, ['camera-17'],
                                           'reconstruction-anchored-model-estimated')
    assert report['points'] == 2 and report['cellMeters'] == .2 and report['sourcePixels'] == 3
    assert report['depthBasis'] == 'model-estimated'
    rows = np.frombuffer(dest.read_bytes().split(b'end_header\n', 1)[1], dtype=surface_detail.POINT_TYPE)
    np.testing.assert_array_equal(rows['source_x'], [1, 2])
    np.testing.assert_allclose(rows['x'], coords[1:,0])
