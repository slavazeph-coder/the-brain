"""Exercise matched controls on a compiler-generated static Nav2 map."""

from pathlib import Path

import pytest

from robotics.world_worker import doorway_route_controls as controls
from robotics.world_worker.fleet_learning import GridScene
from robotics.world_worker.fleet_nav2 import MapBundle, swept_disc_cells, swept_disc_clear
from tests.world.test_route_memory import setup_room


def _bound_files(folder: Path):
    return {path.name: path.read_bytes() for path in folder.iterdir()}


@pytest.mark.parametrize('wall_yaw', [0, 30, 90])
def test_crossing_and_both_controls_keep_same_source(tmp_path, wall_yaw):
    scene, folder, spec = setup_room(tmp_path, yaw=wall_yaw)
    source = _bound_files(folder)
    for goal in spec['goals']:
        route, report = controls.assess(scene, folder, goal, spec['robot'])
        assert report['status'] == 'passed'
        assert route['trace']['success'] and route['traceBasis'] == 'planner-actions-static-replay'
        assert report['map']['revisionSha256'] == controls.digest(source['nav2-map.json'])
        assert report['footprintRadiusMeters'] == pytest.approx(.1)
        assert report['changedCells'] and set(report['changedCells']) <= set(report['apertureCells'])
        assert not any(report[key] for key in ('nav2Executed', 'physicsExecuted', 'physicalRobotValidated', 'surveyAccuracyValidated'))
        base, blocked, unknown = report['cases']
        assert [x['name'] for x in report['cases']] == ['observed-clear', 'blocked-control', 'unknown-control']
        assert [x['status'] for x in report['cases']] == ['passed'] * 3
        assert [x['planStatus'] for x in report['cases']] == ['planned', 'unavailable', 'unavailable']
        assert base['mapPgmSha256'] == controls.digest(source['nav2-map.pgm'])
        assert len({x['mapPgmSha256'] for x in report['cases']}) == 3
        assert base['sweptCells']['free'] > 0
        assert base['sweptCells']['occupied'] == base['sweptCells']['unknown'] == 0
        assert blocked['sweptCells']['occupied'] == unknown['sweptCells']['unknown'] > 0
        assert blocked['sweptCells']['unknown'] == unknown['sweptCells']['occupied'] == 0
        assert sum(base['sweptCells'].values()) == sum(blocked['sweptCells'].values()) == sum(unknown['sweptCells'].values())
    assert source == _bound_files(folder)


def test_unknown_evidence_cannot_supply_the_positive_control(tmp_path):
    scene, folder, spec = setup_room(tmp_path, unknown=True)
    route, report = controls.assess(scene, folder, spec['goals'][0], spec['robot'])
    assert route['plan']['status'] == 'unavailable' and report['status'] == 'failed'
    assert report['cases'][0]['sweptCells']['unknown'] > 0
    assert report['changedCells'] == []
    assert [x['status'] for x in report['cases']] == ['failed', 'not-evaluated', 'not-evaluated']


def test_negative_controls_require_a_changed_cell_in_the_crossing(tmp_path, monkeypatch):
    scene, folder, spec = setup_room(tmp_path)
    monkeypatch.setattr(controls, '_aperture_cells', lambda *args: [])
    route, report = controls.assess(scene, folder, spec['goals'][0], spec['robot'])
    assert report['status'] == 'failed' and route['trace']['success']
    assert [x['status'] for x in report['cases']] == ['passed', 'failed', 'failed']


def test_swept_disc_catches_off_centre_unknown_cell_and_map_boundary():
    grid = GridScene(('.....', '..?..', '.....', '.....'), .1)
    bundle = MapBundle(grid, (0., .4), '', '', '', None, 'authored')
    start, end = (.10, .17), (.40, .17)
    assert swept_disc_clear(bundle, start, end, 0.)
    assert (2, 1) not in set(swept_disc_cells(bundle, start, end, 0.))
    assert (2, 1) in set(swept_disc_cells(bundle, start, end, .04))
    assert not swept_disc_clear(bundle, start, end, .04)
    assert not swept_disc_clear(bundle, (.02, .17), end, .04)


def test_export_publishes_exact_trinary_maps_and_matching_yamls(tmp_path):
    scene, folder, spec = setup_room(tmp_path, yaw=30)
    source = _bound_files(folder)
    robot = tmp_path / 'robot.json'
    robot.write_bytes(controls.encoded(spec['robot']))
    out = tmp_path / 'control-maps'
    args = ['--scene', str(scene), '--map', str(folder), '--robot', str(robot),
            '--out', str(out), '--approach', '.35']
    controls.main(args)
    receipt = controls.json_strict((out / 'route-controls.json').read_bytes())
    exported = ((out / row['pgm']).read_bytes() for row in receipt['exports'])
    base, blocked, unknown = exported
    assert base == source['nav2-map.pgm']
    manifest = controls.json_strict(source['nav2-map.json'])
    width, height = (manifest['grid'][key] for key in ('width', 'height'))
    header_bytes = len(base) - width * height
    expected_indices = {header_bytes + width * row + col for col, row in receipt['changedCells']}
    for raw, state in ((blocked, 0), (unknown, 205)):
        assert {i for i, (a, b) in enumerate(zip(base, raw)) if a != b} == expected_indices
        assert all(base[i] == 254 and raw[i] == state for i in expected_indices)
    for row in receipt['exports']:
        assert row['pgmSha256'] == controls.digest((out / row['pgm']).read_bytes())
        config = (out / row['yaml']).read_bytes()
        assert row['yamlSha256'] == controls.digest(config)
        assert config == source['nav2-map.yaml'].replace(b'nav2-map.pgm', row['pgm'].encode())
    assert source == _bound_files(folder)
    with pytest.raises(SystemExit) as err:
        controls.main(args)
    assert err.value.code == 1
