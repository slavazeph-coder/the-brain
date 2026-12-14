"""Five independent translated rasters exercise real tracking, including negative controls."""
import copy

import cv2
import numpy as np
import pytest

from robotics.world_worker import comparison_measurements, doorway_assembly, doorway_tracks, doorway_trial
from tests.world.test_doorway_assembly import fit, observed


def prepare(tmp_path, *, panel=False, blank=False):
    # Camera looking along -Z. A shift of 0.10 m moves this face by 12 pixels.
    (tmp_path / 'frames').mkdir()
    rng = np.random.default_rng(156)
    height, width = 400, 544
    raster = rng.integers(0, 256, (height, width + 48), dtype=np.uint8)
    if blank:
        raster[:] = 127
    elif not panel:
        raster[116:368, 229:364] = 127
    capture = {'schema': 'brainsnn.comparison-frames.v1', 'sources': [{'kind': 'video'}], 'frames': []}
    cameras = {'schema': comparison_measurements.CAMERA_SCHEMA, 'metricVerified': False,
               'coordinateFrame': 'slamer-v2-opencv-arbitrary', 'frames': []}
    for i in range(5):
        path = tmp_path / 'frames' / f'frame_{i:04d}.jpg'
        assert cv2.imwrite(str(path), raster[:, i*12:i*12+width])
        capture['frames'].append(doorway_tracks.rc.frame_record(path))
        cameras['frames'].append({
            'image': path.name, 'width': width, 'height': height,
            'camera': {'model': 'PINHOLE', 'pixelConvention': 'integer-centres',
                       'params': [480., 480., width/2, height/2]},
            'cam_from_world': [[1., 0., 0., -(.36 + i*.1)], [0., -1., 0., 1.40], [0., 0., -1., 4.075]],
        })
    capture['captureSha256'] = comparison_measurements._sha(capture)
    cameras['captureSha256'] = capture['captureSha256']
    return capture, cameras


def recover(case, capture, cameras):
    return doorway_tracks.recover(case, capture, cameras, np.eye(4)[:3], observed()[1])


@pytest.mark.parametrize('panel', [False, True])
def test_end_to_end_pinhole_video_tracks_and_conflicting_panel(tmp_path, panel):
    capture, cameras = prepare(tmp_path, panel=panel)
    tracks, evidence = recover(tmp_path, capture, cameras)
    assert tracks.shape == (evidence['acceptedTracks'], 14)
    assert len(tracks) > 500 and np.all(tracks[:, 0] == 0)
    assert abs(np.median(tracks[:, 3]) - .075) < .005
    assert not evidence['usesHeldOutReadingsForDimensions'] and not evidence['metricVerified']
    faces, marks, walls = observed()
    # Remove the header so the original fit always abstains. Include the whole
    # aperture in the new observations, with and without a textured panel.
    partial = faces[faces[:, 1] <= 2.10]
    assert fit(partial, marks, walls)['status'] == 'incomplete-wall-surface-support'
    result = fit(np.vstack([partial, tracks[:, 1:4]]), marks, walls)
    if panel:
        assert result['status'] == 'conflicting-opening-face-returns'
        assert result['coverage']['interiorFace']['points'] > 50
        assert any('obstruction' in text for text in doorway_assembly._recapture(result))
    else:
        assert result['status'] == 'review-candidate'
        assert result['coverage']['interiorFace']['points'] == 0


@pytest.mark.parametrize('condition', ['blank', 'pose-gap', 'zero-baseline', 'altered-file', 'other-receipt'])
def test_cannot_fill_absent_or_invalid_views(tmp_path, condition):
    capture, cameras = prepare(tmp_path, blank=condition == 'blank')
    if condition == 'pose-gap':
        cameras['frames'].pop(2)
    elif condition == 'zero-baseline':
        cameras['frames'][4]['cam_from_world'] = cameras['frames'][0]['cam_from_world']
    elif condition == 'altered-file':
        (tmp_path / 'frames' / capture['frames'][2]['image']).write_bytes(b'changed')
        with pytest.raises(ValueError, match='frame bytes'):
            recover(tmp_path, capture, cameras)
        return
    elif condition == 'other-receipt':
        cameras['captureSha256'] = '9' * 64
        with pytest.raises(ValueError, match='bound'):
            recover(tmp_path, capture, cameras)
        return
    tracks, evidence = recover(tmp_path, capture, cameras)
    assert not len(tracks) and evidence['acceptedTracks'] == 0


