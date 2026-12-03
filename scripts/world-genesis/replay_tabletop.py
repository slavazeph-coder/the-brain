#!/usr/bin/env python3
"""Replay a World Builder Reach recording on Genesis World and compare sampled poses."""

import argparse
import hashlib
from importlib.metadata import version
import json
import math
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import time
import zipfile
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[2]
ENGINE_VERSION = '1.5.0'
MAX_ENTRY = 256 * 1024
STEP = 0.002
INTERVAL = 0.05
FRAME_COUNT = 81
MAX_POSE_DELTA = 0.005


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read_entry(archive, name):
    entries = [e for e in archive.infolist() if e.filename == name]
    if len(entries) != 1 or entries[0].file_size > MAX_ENTRY:
        raise ValueError(f'Expected one bounded {name} entry in the task export.')
    return archive.read(entries[0])


def vector(values, size, name, max_magnitude=2):
    if (not isinstance(values, list) or len(values) != size
            or any(type(x) not in (int, float) or not math.isfinite(x)
                   or abs(x) > max_magnitude for x in values)):
        raise ValueError(f'Invalid {name}.')
    return values


def read_workspace(path):
    if path.stat().st_size > 34 * 1024 * 1024:
        raise ValueError('Robot task workspaces must be at most 34 MiB.')
    with zipfile.ZipFile(path) as archive:
        model_bytes = read_entry(archive, 'scene.xml')
        episode_bytes = read_entry(archive, 'episode.json')
    episode = json.loads(episode_bytes)
    if (not isinstance(episode, dict) or episode.get('schema') != 'brainsnn.robot-task.episode.v1'
            or episode.get('engine', {}).get('name') != 'MuJoCo'
            or episode.get('timestepSeconds') != STEP or episode.get('sampleIntervalSeconds') != INTERVAL
            or episode.get('steps') != 2000 or episode.get('durationSeconds') != 4):
        raise ValueError('Choose a completed BrainSNN tabletop trial with its original timing.')
    config = episode.get('config')
    if not isinstance(config, dict) or config.get('task') != 'reach':
        raise ValueError('Genesis comparison currently supports the fixed-base Reach task.')
    # Generate the canonical local fixture. The native engine never opens uploaded XML,
    # embedded resource references, or the user-provided workspace ZIP.
    generated = subprocess.run(
        ['node', '--input-type=module', '-e', """
          import {makeRobotTaskMJCF} from './brainsnn-r3f-app/public/world/robot-task-physics.mjs';
          process.stdout.write(makeRobotTaskMJCF(JSON.parse(process.argv[1])));
        """, json.dumps(config)],
        cwd=ROOT, check=True, capture_output=True, timeout=15,
    ).stdout
    if generated != model_bytes:
        raise ValueError('The exported XML differs from the matching World Builder preset.')
    tree = ET.fromstring(generated)
    start = [float(x) for x in tree.find(".//body[@name='pusher']").get('pos').split()]
    goal_site = tree.find(".//site[@name='goal']")
    goal = [float(x) for x in goal_site.get('pos').split()]
    radius = float(goal_site.get('size').split()[0])
    rows = episode.get('frames')
    if not isinstance(rows, list) or len(rows) != FRAME_COUNT:
        raise ValueError('Expected 81 recorded sample frames.')
    for index, row in enumerate(rows):
        if (not isinstance(row, dict) or type(row.get('time')) not in (int, float)
                or not math.isclose(row['time'], index * INTERVAL, abs_tol=1e-8)):
            raise ValueError('Unexpected recorded sample time.')
        action = vector(row.get('action'), 2, 'recorded position command')
        if not -.48 <= action[0] <= .38 or not -.25 <= action[1] <= .25:
            raise ValueError('Position command exceeds the tabletop limits.')
        vector(row.get('pusher'), 3, 'pusher position')
    return generated, episode, {'xml': digest(generated), 'episode': digest(episode_bytes)}, start, goal, radius


