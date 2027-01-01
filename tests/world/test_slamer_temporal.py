"""Ordered RGB flow, ambiguous returns and unsupported intervals."""
import json

import numpy as np
import pytest

pytest.importorskip('cv2')
from robotics.world_worker.slamer_geometry import Reconstruction
from robotics.world_worker.slamer_temporal import _review_pairs, check_temporal, write_contact_sheet


K = np.array([[320., 0, 159.5], [0, 320., 119.5], [0, 0, 1.]])


def walk():
    # Translate at fixed depth, turn back, and finish at the starting viewpoint.
    # The record is constructed from authored projections independently of flow.
    rng = np.random.default_rng(142)
    texture = rng.integers(0, 255, (240, 338, 3), dtype=np.uint8)
    uv = np.array([(x, y) for y in range(30, 220, 20) for x in range(40, 300, 20)], float)
    xyz = np.column_stack(((uv - K[:2, 2]) / 80, np.full(len(uv), 4.)))
    features = rng.normal(size=(len(uv), 128)).astype(np.float32)
    images, poses, observations, descriptors = [], {}, {}, {}
    for i, shift in enumerate([0, 3, 6, 9, 12, 15, 18, 15, 12, 9, 6, 3, 0]):
        images.append(texture[:, shift:shift+320])
        poses[i] = np.eye(4)
        poses[i][0, 3] = -shift / 80
        observations[i] = (np.arange(len(xyz)), uv - [shift, 0])
        descriptors[i] = features
    return images, Reconstruction(poses, xyz, np.empty((0, 3)), observations, descriptors,
                                  {'selectedFrames': len(images)})


def test_round_trip_tracks_and_supported_return_do_not_verify_scale_or_place():
    images, model = walk()
    report = check_temporal(iter(images), model, K)
    assert report['status'] == 'consistent'
    assert report['checkedPairs'] == report['adjacentPairs'] == 12
    assert all(p['p90ProjectableErrorPx'] < .2 for p in report['pairs'])
    assert report['revisits'] and report['revisits'][0]['status'] == 'consistent'
    assert report['placeIdentityVerified'] is report['metricVerified'] is False
    assert report['conflictingRevisits'] == report['conflictingPairs'] == 0
    json.dumps(report, allow_nan=False)


def test_repeated_appearance_with_displaced_map_is_flagged_across_gap():
    images, model = walk()
    # Duplicate the return landmarks and poses together. Neighboring transfers
    # are still exact, but the two reconstructions disagree across visits.
    count = len(model.points)
    model.points = np.vstack((model.points, model.points + [1, 0, 0]))
    del model.poses[6]
    for i in range(7, len(images)):
        model.poses[i][0, 3] -= 1.
        model.observations[i][0][:] += count
    report = check_temporal(images, model, K)
    assert report['status'] == 'conflicting'
    assert report['checkedPairs'] == 10 and report['conflictingPairs'] == 0
    assert report['conflictingRevisits'] > 0
    assert report['revisits'][0]['medianProjectableErrorPx'] == pytest.approx(80.)
    assert [p['frames'] for p in report['pairs'] if p['status'] == 'unregistered'] == [[5, 6], [6, 7]]


def test_behind_camera_and_shifted_target_disagree_with_rgb_tracks():
    images, model = walk()
    model.poses[3][2, 3] = -5.
    model.poses[5][1, 3] = .3
    report = check_temporal(images, model, K)
    assert report['status'] == 'conflicting'
    assert report['conflictingPairs'] == 2
    behind, shifted = report['pairs'][2], report['pairs'][4]
    assert behind['unprojectable'] == behind['tracks'] > 0
    assert behind['medianProjectableErrorPx'] is None
    assert shifted['medianProjectableErrorPx'] == pytest.approx(24., abs=.1)
    json.dumps(report, allow_nan=False)


def test_unsupported_intervals_are_kept_and_wrong_split_length_refused():
    images, model = walk()
    for index in range(2, 6):
        images[index] = np.zeros_like(images[index])
    report = check_temporal(images, model, K)
    assert report['status'] == 'insufficient-support'
    assert report['checkedPairs'] <= 8
    assert report['pairs'][2]['tracks'] == 0
    assert len(report['pairs']) == 12
    with pytest.raises(ValueError, match='mapping split'):
        check_temporal(images[:-1], model, K)


def test_sheet_shows_tracked_to_predicted_offsets_and_keeps_original_inputs(tmp_path):
    from PIL import Image

    images, model = walk()
    model.poses[5][1, 3] = .3  # 24 px vertical discrepancy in target view 5
    del model.poses[6]
    temporal = check_temporal(images, model, K)
    chosen = _review_pairs(temporal)
    assert len(chosen) == 4
    assert chosen[0]['frames'] == [4, 5]
    assert chosen[1]['status'] == 'unregistered'
    assert 'thumbnailCorrelation' in chosen[2]
    before = images[5].copy()
    out = tmp_path / 'review.jpg'
    write_contact_sheet(images, model, K, temporal, out)
    np.testing.assert_array_equal(images[5], before)
    with Image.open(out) as sheet:
        assert sheet.format == 'JPEG' and sheet.size == (1340, 1090)
        # A displaced target must show a long vertical amber line in its image.
        crop = np.asarray(sheet.crop((114, 170, 566, 510))).astype(float)
        amber = np.linalg.norm(crop - [255, 189, 71], axis=2) < 45
        assert amber.sum(axis=0).max() >= 20
    with pytest.raises(FileExistsError):
        write_contact_sheet(images, model, K, temporal, out)
    with pytest.raises(ValueError, match='mapping split'):
        write_contact_sheet(images[:-1], model, K, temporal, tmp_path / 'short.jpg')


def test_sheet_supports_single_unregistered_pair(tmp_path):
    from PIL import Image

    images, model = walk()
    model.poses.clear()
    model.diagnostics['selectedFrames'] = 2
    gray = [image[:, :, 0] for image in images[:2]]
    temporal = check_temporal(gray, model, K)
    out = tmp_path / 'unregistered.jpg'
    write_contact_sheet(gray, model, K, temporal, out)
    with Image.open(out) as sheet:
        assert sheet.size == (680, 610)
