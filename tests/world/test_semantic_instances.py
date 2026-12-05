import copy
from hashlib import sha256
import json

import numpy as np
import pytest
from PIL import Image

from robotics.world_worker import camera_frames, semantic_instances as si
from robotics.world_worker.geometry import write_point_cloud
from tests.world.test_camera_frames import make_job, rekey, receipt


def fixture(root):
    ledger = make_job(root)
    # Two cameras look along +Z. Front left/right objects touch in the image. Some deeper points
    # deliberately fall behind the front object in view #0, including when that foreground row was trimmed.
    xyz = np.array([[(u - 20) * z/40, (v - 15) * z/40, z]
                    for z, u, v in [(2, 10, 10), (2, 12, 10), (2, 11, 13), (2, 22, 10),
                                    (2, 24, 10), (2, 23, 13), (2, 28, 14), (3, 28, 14)]])
    colors = np.full((len(xyz), 3), 200, dtype=int)
    ply = root/'output/sparse-preview.ply'
    ply.unlink()
    write_point_cloud(ply, xyz, colors, coordinate_frame='colmap')
    ledger['clouds'] = [camera_frames.file_record(root, ply, coordinate_frame='colmap')]
    first = ledger['frames'][0]
    first['camera'] = {'model':'PINHOLE','params':[40,40,20,15]}
    first['cam_from_world'] = np.eye(4)[:3].tolist()
    second = copy.deepcopy(first)
    second['cam_from_world'][0][3] = -.20
    second['image']['name'] = first['image']['name'].replace('.png','-2.png')
    second_path = root/second['image']['name']
    Image.new('RGB',(64,48),(30,60,92)).save(second_path)
    second['image'] = camera_frames.file_record(root,second_path,width=64,height=48)
    ledger['frames'].append(second)
    rekey(ledger)
    receipt(root,ledger)
    ledger_path = camera_frames.write(root,ledger)
    rows = np.hstack((xyz, colors)).tolist()
    cloud = {'sourceFrame':'colmap','points':rows,'units':'m','coordinateFrame':'right-handed-y-up',
             'fromSource':np.eye(4)[:3].tolist()}
    masks = {'schema':'brainsnn.frame-masks.v1','producer':'authored masks',
             'ledgerSha256':sha256(ledger_path.read_bytes()).hexdigest(),'frames':[]}
    for view in camera_frames.load_views(root):
        ids,pixels,_,_ = si.raster_samples(view,xyz)
        assert ids.tolist() == list(range(8))
        masks['frames'].append({'frameId':view['frame_id'],'imageSha256':view['image_sha256'],
            'width':view['width'],'height':view['height'],
            'instances':[{'id':group,'label':'Chair','runs':[[p,1] for p in sorted(set(pixels[ix].tolist()))]}
                         for group,ix in [('A',[0,1,2,7]),('B',[3,4,5])]]})
    # Preserve native visibility using row 6 of the full PLY while auditing a review cloud without that row.
    del cloud['points'][6]
    return cloud, masks


def run(root,cloud,masks):
    cloud_path = root/'review.json'
    masks_path = root/'masks.json'
    cloud_path.write_text(json.dumps(cloud,indent=2))
    masks_path.write_text(json.dumps(masks,indent=2))
    return si.build(root,cloud_path,masks_path)


def test_two_separate_same_class_instances_and_hidden_source_row(tmp_path):
    cloud,masks = fixture(tmp_path)
    result = run(tmp_path,cloud,masks)
    assert [o['pointIndices'] for o in result['instances']] == [[0,1,2],[3,4,5]]
    assert result['unassignedCount'] == 1 and result['metricVerified'] is False
    assert result['source']['sourceSha256'] == sha256((tmp_path/'review.json').read_bytes()).hexdigest()
    for obj in result['instances']:
        assert len(obj['views']) == 2 and len({v['frameId'] for v in obj['views']}) == 2
        assert obj['bounds']['min'] == np.array(cloud['points'])[obj['pointIndices'],:3].min(axis=0).tolist()
    masks['frames'].reverse()
    for frame in masks['frames']:
        frame['instances'].reverse()
    assert run(tmp_path,cloud,masks)['instances'] == result['instances']


@pytest.mark.parametrize('field', ['imageSha256','frameId','width','ledgerSha256','pointOrder','invalidRun','duplicateMaskId','negativeLength'])
def test_stale_evidence_and_malformed_masks_fail(tmp_path,field):
    cloud,masks = fixture(tmp_path)
    frame = masks['frames'][0]
    if field == 'ledgerSha256':
        masks[field] = '0'*64
    elif field == 'pointOrder':
        cloud['points'].reverse()
    elif field == 'invalidRun':
        frame['instances'][0]['runs'] = [[0,10],[4,1]]
    elif field == 'duplicateMaskId':
        frame['instances'][1]['id'] = frame['instances'][0]['id']
    elif field == 'negativeLength':
        frame['instances'][0]['runs'] = [[1,-2]]
    else:
        frame[field] = 100 if field == 'width' else '0'*64
    with pytest.raises((ValueError,si.object_names.NamingSkipped)):
        run(tmp_path,cloud,masks)


def test_single_view_and_conflicting_labels_stay_unassigned(tmp_path):
    cloud,masks = fixture(tmp_path)
    masks['frames'][1]['instances'][0]['label'] = 'Lamp'
    assert [o['pointIndices'] for o in run(tmp_path,cloud,masks)['instances']] == [[3,4,5]]
    masks['frames'][1]['instances'] = []
    assert run(tmp_path,cloud,masks)['instances'] == []


def test_ambiguous_one_to_many_masks_do_not_merge_neighbors():
    first = np.array([0,0,0,0,0,0])
    other = np.array([0,0,0,1,1,1])
    mask = {'label':'chair'}
    assert si.matched_pairs(first,other,[mask],[mask,mask]) == []


def test_duplicate_camera_positions_do_not_count_as_two_views(tmp_path):
    cloud,masks = fixture(tmp_path)
    views = si.object_names.reconstruction_views(tmp_path,cloud)
    frames = si.validate_frames(masks,views)
    frames[1][0]['cam_from_world'] = frames[0][0]['cam_from_world']
    xyz = np.asarray(cloud['points'])[:,:3]
    result = si.fuse(cloud,frames,xyz,xyz,1.,{'pointsSha256':si.points_sha256(cloud)}, {})
    assert result['unassignedCount'] == len(xyz)

def test_replayed_raster_with_different_pose_cannot_support_an_instance(tmp_path):
    cloud,masks = fixture(tmp_path)
    views = si.object_names.reconstruction_views(tmp_path,cloud)
    frames = si.validate_frames(masks,views)
    frames[1][0]['image_sha256'] = frames[0][0]['image_sha256']
    xyz = np.asarray(cloud['points'])[:,:3]
    result = si.fuse(cloud,frames,xyz,xyz,1.,{'pointsSha256':si.points_sha256(cloud)}, {})
    assert result['instances'] == []
