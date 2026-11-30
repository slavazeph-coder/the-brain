"""Doorway suggestions must fit a single measured-coordinate host before review."""
import copy

import numpy as np
import pytest

from robotics.world_worker import bim_review, doorway_proposal as dp
from tests.world.test_camera_scene import arm
from tests.world.test_comparison_measurements import receipt

rc = dp.rc


def captures():
    capture = receipt()
    points = np.array([[-.5, 0, 5], [.5, 0, 5], [-.5, 1, 5], [-.5, -.9, 5], [-1, 0, 5], [1, 0, 5]])
    names = ['left', 'right', 'floor', 'soffit', 'a', 'b']
    marks = {name: [] for name in names}
    frames = []
    for frame, cx in zip(capture['frames'], (-.7, 0, .8)):
        image = frame['image']
        frames.append({'image': image, 'width': 800, 'height': 600,
                       'camera': {'model': 'PINHOLE', 'params': [500., 500., 400., 300.], 'pixelConvention':'integer-centres'},
                       'cam_from_world': np.c_[np.eye(3), [-cx, 0, 0]].tolist()})
        for p, name in zip(points, names):
            xy = (p[:2] - [cx, 0]) / p[2] * 500 + [400, 300]
            marks[name].append({'image': image, 'xy': xy.tolist()})
    readings = [('check_1', names[:2], 1.1), ('check_2', names[2:4], 2.18), ('anchor', names[4:], 2.)]
    annot = {'schema': dp.meas.ANNOTATION_SCHEMA, 'captureSha256': capture['captureSha256'],
             'landmarks': [{'id': key, 'observations': observations} for key, observations in marks.items()],
             'spans': [{'id': key, 'landmarks': pair, 'label': key, 'distanceMeters': reading,
                        'role': 'calibration' if key == 'anchor' else 'held-out', 'uncertaintyMeters': .002,
                        'measuredOn': '2026-11-27', 'method': 'synthetic', 'instrument': 'fixture'}
                       for key, pair, reading in readings], 'referenceBasis': 'synthetic-fixture'}
    cameras = {'schema': dp.meas.CAMERA_SCHEMA, 'coordinateFrame': 'authored', 'metricVerified': False, 'frames': frames}
    cloud = {'fromSource': [[1., 0, 0, 0], [0, -1., 0, 1.], [0, 0, -1., 5.]]}
    return cameras, annot, capture, cloud


def wall(name='wall_1', x=0., length=4., z=0., yaw=0.):
    return {'name': name, 'centre': [x, 1.5, z], 'size': [length, 3., .1], 'yaw_degrees': yaw}


def jambs():
    return np.array([[-.5, 1., 0.], [.5, 1., 0.], [-.5, 0., 0.], [-.5, 1.9, 0.]])


def test_reading_independent_reconstruction_and_review_gate():
    cam, marks, capture, cloud = captures()
    points, diagnostics = dp.observed_points(cam, marks, capture, cloud)
    assert all(row['observationsUsed'] == 3 for row in diagnostics.values())
    a = dp.match_host(points, [wall()], 0., 'entry')
    assert a['status'] == 'needs-operator-review'
    c = a['candidate']
    assert c['widthMeters'] == pytest.approx(1.) and c['heightMeters'] == pytest.approx(1.9)
    assert c['offsetMeters'] == pytest.approx(1.5)
    assert not c['reviewed']
    with pytest.raises(ValueError, match='operator review'):
        bim_review._shape({'schema':bim_review.SCHEMA, 'cloudPointsSha256':'a'*64, 'openings':[c]})
    for s in marks['spans'][:2]:
        s['distanceMeters'] += 2
    assert (dp.observed_points(cam, marks, capture, cloud)[0] == points).all()
    cam['frames'] = cam['frames'][:1]
    missing, why = dp.observed_points(cam, marks, capture, cloud)
    assert missing is None and 'unavailable' in why['left']
    assert dp.match_host(missing, [wall()], 0., 'entry')['status'] == 'insufficient-landmarks'


@pytest.mark.parametrize('walls,status', [
    ([], 'no-containing-host'), ([wall(z=.5)], 'no-containing-host'),
    ([wall(), wall('second',z=.01)], 'ambiguous-host'),
    ([wall(x=-1.25,length=1.5), wall('other',x=1.25,length=1.5)], 'split-host'),
])
def test_host_abstentions_publish_no_opening(walls, status):
    result = dp.match_host(jambs(), walls, 0., 'entry')
    assert result['status'] == status
    assert 'candidate' not in result and 'widthMeters' not in result


def test_rotated_host_and_incompatible_height_axis():
    points = jambs()
    angle = np.radians(30.)
    c, s = np.cos(angle), np.sin(angle)
    rotated = points @ [[c, 0, s], [0, 1, 0], [-s, 0, c]]
    result = dp.match_host(rotated, [wall(yaw=30)], 0., 'entry')
    assert result['candidate']['widthMeters'] == pytest.approx(1.)
    rotated[-1, 0] += .15
    assert dp.match_host(rotated, [wall(yaw=30)], 0., 'entry')['status'] == 'landmarks-off-axis'
    points[2:, 0] += 4
    assert dp.match_host(points, [wall()], 0., 'entry')['status'] == 'no-containing-host'


