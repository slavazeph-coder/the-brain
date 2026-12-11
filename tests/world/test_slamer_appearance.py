"""Covariance, colours, scale bounds and ordinary Gaussian PLY interoperability."""
from hashlib import sha256

import numpy as np
import pytest
from scipy.spatial.transform import Rotation

from robotics.world_worker import slamer_appearance as appearance
from robotics.world_worker.splat_compact import SH_C0, read_gaussian_ply


def test_slanted_plane_uses_thin_normal_and_observed_colours(tmp_path):
    uv = np.linspace(-1, 1, 17)
    x, y = np.meshgrid(uv, uv)
    xyz = np.column_stack([x.ravel(), y.ravel(), (.5*x - .8*y + 2).ravel()])
    rgb = np.tile([20, 101, 234], (len(xyz), 1))
    path = tmp_path / 'appearance.ply'
    meta = appearance.fit_preview(path, xyz, rgb)
    assert meta['sha256'] == sha256(path.read_bytes()).hexdigest()
    assert meta['photometricallyTrained'] is False and meta['collisionGeometry'] is False
    data = read_gaussian_ply(path)
    cols = lambda keys: np.stack([data[k] for k in keys], axis=1)
    np.testing.assert_allclose(cols(['x','y','z']), xyz, atol=1e-6)
    np.testing.assert_allclose(255*(.5 + SH_C0*cols(['f_dc_0','f_dc_1','f_dc_2'])), rgb, atol=1e-4)
    widths = np.exp(cols(['scale_0','scale_1','scale_2']))
    assert np.max(widths[:,0]/widths[:,1]) < .3
    axes = Rotation.from_quat(cols(['rot_1','rot_2','rot_3','rot_0'])).as_matrix()
    normal = np.array([-.5,.8,1.])
    assert np.min(np.abs(axes[:,:,0] @ normal/np.linalg.norm(normal))) > .999
    assert np.all((widths > 0) & np.isfinite(widths))
    with pytest.raises(FileExistsError):
        appearance.fit_preview(path, xyz, rgb)


def test_outlier_footprint_is_capped_and_degenerate_cloud_is_refused(tmp_path):
    rng = np.random.default_rng(112)
    xyz = rng.normal(0,.05,(150,3))
    xyz[-1] = [10000,0,0]
    rgb = np.ones_like(xyz)*30
    path = tmp_path / 'fit.ply'
    appearance.fit_preview(path, xyz, rgb)
    data = read_gaussian_ply(path)
    assert np.exp(data['scale_2'][-1]) < .1
    for n in [1,20]:
        assert appearance.fit_preview(tmp_path/'empty.ply', np.zeros((n,3)), np.zeros((n,3))) is None
    assert not (tmp_path/'empty.ply').exists()
    with pytest.raises(ValueError):
        appearance.fit_preview(tmp_path/'bad.ply', xyz, rgb+300)


def test_repeated_landmark_keeps_its_colour_without_changing_the_fitted_footprint(tmp_path):
    xyz = np.random.default_rng(9).normal(0,.1,(20,3))
    original = tmp_path/'original.ply'
    appearance.fit_preview(original, xyz, np.zeros_like(xyz))
    expanded = tmp_path/'repeated.ply'
    rgb = np.zeros((21,3)); rgb[-1] = [255,0,0]
    appearance.fit_preview(expanded, np.vstack((xyz, xyz[0])), rgb)
    before, after = read_gaussian_ply(original), read_gaussian_ply(expanded)
    for key in ['scale_0','scale_1','scale_2','rot_0','rot_1','rot_2','rot_3']:
        np.testing.assert_array_equal(before[key], after[key][:-1])
        assert after[key][0] == after[key][-1]
    assert after['f_dc_0'][-1] > after['f_dc_0'][0]
