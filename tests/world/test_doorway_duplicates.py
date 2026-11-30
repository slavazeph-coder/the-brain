"""Use lossless videos so prepared frame bytes can be compared in either order."""
import shutil
import subprocess

import numpy as np
import pytest

from robotics.world_worker import reconstruction_comparison as rc
from robotics.world_worker.doorway_duplicates import reject_duplicate_views


@pytest.fixture(scope='module')
def paired_videos(tmp_path_factory):
    pytest.importorskip('av')
    ffmpeg = shutil.which('ffmpeg')
    if not ffmpeg:
        pytest.skip('FFmpeg required for the lossless source-container fixture')
    root = tmp_path_factory.mktemp('doorway-views')
    rng = np.random.default_rng(213)
    texture = rng.integers(0, 256, (268, 288, 3), dtype=np.uint8)
    pixels = np.stack([texture[:256, step:step + 256] for step in range(32)])
    other_take = np.stack([texture[12:268, step:step + 256] for step in reversed(range(32))])
    paths = {name: root / (name + '.mov') for name in ('forward', 'remux', 'reverse', 'other')}
    for name, frames in [('forward', pixels), ('reverse', pixels[::-1]), ('other', other_take)]:
        subprocess.run(
            [ffmpeg, '-loglevel', 'error', '-f', 'rawvideo', '-pixel_format', 'rgb24',
             '-video_size', '256x256', '-framerate', '8', '-i', 'pipe:0', '-c:v', 'png',
             '-threads', '1', str(paths[name])], input=frames.tobytes(), check=True)
    subprocess.run(
        [ffmpeg, '-loglevel', 'error', '-i', str(paths['forward']), '-map', '0', '-c', 'copy',
         '-metadata', 'title=altered container metadata', str(paths['remux'])], check=True)
    return {name: rc.prepare(video=path, frames=32, out=root / name) for name, path in paths.items()}


@pytest.mark.parametrize('other', ['remux', 'reverse'])
def test_distinct_container_reusing_identical_views_is_rejected(paired_videos, other):
    forward, comparison = paired_videos['forward'], paired_videos[other]
    assert forward['sources'][0]['sha256'] != comparison['sources'][0]['sha256']
    with pytest.raises(ValueError, match='same prepared views'):
        reject_duplicate_views([forward, comparison])


def test_distinct_views_are_accepted(paired_videos):
    reject_duplicate_views([paired_videos['forward'], paired_videos['other']])
