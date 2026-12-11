"""Authored focal geometry and end-to-end refusal for a degenerate capture."""
import numpy as np
import pytest

cv2 = pytest.importorskip('cv2')

from robotics.world_worker import reconstruction_comparison as rc, slamer_focal
from tests.world.test_reconstruction_comparison import prepared


@pytest.mark.parametrize('focal', [340., 550., 870.])
def test_oblique_pairs_recover_focal_without_3d_points(focal):
    K = np.array([[focal, 0, 319.5], [0, focal, 239.5], [0, 0, 1]])
    inverse = np.linalg.inv(K)
    rotation = cv2.Rodrigues(np.array([.09, -.21, .015]))[0]
    translation_cross = np.array([[0., -.2, .12], [.2, 0., -.6], [-.12, .6, 0.]])
    F = inverse.T @ translation_cross @ rotation @ inverse
    assert slamer_focal._focal(F, 640, 480) == pytest.approx(focal, rel=.015)
    # A purely translated stereo pair is compatible with many shared focal lengths.
    assert slamer_focal._focal(inverse.T @ translation_cross @ inverse, 640, 480) is None


def test_planar_views_and_flat_capture_refuse_and_retain_frame_evidence(tmp_path):
    rng = np.random.default_rng(61)
    surface = rng.integers(0, 255, (350, 500), dtype=np.uint8)
    views = [surface[i:320+i, 2*i:480+2*i] for i in range(7)]
    assert slamer_focal.estimate(views)['focalPixels'] is None
    case, receipt = prepared(tmp_path)
    out = tmp_path / 'run'
    report = rc.execute(case=case, out=out, engines=['slamer-v2'], slamer_estimate_focal=True)
    row = report['runs'][0]
    assert row['status'] == 'failed'
    source = out / 'slamer-v2' / row['tracking']['name']
    assert row['tracking']['sha256'] == rc.sha(source)
    status = rc.read_json(source)
    assert status['captureSha256'] == receipt['captureSha256']
    assert status['tracking']['status'] == 'intrinsics-unobservable'
    assert all(frame['registered'] is False for frame in status['inputs'])
    assert not (out / 'slamer-v2/cameras.json').exists()
