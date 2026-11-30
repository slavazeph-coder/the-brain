"""Admission and comparison regressions without installing either physics engine."""
import importlib.util
import json
from pathlib import Path
import zipfile

import pytest

path = Path(__file__).resolve().parents[2] / 'scripts/world-genesis/replay_tabletop.py'
spec = importlib.util.spec_from_file_location('genesis_tabletop_replay', path)
replay = importlib.util.module_from_spec(spec)
spec.loader.exec_module(replay)


def test_comparison_checks_disagreement_and_requires_continuous_sample_coverage():
    reference = [[0.0, 0.0, 0.0]] * replay.FRAME_COUNT
    comparable = [[0.0, 0.004, 0.0]] * replay.FRAME_COUNT
    assert replay.compare(comparable, reference, [0., 0., 0.], 0.01)['withinTolerance']
    comparable[-5] = [0.0, 0.02, 0.0]
    r = replay.compare(comparable, reference, [0., 0., 0.], 0.01)
    assert not r['withinTolerance']
    assert not r['genesis']['last200msInsideAtAllSamples']
    assert r['genesis']['finalErrorM'] == 0.004
    assert r['worstSampleSeconds'] == pytest.approx(3.8)


def test_rejects_noncanonical_model_and_duplicate_archive_members(tmp_path):
    episode = {
        'schema': 'brainsnn.robot-task.episode.v1', 'engine': {'name': 'MuJoCo'},
        'timestepSeconds': .002, 'sampleIntervalSeconds': .05, 'steps': 2000, 'durationSeconds': 4,
        'config': {'task': 'reach'},
    }
    path = tmp_path / 'modified.zip'
    with zipfile.ZipFile(path, 'w') as archive:
        archive.writestr('scene.xml', '<mujoco><include file="private.xml"/></mujoco>')
        archive.writestr('episode.json', json.dumps(episode))
    with pytest.raises(ValueError, match='differs'):
        replay.read_workspace(path)
    with zipfile.ZipFile(path, 'a') as archive, pytest.warns(UserWarning, match='Duplicate name'):
        archive.writestr('scene.xml', '<mujoco/>')
    with pytest.raises(ValueError, match='one bounded'):
        replay.read_workspace(path)
