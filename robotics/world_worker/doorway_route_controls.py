"""Qualify a directed doorway crossing on one source-bound static occupancy grid."""

import argparse
from collections import Counter
from dataclasses import replace
import math
from pathlib import Path

from ..scene_compiler.nav2_export import map_yaml
from . import route_memory
from .fleet_field_trial import encoded, map_identity, publish
from .fleet_nav2 import digest, json_strict, load_nav2_map, read_bound, swept_disc_cells

SCHEMA = 'brainsnn.doorway-route-controls.v1'
CONTROLS = (('blocked-control', '#', 'occupied'), ('unknown-control', '?', 'unknown'))
PGM_STATES = bytes.maketrans(b'.#?', bytes((254, 0, 205)))


def _counts(bundle, cells):
    counts = Counter(bundle.scene.rows[row][col] for col, row in cells)
    return {'free': counts['.'], 'occupied': counts['#'], 'unknown': counts['?']}


def _crossing_plan(bundle, robot, resolved):
    if 'unavailable' in resolved:
        return {'status': 'unavailable', 'reason': resolved['unavailable']}
    try:
        return route_memory._plan(bundle, robot, tuple(resolved['entryCell']), [resolved])
    except ValueError as exc:
        return {'status': 'unavailable', 'reason': str(exc)}


def _aperture_cells(bundle, crossing, width):
    _, a, b, _ = crossing
    dx, dy = b[0] - a[0], b[1] - a[1]
    length = math.hypot(dx, dy)
    centre = ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
    half_width = (-dy * width / (2 * length), dx * width / (2 * length))
    start = tuple(c - o for c, o in zip(centre, half_width))
    end = tuple(c + o for c, o in zip(centre, half_width))
    return list(swept_disc_cells(bundle, start, end, 0.))


def _overlay(bundle, changed, state):
    rows = list(bundle.scene.rows)
    updated = {}
    for col, row in changed:
        if row not in updated:
            updated[row] = list(rows[row])
        updated[row][col] = state
    for row, values in updated.items():
        rows[row] = ''.join(values)
    grid = replace(bundle.scene, rows=tuple(rows), evidence='synthetic-doorway-route-control')
    pgm_sha256 = digest(_pgm(grid))
    revision = digest(encoded({'parentMapSha256': bundle.revision_sha256, 'pgmSha256': pgm_sha256}))
    return replace(bundle, scene=grid, revision_sha256=revision, pgm_sha256=pgm_sha256)


def _pgm(grid):
    header = f'P5\n{grid.width} {grid.height}\n255\n'.encode('ascii')
    return header + ''.join(grid.rows).encode('ascii').translate(PGM_STATES)