def test_rotated_host_surface_returns_veto_open_passage_without_exposing_dimensions():
    c, s = np.cos(np.pi/4), np.sin(np.pi/4)
    rotation = np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])
    match = dp.match_host(jambs() @ rotation, [wall(yaw=45)], 0., 'entry')
    points = np.array([[0, 1.0, .16], [-.49, 1.1, 0], [0, .04, 0]]) @ rotation
    cloud = {'points': [p.tolist() + [1, 1, 1] for p in points]}
    assert dp.check_interior(match, cloud)['status'] == 'needs-operator-review'
    cloud['points'].append([0., 1.1, 0., 1, 1, 1])
    veto = dp.check_interior(match, cloud)
    assert veto['status'] == 'conflicting-aperture-returns' and 'candidate' not in veto
    assert veto['interiorEvidence']['sourcePointsInside'] == 1


def test_confirm_recomputes_and_rejects_unreviewed_changed_or_unavailable(tmp_path, monkeypatch):
    current = {'openingKey':'entry', 'status':'needs-operator-review', 'source':{'pointsSha256':'a'*64},
               'candidate':dp.match_host(jambs(), [wall()], 0., 'entry')['candidate']}
    cloud = {'coordinateFrame': 'right-handed-y-up', 'units': 'm', 'points': [[0, 0, 0, 1, 1, 1]]}
    from robotics.world_worker.measurement_check import points_sha256
    current['source']['pointsSha256'] = points_sha256(cloud)
    rc.write_json(tmp_path/'arena-cloud.json', cloud)
    monkeypatch.setattr(dp, 'propose', lambda *args: current)
    with pytest.raises(ValueError, match='Explicit operator review'):
        dp.confirm(None, None, tmp_path, current)
    changed = copy.deepcopy(current)
    changed['candidate']['widthMeters'] = 2.9
    with pytest.raises(ValueError, match='stale'):
        dp.confirm(None, None, tmp_path, changed, reviewed=True)
    output = dp.confirm(None, None, tmp_path, current, reviewed=True)
    assert output['openings'][0]['reviewed'] is True and current['candidate']['reviewed'] is False
    current['status'] = 'split-host'
    with pytest.raises(ValueError, match='lacks a unique'):
        dp.confirm(None, None, tmp_path, current, reviewed=True)


def test_stale_source_and_calibrated_cloud_fail_before_matching(arm, tmp_path):
    case, run = arm
    cloud, manifest = dp.camera_scene.calibrated_cloud(case, run, 'colmap')
    build = tmp_path / 'bundle'
    (build / 'scene').mkdir(parents=True)
    rc.write_json(build/'scene/scene.json', {'scale':cloud['scale'], 'units':'m', 'cloudPointsSha256':manifest['pointsSha256']})
    rc.write_json(build/'arena-cloud.json', cloud)
    manifest.update(runSha256=rc.sha(run/'run.json'), cloudSha256=rc.sha(build/'arena-cloud.json'),
                    sceneSha256=rc.sha(build/'scene/scene.json'), reviewSupplied=False)
    rc.write_json(build/'build.json', manifest)
    with (build/'scene/scene.json').open('a') as stream:
        stream.write(' ')
    with pytest.raises(ValueError, match='Build receipt differs'):
        dp.propose(case, run, build)
    manifest['sceneSha256'] = rc.sha(build/'scene/scene.json')
    cloud['fromSource'][0][3] += 2.
    rc.write_json(build/'arena-cloud.json', cloud)
    manifest['cloudSha256'] = rc.sha(build/'arena-cloud.json')
    rc.write_json(build/'build.json', manifest)
    with pytest.raises(ValueError, match='cloud reconstructed'):
        dp.propose(case, run, build)


def test_subcentimetre_grounded_sill_snap_keeps_the_observed_soffit():
    points = jambs()
    points[2, 1] = -.004
    result = dp.match_host(points, [wall()], 0., 'entry')
    assert result['sillFit']['observedY'] == pytest.approx(-.004)
    assert result['sillFit']['appliedOffsetMeters'] == pytest.approx(.004)
    assert result['candidate']['sillMeters'] == 0
    assert result['candidate']['heightMeters'] == pytest.approx(1.9)
    for observed, floor in [(-.04, 0.), (-.004, .035)]:
        points[2, 1] = observed
        rejection = dp.match_host(points, [wall()], floor, 'entry')
        assert rejection['status'] == 'unsupported-sill-offset'
        assert rejection['rejectedSills'][0]['requiredOffsetMeters'] == pytest.approx(-observed)
        assert 'candidate' not in rejection
