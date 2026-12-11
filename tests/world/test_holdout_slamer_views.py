"""Held-out prepared images and disjoint pixel observations for the sparse mapper."""
import hashlib
import json

import numpy as np
from PIL import Image
import pytest

from robotics.world_worker import reconstruction_comparison as comparison
from robotics.world_worker import slamer_holdout as holdout

# Share the independent multidepth render used by the mapper's regression.
from test_slamer_geometry import K, rendered_walk


def test_unseen_image_and_unmatchable_image_both_remain_in_cli_report(tmp_path, rendered_walk, monkeypatch):
    pytest.importorskip('cv2')
    from robotics.world_worker import slamer_geometry
    photos = tmp_path / 'photos'
    photos.mkdir()
    for i, rgb in enumerate(rendered_walk[0]):
        Image.fromarray(rgb).save(photos / f'{i}.png')
    unrelated = np.random.default_rng(415).integers(0, 255, (480, 640, 3), dtype=np.uint8)
    Image.fromarray(unrelated).save(photos / '7.png')
    case = tmp_path / 'case'
    capture = comparison.prepare(out=case, photos=photos, frames=8)
    withheld = ['frame_0004.jpg', 'frame_0007.jpg']
    actual = []
    original = slamer_geometry.reconstruct

    def record_input(images, *args, **kwargs):
        frames = list(images)
        actual.extend(hashlib.sha256(rgb).digest() for rgb in frames)
        return original(frames, *args, **kwargs)

    monkeypatch.setattr(slamer_geometry, 'reconstruct', record_input)
    out = tmp_path / 'holdout.json'
    assert holdout.main(['--case', str(case), '--holdout', withheld[0], '--holdout', withheld[1],
                         '--intrinsics', '600', '600', '319.5', '239.5', '--out', str(out)]) == 1
    receipt = json.loads(out.read_text())
    train = [r['image'] for r in capture['frames'] if r['image'] not in withheld]
    expected = []
    for name in train:
        with Image.open(case / 'frames' / name) as image:
            expected.append(hashlib.sha256(np.asarray(image.convert('RGB'))).digest())
    assert actual == expected
    assert receipt['scoredViews'] == 1 and receipt['requestedViews'] == 2
    assert [row['image'] for row in receipt['mappingFrames']] == train
    assert receipt['nativeScaleBasis'] == 'arbitrary-units' and not receipt['metricVerified']
    supported, missing = receipt['heldoutViews']
    assert supported['status'] == 'scored'
    assert supported['score']['medianProjectableErrorPx'] < 2.
    assert supported['score']['fractionWithin3PxOfAllScoringMatches'] > .8
    assert missing['status'] == 'refused' and missing['score'] is None


def test_bad_scoring_observations_never_help_fit_pose():
    pytest.importorskip('cv2')
    rng = np.random.default_rng(45)
    points = rng.uniform([-1.5, -1.1, 3.5], [1.5, 1.1, 7.], (90, 3))
    ids = np.arange(len(points))
    uvw = points @ K.T
    uv = uvw[:, :2] / uvw[:, 2, None]
    before = holdout._score_pose(points, ids, uv, K, (640, 480))
    assert before['score']['fractionWithin3PxOfAllScoringMatches'] == 1
    fit = holdout._fit_mask(ids)
    uv[~fit, 0] += 15.
    after = holdout._score_pose(points, ids, uv, K, (640, 480))
    assert after['fitInliers'] == before['fitInliers'] == int(fit.sum())
    assert after['score']['medianProjectableErrorPx'] == pytest.approx(15., abs=.02)
    assert after['score']['fractionWithin3PxOfAllScoringMatches'] == 0
    points[~fit] *= -1.
    behind = holdout._score_pose(points, ids, uv, K, (640, 480))['score']
    assert behind['invalidOrBehind'] == int((~fit).sum())
    assert behind['medianProjectableErrorPx'] is None
    assert behind['fractionWithin3PxOfAllScoringMatches'] == 0


def test_relabelled_training_jpeg_cannot_be_held_out(tmp_path, rendered_walk):
    pytest.importorskip('cv2')
    photos = tmp_path / 'photos'
    photos.mkdir()
    for i in range(4):
        Image.fromarray(rendered_walk[0][i % 3]).save(photos / f'{i}.png')
    case = tmp_path / 'case'
    comparison.prepare(out=case, photos=photos, frames=4)
    with pytest.raises(ValueError, match='Duplicate prepared JPEG'):
        holdout.evaluate(case, ['frame_0003.jpg'], [600., 600., 319.5, 239.5])
