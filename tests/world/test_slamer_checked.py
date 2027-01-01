"""Exercise checked mapping on unposed RGB inputs, including deliberate refusals."""
import numpy as np
from PIL import Image
import pytest

from robotics.world_worker import reconstruction_comparison as rc
from robotics.world_worker import slamer_checked as checked, slamer_program as program
from test_slamer_geometry import rendered_walk


def prepare(tmp_path, frames):
    photos = tmp_path / 'photos'
    photos.mkdir()
    for i, frame in enumerate(frames):
        Image.fromarray(frame).save(photos / f'{i}.png')
    case = tmp_path / 'case'
    return case, rc.prepare(out=case, photos=photos, frames=len(frames))


def test_checked_cli_preserves_split_binds_map_and_holds_exports(tmp_path, rendered_walk):
    case, capture = prepare(tmp_path, rendered_walk[0])
    out = tmp_path / 'checked'
    args = ['--case', str(case), '--out', str(out), '--intrinsics', '600', '600', '319.5', '239.5', '--compile']
    assert checked.main(args) == 1
    report = rc.read_json(out / 'checked.json')
    assert report['status'] == 'held' and report['captureSha256'] == capture['captureSha256']
    assert not report['selectedUsingHeldOutData'] and not report['physicalRobotValidated']
    assert report['reservedImages'] == ['frame_0001.jpg', 'frame_0003.jpg', 'frame_0005.jpg']
    assert report['selected'] == 'supplied' and report['checks']['measurements'] is None
    assert not (out / 'build').exists() and not (out / 'pointmap.npz').exists()
    arm = out / 'run/slamer-v2'
    cameras = rc.read_json(arm / 'cameras.json')
    assert {r['image'] for r in cameras['frames']} == set(report['mappingImages'])
    assert not set(report['reservedImages']) & set(report['mappingImages'])
    assert report['contactSheet']['sha256'] == rc.sha(arm / 'tracks.jpg')
    assert report['selectionSha256'] == rc.sha(arm / 'selection.json')
    assert rc.read_json(arm / 'selection.json')['selected'] == report['selected']
    assert all(a['scoredViews'] == 0 for a in rc.read_json(arm / 'selection.json')['attempts'])
    assert all(a['mappingFrames'] == 4 for a in report['attempts'])
    with pytest.raises(FileExistsError):
        checked.run_checked(case, out)
    run = rc.read_json(out / 'run/run.json')
    with pytest.raises(ValueError, match='Simulation base'):
        checked._finish(case, out, capture, run, base={'captureSha256': capture['captureSha256']})
    rc.write_json(arm / 'attempts.json', {})
    with pytest.raises(ValueError, match='Changed evidence'):
        checked._finish(case, out, capture, run)


def test_no_texture_gets_a_bounded_retry_and_no_pose_or_route(tmp_path):
    gradient = np.tile(np.arange(160, dtype=np.uint8).repeat(2), (256, 1))
    case, _ = prepare(tmp_path, [gradient + i * 10 for i in range(7)])
    out = tmp_path / 'checked'
    report = checked.run_checked(case, out, compile_scene=True,
                                 robot={'id': 'cart', 'radiusM': .25, 'heightM': 1., 'marginM': .05})
    assert [a['id'] for a in report['attempts']] == ['heuristic', 'estimated', 'recovery']
    assert all(a['status'] == 'refused' for a in report['attempts'])
    assert report['revision']['from'] == 'heuristic' and report['selected'] is None
    assert report['status'] == report['route']['status'] == 'held'
    assert not list(out.rglob('*.ply')) and not list(out.rglob('*.ifc'))


def test_held_out_pixels_are_never_available_during_lens_search(tmp_path, rendered_walk, monkeypatch):
    case, capture = prepare(tmp_path, rendered_walk[0])
    seen = []
    load = program._load_rgb

    def track(path, row):
        seen.append(row['image'])
        return load(path, row)

    def search(images, initial, supplied):
        assert len(images) == 4 and seen == [f'frame_{i:04d}.jpg' for i in (0, 2, 4, 6)]
        raise RuntimeError('training split inspected')

    monkeypatch.setattr(program, '_load_rgb', track)
    monkeypatch.setattr(program, '_search', search)
    with pytest.raises(RuntimeError, match='training split inspected'):
        program.solve(case, capture, tmp_path, [f'frame_{i:04d}.jpg' for i in (1, 3, 5)], None)


def test_each_camera_failure_holds_the_map():
    row = dict(mappingFrames=29, mappingFramesRegistered=27, temporalStatus='consistent',
               scoredViews=3, worstP90Px=10.)
    audit = {'heldoutViews': [{'score': {'invalidOrBehind': 0}}] * 3}
    assert not checked._camera_holds(row, audit, {})
    for change in [dict(mappingFramesRegistered=26), dict(temporalStatus='conflicting'),
                   dict(scoredViews=2), dict(worstP90Px=10.1), dict(worstP90Px=None)]:
        assert checked._camera_holds({**row, **change}, audit, {})
    assert checked._camera_holds(row, audit, {'status': 'folded'})
    audit['heldoutViews'][0]['score']['invalidOrBehind'] = 1
    assert checked._camera_holds(row, audit, {})


@pytest.mark.parametrize('unknown', [False, True])
def test_reviewed_opening_still_requires_all_controls(tmp_path, monkeypatch, unknown):
    from robotics.world_worker import camera_scene
    from tests.world.test_route_memory import setup_room
    build = tmp_path / 'build'
    build.mkdir()
    scene, _, spec = setup_room(build, unknown=unknown)
    (build / 'scene').mkdir()
    scene.rename(build / 'scene/scene.json')
    review_path = tmp_path / 'operator.json'
    report = {'checks': {'sourcePlyName': 'points.ply', 'sourcePlySha256': 'a' * 64,
                         'support': {'pointsSha256': 'b' * 64}}}

    def compiled(case, run, engine, folder, *, review, checked_geometry):
        assert folder == build and review == review_path and engine == 'slamer-v2'
        assert checked_geometry['pointsSha256'] == 'b' * 64
        return {'reviewSupplied': True}

    monkeypatch.setattr(camera_scene, 'build', compiled)
    checked._compile(tmp_path, tmp_path, report, spec['robot'], 'entry', 1, review_path)
    route = tmp_path / 'simulated-route.json'
    if unknown:
        assert report['route']['status'] == 'held' and not route.exists()
    else:
        assert report['route'] == {'status': 'static-replay', 'sha256': rc.sha(route)}
        assert [c['status'] for c in report['routeControls']['cases']] == ['passed'] * 3


@pytest.mark.parametrize('option', ['--robot', '--base'])
def test_null_profile_cannot_silently_skip_a_requested_check(tmp_path, option):
    profile = tmp_path / 'empty.json'
    profile.write_text('null')
    with pytest.raises(SystemExit) as stop:
        checked.main(['--case', str(tmp_path), '--out', str(tmp_path / 'out'), option, str(profile)])
    assert stop.value.code == 2 and not (tmp_path / 'out').exists()
