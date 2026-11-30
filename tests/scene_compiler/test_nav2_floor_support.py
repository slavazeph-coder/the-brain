"""Sparse but contiguous observed floor can support static routes. Empty cells never do."""
import hashlib
import json

import pytest

from robotics.scene_compiler import nav2_export as nav
from robotics.world_worker.measurement_check import points_sha256


def make_scene():
    floor = {'name': 'floor_observed', 'centre': [.25,-.01,-.25], 'size': [.5,.02,.5]}
    scene = {'schema': 'brainsnn.scene.v1','units': 'm','floor_y': 0.,
             'walls': [],'objects': [floor], 'unknown': [], 'scale': {'source':'model-estimated','verified':False}}
    cloud = {'units':'m','coordinateFrame':'right-handed-y-up','scale':scene['scale'],
             'points': [[(x+.5)*.05,0.,-(z+.5)*.05,20,30,40] for x in range(10) for z in range(10)]}
    return scene, cloud


def render(scene, cloud, directory, mode):
    scene['cloudPointsSha256'] = points_sha256(cloud)
    result = nav.export(scene, directory, cloud=cloud, floor_support=mode)
    manifest = json.loads((directory/nav.FILES[2]).read_bytes())
    data = (directory/nav.FILES[0]).read_bytes()
    assert manifest['artifacts'][nav.FILES[0]]['sha256'] == hashlib.sha256(data).hexdigest()
    grid = manifest['grid']
    pixels = data.split(b'\n',3)[-1]
    def value(col,row):
        ix, iy = 1+col, 1+row  # one padded cell on each side
        return pixels[(grid['height']-1-iy)*grid['width'] + ix]
    if mode == 'sample-neighborhood':
        assert manifest['floorEvidence'] == result['floorEvidence']
    else:
        # Keep the original default manifest bytes stable for source-bound route trials.
        assert 'floorEvidence' not in manifest
    return result, result['floorEvidence'], value


def test_non_propagating_neighborhood_remains_opt_in(tmp_path):
    scene, cloud = make_scene()
    old, _, _ = render(scene, cloud, tmp_path/'strict', 'four-quadrants')
    assert old['counts']['free'] == 0
    result, info, at = render(scene, cloud, tmp_path/'patch', 'sample-neighborhood')
    assert result['counts']['free'] == info['addedSampledNeighborhoodCells'] == 64
    assert info['floorHitCells'] == 100 and info['fourQuadrantCellsBeforeVeto'] == 0
    assert at(0,0) == nav.UNKNOWN and at(1,1) == nav.FREE


@pytest.mark.parametrize('problem',['missing','step','drop','raised-object','explicit-unknown','modeled-obstacle','relief'])
def test_absent_floor_and_conflicting_observations_veto_local_support(tmp_path, problem):
    scene, cloud = make_scene()
    x,z = .225,-.225
    if problem == 'missing':
        cloud['points'] = [p for p in cloud['points'] if abs(p[0]-x)>.001 or abs(p[2]-z)>.001]
    elif problem == 'explicit-unknown':
        scene['unknown'] = [[x-.003,z-.003,.006]]
    elif problem == 'modeled-obstacle':
        scene['objects'].append({'name':'cart','centre':[x,.5,z],'size':[.009,1.,.009]})
    elif problem == 'relief':
        for point in cloud['points']:
            point[1] = -.012 if point[0] > x+.001 else .012
    else:
        cloud['points'].append([x,{'step':.04,'drop':-.3,'raised-object':.21}[problem],z,10,10,10])
    _, _, at = render(scene, cloud, tmp_path/'map', 'sample-neighborhood')
    assert at(4,4) != nav.FREE
    if problem != 'relief':
        assert at(5,5) != nav.FREE
    assert at(7,7) == nav.FREE


def test_no_large_cell_extrapolation(tmp_path):
    scene, cloud = make_scene()
    with pytest.raises(ValueError, match='Resolution'):
        nav.export(scene, tmp_path/'map', cloud=cloud, resolution=.5, floor_support='sample-neighborhood')
