"""Exercise the hosted adapter, including real retained raster and ordered PLY binding."""
from hashlib import sha256
import json

import numpy as np
import pytest

from robotics.world_worker import camera_frames, frame_mask_source, semantic_room_job
from tests.world.test_semantic_instances import fixture


def setup_room(tmp_path):
    job = tmp_path/'source'
    job.mkdir()
    cloud, authored = fixture(job)
    handoff = tmp_path/'handoff.json'
    handoff.write_text(json.dumps(cloud))
    out = tmp_path/'result'
    out.mkdir()
    body = {'schema':'brainsnn.adapter.v1','inputs':[{'kind':'cloud','path':str(handoff)}],
            'output_dir':str(out),'source':{'engine':'colmap-sparse','path':str(job),'job':'a'*32}}
    def detections(image):
        # Distinct retained source rasters are the two authored colours from fixture().
        view = authored['frames'][0 if image.getpixel((0,0))[-1] == 90 else 1]
        for mask in view['instances']:
            pixels = np.zeros((image.height, image.width), dtype=bool)
            for start, length in mask['runs']:
                pixels.flat[start:start+length] = True
            yield mask['label'], pixels
    return body, detections, out


def test_private_job_publishes_only_source_bound_handoff_masks_and_instances(tmp_path, monkeypatch):
    body, detect, out = setup_room(tmp_path)
    monkeypatch.setattr(semantic_room_job.instance_mask_detector, 'detector', lambda _: detect)
    result = semantic_room_job.run(body,weights=None)
    published = json.loads((out/'manifest.json').read_bytes())['artifacts']
    assert {p['name'] for p in published} == {'arena-cloud.json','frame-masks.json','semantic-instances.json'}
    assert all(p['kind'] == 'evidence' for p in published)
    assert set(p.name for p in out.iterdir()) == {p['name'] for p in published} | {'manifest.json'}
    assert json.loads((out/'semantic-instances.json').read_bytes()) == result
    assert [v['pointIndices'] for v in result['instances']] == [[0,1,2],[3,4,5]]
    assert result['source']['sourceSha256'] == sha256((out/'arena-cloud.json').read_bytes()).hexdigest()
    assert result['maskInput']['sha256'] == sha256((out/'frame-masks.json').read_bytes()).hexdigest()
    assert result['unassignedCount'] == 1


def test_bad_mask_shape_or_tampered_input_does_not_publish(tmp_path, monkeypatch):
    body, detect, out = setup_room(tmp_path)
    monkeypatch.setattr(semantic_room_job.instance_mask_detector,'detector',lambda _: lambda image: [('chair',np.ones((1,2),bool))])
    with pytest.raises(ValueError,match='dimensions'):
        semantic_room_job.run(body,None)
    assert not list(out.iterdir())
    monkeypatch.setattr(semantic_room_job.instance_mask_detector,'detector',lambda _: detect)
    (tmp_path/'source/colmap-work/images/image_0000.png').write_bytes(b'changed after registration')
    with pytest.raises(ValueError):
        semantic_room_job.run(body,None)
    assert not list(out.iterdir())


def test_manifest_selects_exact_frame_ids_and_encodes_row_major_runs(tmp_path):
    _, detect, _ = setup_room(tmp_path)
    job = tmp_path/'source'
    views = camera_frames.load_record(job)['frames']
    ids = [v['frame_id'] for v in reversed(views)]
    out = tmp_path/'masks.json'
    for invalid in ([ids[0],ids[0]], [ids[0],'absent']):
        with pytest.raises(ValueError):
            frame_mask_source.generate_manifest(job,out,producer='authored',detect=detect,frame_ids=invalid)
        assert not out.exists()
    manifest = frame_mask_source.generate_manifest(job,out,producer='authored',detect=detect,frame_ids=ids)
    assert [v['frameId'] for v in manifest['frames']] == ids
    assert manifest['ledgerSha256'] == sha256((job/'output/camera-frames.json').read_bytes()).hexdigest()
    pixels = np.array([[False,True,True],[True,False,True]])
    assert frame_mask_source.mask_runs(pixels) == [[1,3],[5,1]]
    assert frame_mask_source.mask_runs(np.zeros((2,2),bool)) == []
    assert frame_mask_source.mask_runs(np.ones((2,2),bool)) == [[0,4]]
    with pytest.raises(ValueError): frame_mask_source.mask_runs(pixels.astype('uint8'))
    before = out.read_bytes()
    with pytest.raises(FileExistsError):
        frame_mask_source.generate_manifest(job,out,producer='authored',detect=detect,frame_ids=ids)
    assert before == out.read_bytes()


def test_opt_in_dense_masks_keep_original_fusion_and_evidence(tmp_path,monkeypatch):
    body,detect,out=setup_room(tmp_path)
    monkeypatch.setattr(semantic_room_job.instance_mask_detector,'scored_detector',
                        lambda *a,**kw: lambda image: ((label,.9,pixels) for label,pixels in detect(image)))
    result=semantic_room_job.run(body,None,small_objects=True,calls=1)
    assert [v['pointIndices'] for v in result['instances']]==[[0,1,2],[3,4,5]]
    dense=json.loads((out/'dense-object-evidence.json').read_bytes())
    assert dense['schema']=='brainsnn.dense-object-evidence.v1'
    gap=json.loads((out/'object-recovery-review.json').read_bytes())
    assert gap['denseSha256']==sha256((out/'dense-object-evidence.json').read_bytes()).hexdigest()
    assert gap['maskSha256']==result['maskInput']['sha256']
    assert gap['dispatchAllowed'] is False