def test_one_inconsistent_middle_view_vetoes_an_otherwise_consistent_track(tmp_path):
    capture, cameras = prepare(tmp_path)
    projections, centres = doorway_tracks._cameras(cameras, capture, np.eye(4)[:3])
    ordered = list(projections.values())
    pixels = np.array([[[296. - i*12, 200.]] for i in range(5)])
    xyz = doorway_tracks._triangulate(pixels, ordered, centres[0], centres[4])
    assert xyz[0, :3] == pytest.approx([.56, 1.4, .075])
    pixels[2, 0, 1] += 1.
    assert not len(doorway_tracks._triangulate(pixels, ordered, centres[0], centres[4]))


def test_subcentimetre_negative_is_never_deduplicated_away():
    faces, marks, walls = observed()
    # Same cm voxel, one just outside and one inside the face test. Place
    # both beyond the rear slab threshold, so the face test is decisive.
    pair = np.array([[.049, 1., .11], [.051, 1., .11]])
    assert fit(np.vstack([faces, pair]), marks, walls)['status'] == 'conflicting-opening-face-returns'


def test_pair_abstains_on_missing_conflicting_or_reused_views():
    a = {'sourceVideoSha256': 'a'*64, 'status': 'review-candidate', 'syntheticFixture': True,
         'widthMeters': 1., 'heightMeters': 2.}
    b = {**a, 'sourceVideoSha256': 'b'*64, 'widthMeters': .99}
    reports = {'forward': a, 'reverse': b}
    pair = doorway_trial._opening_pair(copy.deepcopy(reports))
    assert pair['status'] == 'needs-operator-review'
    assert not pair['routeApproved'] and not pair['metricVerified'] and not pair['physicalRobotValidated']
    b['heightMeters'] += .04
    assert doorway_trial._opening_pair(reports)['status'] == 'inconsistent-dimensions'
    for other in (a, {**b, 'status': 'incomplete-wall-surface-support'}, {**b, 'syntheticFixture': False}):
        assert doorway_trial._opening_pair({'forward': a, 'reverse': other})['status'] == 'insufficient-evidence'
    assert doorway_trial._opening_pair({'forward': a})['status'] == 'insufficient-evidence'


def test_trial_keeps_refused_take_and_rejects_changed_plan(tmp_path, monkeypatch):
    from robotics.world_worker import camera_scene

    rc = doorway_trial.rc
    runs = tmp_path / 'runs'
    runs.mkdir()
    plan = {'mode': 'slamer-bim-route', 'openingKey': 'entrance',
            'takes': {key: {'sourceVideoSha256': letter * 64} for key, letter in zip(doorway_trial.TAKES, 'ab')},
            'worksheetSha256': {key + '/control': 'd'*64 for key in doorway_trial.TAKES}}
    rc.write_json(runs / 'plan.json', plan)
    for key in doorway_trial.TAKES:
        arm = runs / key / 'control'
        arm.mkdir(parents=True)
        rc.write_json(arm / 'run.json', {'annotationSha256': 'd'*64,
                                         'runs': [{'engine': 'slamer-v2', 'status': 'completed'}]})
        rc.write_json(arm / 'trial-arm.json', {'planSha256': rc.sha(runs / 'plan.json'),
                                               'runSha256': rc.sha(arm / 'run.json')})

    def compile_arm(case, arm, engine, target, *, review, floor_support):
        target.mkdir()
        rc.write_json(target / 'build.json', {'reviewSupplied': False})

    def auxiliary_review(case, run, target, out, opening):
        assert opening == 'entrance'
        assert out == target / 'opening-review'
        key = run.parent.name
        return {**plan['takes'][key], 'status': 'review-candidate' if key == 'forward' else 'abstained'}

    monkeypatch.setattr(camera_scene, 'build', compile_arm)
    monkeypatch.setattr(doorway_assembly, 'automatic_review', auxiliary_review)
    out = tmp_path / 'builds'
    doorway_trial.compile_arms(tmp_path, runs, out)
    pair = rc.read_json(out / 'opening-review.json')
    assert pair['status'] == 'insufficient-evidence' and pair['takes']['reverse']['status'] == 'abstained'
    assert not pair['routeApproved'] and len(list(out.rglob('build.json'))) == 2
    rc.write_json(runs / 'plan.json', {**plan, 'openingKey': 'another'})
    with pytest.raises(ValueError, match='predeclared plan'):
        doorway_trial.compile_arms(tmp_path, runs, tmp_path / 'stale')
    assert not (tmp_path / 'stale').exists()
