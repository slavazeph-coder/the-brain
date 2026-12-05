"""The published walkthrough example must still carry its real mask, camera and cloud evidence."""
import hashlib
import json
from pathlib import Path

from robotics.world_worker.measurement_check import points_sha256

EXAMPLE = Path(__file__).resolve().parents[2]/'brainsnn-r3f-app/public/world/examples/semantic-room'


def test_shipped_desk_masks_bind_four_images_and_keep_the_fifth_unseen():
    def read(name):
        return json.loads((EXAMPLE/name).read_bytes())

    def digest(name):
        return hashlib.sha256((EXAMPLE/name).read_bytes()).hexdigest()

    report = read('instances.json')
    masks = read('frame-masks.json')
    cloud = read('cloud.json')
    manifest = read('views.json')
    assert manifest['license'] == 'CC BY 4.0'
    assert report['source']['sourceSha256'] == digest('cloud.json')
    assert report['source']['pointsSha256'] == points_sha256(cloud)
    assert report['maskInput']['sha256'] == digest('frame-masks.json')
    heldout, = [f for f in manifest['frames'] if f['role'] == 'held-out']
    used = {frame['frameId']:frame['imageSha256'] for frame in manifest['frames'] if frame['role']=='fusion'}
    assert len(used) == 4 and heldout['frameId'] not in used
    assert {f['frameId']:f['imageSha256'] for f in masks['frames']} == used
    for frame in manifest['frames']:
        assert frame['imageSha256'] == digest(frame['file'])
    rows = set()
    for item in report['instances']:
        assert len({f['frameId'] for f in item['views']}) >= 2
        assert all(used[f['frameId']] == f['imageSha256'] for f in item['views'])
        indices = item['pointIndices']
        assert all(0<=i<len(cloud['points']) for i in indices)
        assert len(indices) == len(set(indices)) and rows.isdisjoint(indices)
        rows.update(indices)
    assert len(rows)+report['unassignedCount'] == len(cloud['points'])