def assess(scene_path, map_dir, goal, robot_spec):
    """Check geometry and replay a declared crossing with two synthetic failures."""
    scene, bundle, projection, _ = route_memory._source(scene_path, map_dir)
    robot, height = route_memory._robot(robot_spec)
    radius = robot.footprint_radius_m
    resolved = route_memory._resolve(goal, scene, bundle, height, radius, projection)
    crossing = resolved.get('crossingMapXY', [])
    touched = {cell for a, b in zip(crossing, crossing[1:]) for cell in swept_disc_cells(bundle, a, b, radius)}
    base_counts = _counts(bundle, touched) if crossing else None
    plan = _crossing_plan(bundle, robot, resolved)
    trace = {'status': 'unavailable', 'success': False, 'spl': 0.}
    if plan['status'] == 'planned':
        attempt = {'episodeId': 'crossing', 'actions': plan['actions'], 'stopped': True}
        trace = route_memory._score(bundle, robot, tuple(resolved['entryCell']), [resolved], attempt, plan)
    route = {'id': 'crossing', 'startCell': resolved.get('entryCell'), 'goals': [goal['id']], 'plan': plan, 'trace': trace,
             'traceBasis': 'planner-actions-static-replay'}
    clear = (trace['success'] and base_counts is not None
             and base_counts['free'] > 0 and base_counts['unknown'] == base_counts['occupied'] == 0)
    aperture, changed = [], []
    cases = [{'name': 'observed-clear', 'status': 'passed' if clear else 'failed', 'planStatus': plan['status'],
              'sweptCells': base_counts, 'mapPgmSha256': bundle.pgm_sha256,
              'reason': None if clear else plan.get('reason') or trace.get('reason') or 'Swept floor evidence is incomplete.'}]
    if clear:
        opening = next(o for o in scene['openings'] if o['id'] == goal['openingKey'])
        aperture = _aperture_cells(bundle, crossing, opening['widthMeters'])
        changed = [(col, row) for col, row in aperture if bundle.scene.rows[row][col] == '.']
    for name, state, label in CONTROLS:
        if not clear:
            cases.append({'name': name, 'status': 'not-evaluated', 'planStatus': None, 'sweptCells': None,
                          'mapPgmSha256': None, 'reason': 'Observed map needs a valid crossing before controls can be evaluated.'})
            continue
        control = _overlay(bundle, changed, state)
        counts = _counts(control, touched)
        alternative = _crossing_plan(control, robot, resolved)
        refused = alternative['status'] == 'unavailable' and counts[label] > 0
        reason = alternative.get('reason') if refused else 'Expected the crossing to be refused at the controlled cells.'
        cases.append({'name': name, 'status': 'passed' if refused else 'failed', 'planStatus': alternative['status'],
                      'sweptCells': counts, 'mapPgmSha256': control.pgm_sha256, 'reason': reason})
    return route, {
        'schema': SCHEMA, 'status': 'passed' if all(c['status'] == 'passed' for c in cases) else 'failed',
        'map': map_identity(bundle), 'crossingMapXY': crossing, 'apertureCells': aperture, 'changedCells': changed,
        'footprintRadiusMeters': radius, 'cases': cases,
        'scope': 'Static grid plan and swept-disc replay for the declared doorway crossing. Controls change only free cells intersecting the aperture line.',
        'nav2Executed': False, 'physicsExecuted': False, 'physicalRobotValidated': False, 'surveyAccuracyValidated': False,
    }


def export_maps(scene_path, map_dir, goal, robot_spec, out):
    """Publish matching trinary maps for a separate Nav2 run."""
    route, proof = assess(scene_path, map_dir, goal, robot_spec)
    if proof['status'] != 'passed':
        raise ValueError('The static crossing and both controls must pass before exporting a matched set.')
    bundle = load_nav2_map(map_dir)
    manifest = read_bound(Path(map_dir) / 'nav2-map.json', 300_000)
    if map_identity(bundle) != proof['map'] or digest(manifest) != bundle.revision_sha256:
        raise ValueError('Map changed while exporting doorway controls.')
    x, y, _ = json_strict(manifest)['grid']['origin']
    maps = {'observed-clear': bundle}
    maps.update((name, _overlay(bundle, proof['changedCells'], state)) for name, state, _ in CONTROLS)
    files = {}
    exports = []
    for case in proof['cases']:
        name = case['name']
        pgm_file, yaml_file = f'{name}.pgm', f'{name}.yaml'
        pgm = _pgm(maps[name].scene)
        if digest(pgm) != case['mapPgmSha256']:
            raise ValueError('Export does not match the assessed control grid.')
        config = map_yaml(pgm_file, bundle.scene.cell_size_m, (x, y))
        files.update({pgm_file: pgm, yaml_file: config})
        exports.append({'case': name, 'pgm': pgm_file, 'pgmSha256': digest(pgm),
                        'yaml': yaml_file, 'yamlSha256': digest(config)})
    receipt = {**proof, 'goal': goal, 'robot': robot_spec, 'route': route, 'exports': exports}
    publish(out, {**files, 'route-controls.json': encoded(receipt)})
    return receipt


def main(argv=None):
    parser = argparse.ArgumentParser(description=export_maps.__doc__)
    for name in ('scene', 'map', 'robot', 'out'):
        parser.add_argument('--' + name, type=Path, required=True)
    parser.add_argument('--opening', default='entry')
    parser.add_argument('--approach', type=float, default=.5)
    parser.add_argument('--direction', type=int, choices=(-1, 1), default=1)
    args = parser.parse_args(argv)
    try:
        robot = json_strict(read_bound(args.robot, 16_384))
        goal = {'id': 'cross', 'openingKey': args.opening, 'direction': args.direction, 'approachM': args.approach}
        export_maps(args.scene, args.map, goal, robot, args.out)
    except (KeyError, TypeError, ValueError, OSError, RuntimeError) as exc:
        parser.exit(1, f'{exc}\n')
    print(args.out / 'route-controls.json')


if __name__ == '__main__':
    main()