def compare(positions, reference, goal, radius):
    deviations = [math.dist(a, b) for a, b in zip(positions, reference, strict=True)]
    # 0.2 seconds of sampled containment has five observations including both endpoints.
    def score(trajectory):
        errors = [math.dist(p[:2], goal[:2]) for p in trajectory]
        return {'finalErrorM': errors[-1], 'last200msInsideAtAllSamples': max(errors[-5:]) <= radius}
    original, replay = score(reference), score(positions)
    worst_index = max(range(len(deviations)), key=deviations.__getitem__)
    return {
        'mujoco': original, 'genesis': replay,
        'maxSampledPositionDeltaM': deviations[worst_index],
        'worstSampleSeconds': worst_index * INTERVAL,
        'rmsSampledPositionDeltaM': math.sqrt(sum(d * d for d in deviations) / len(deviations)),
        'positionToleranceM': MAX_POSE_DELTA,
        'withinTolerance': (max(deviations) <= MAX_POSE_DELTA
                            and original['last200msInsideAtAllSamples'] == replay['last200msInsideAtAllSamples']),
    }


def run_model(model, rows, start, backend):
    if backend not in ('cpu', 'cuda'):
        raise ValueError('Choose the explicit CPU or CUDA backend; no automatic fallback.')
    import genesis as gs
    if version('genesis-world') != ENGINE_VERSION:
        raise ValueError(f'Install genesis-world=={ENGINE_VERSION} for this replay.')
    gs.init(backend=gs.cuda if backend == 'cuda' else gs.cpu, logging_level='warning', seed=42)
    if gs.backend != (gs.cuda if backend == 'cuda' else gs.cpu) or gs.device.type != backend:
        raise RuntimeError('Genesis did not initialize the requested device; no automatic fallback.')
    clock = time.perf_counter()
    scene = gs.Scene(sim_options=gs.options.SimOptions(dt=STEP, substeps=1), show_viewer=False)
    robot = scene.add_entity(gs.morphs.MJCF(file=str(model)))
    scene.build()
    dofs = [robot.get_joint(name).dofs_idx_local[0] for name in ('slide_x', 'slide_y')]
    pusher = robot.get_link('pusher')
    positions = [pusher.get_pos().tolist()]
    build_seconds = time.perf_counter() - clock
    clock = time.perf_counter()
    for row in rows[1:]:
        robot.control_dofs_position([x - offset for x, offset in zip(row['action'], start[:2])], dofs)
        for _ in range(round(INTERVAL / STEP)):
            scene.step()
        positions.append(pusher.get_pos().tolist())
    for p in positions:
        vector(p, 3, 'Genesis pusher position')
    return positions, {'sceneBuildSeconds': build_seconds, 'replaySeconds': time.perf_counter() - clock,
                       'backend': backend, 'tensorDevice': str(gs.device),
                       'physicsEngineExecuted': True, 'cudaExecuted': backend == 'cuda',
                       'compileThreadSetting': os.environ.get('QD_NUM_THREADS'),
                       'runtimeVersions': {name: version(name) for name in ('torch', 'numpy', 'quadrants')}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--workspace', type=Path, required=True, help='World Builder robot-task ZIP after running Reach.')
    parser.add_argument('--out', type=Path, required=True, help='New JSON report file.')
    parser.add_argument('--backend', choices=['cpu', 'cuda'], default='cpu')
    args = parser.parse_args()
    if args.out.exists():
        parser.error('Choose a new output file.')
    try:
        xml, episode, hashes, start, goal, radius = read_workspace(args.workspace)
        with TemporaryDirectory(prefix='brainsnn-genesis-') as directory:
            path = Path(directory) / 'reach.xml'
            path.write_bytes(xml)
            positions, timing = run_model(path, episode['frames'], start, args.backend)
        summary = {
            'schema': 'brainsnn.genesis-tabletop-comparison.v1',
            'sourceSha256': hashes, 'config': episode['config'],
            'genesisVersion': ENGINE_VERSION, 'mujocoVersion': episode['engine']['version'],
            'backend': args.backend, 'timestepSeconds': STEP, 'sampleIntervalSeconds': INTERVAL,
            'engineSteps': episode['steps'], 'sampleCount': len(positions), 'timing': timing,
            'physicalValidation': False, 'learnedPolicyExecuted': False,
            'comparison': compare(positions, [frame['pusher'] for frame in episode['frames']], goal, radius),
        }
        with args.out.open('x') as out:
            json.dump(summary, out, indent=2, allow_nan=False)
            out.write('\n')
    except (KeyError, TypeError, AttributeError, ValueError, OSError, zipfile.BadZipFile, subprocess.SubprocessError) as error:
        parser.error(str(error))
    return 0 if summary['comparison']['withinTolerance'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
