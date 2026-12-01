"""The split-host review subset must retain direct upper-wall and both jamb evidence."""
from pathlib import Path
import copy

import numpy as np
import pytest

from robotics.world_worker import doorway_assembly as assembly


def observed():
    # The authored wall plane faces the observer at +0.075; modeled flank centres lie at z=0.
    faces = np.array([[x,y,.075] for x in np.arange(-.8,2.0,.04) for y in np.arange(.02,2.85,.04)
                      if y>2.1 or x<0. or x>1.12])
    landmarks = np.array([[0.,1.,.075],[1.12,1.,.075],[0.,.01,.075],[0.,2.10,.075]])
    walls=[{'name':'left','centre':[-.6,1.43,0],'size':[1.2,2.86,.16],'componentId':'left-source'},
           {'name':'right','centre':[1.72,1.43,0],'size':[1.2,2.86,.16],'componentId':'right-source'}]
    return faces, landmarks, walls


def fit(faces,pts,walls):
    return assembly.candidate(pts,walls,[['left'],['right']],faces,0.)


@pytest.mark.parametrize(('remove','expected'),[
    ('lintel','incomplete-wall-surface-support'),('right-pier','incomplete-wall-surface-support'),
    ('disconnect-header','incomplete-wall-surface-support'),('contradictory','conflicting-opening-face-returns'),
    ('rear-panel','conflicting-opening-slab-returns'),('rotated-flank','incompatible-flanks'),
    ('wrong-base','incompatible-flanks'),('floating-sill','unsupported-opening-extents')])
def test_missing_or_conflicting_surfaces_abstain(remove,expected):
    faces,pts,walls=observed()
    if remove=='lintel':
        faces=faces[(faces[:,0]<0)|(faces[:,0]>1.12)]
    elif remove=='right-pier':
        faces=faces[(faces[:,0]<=1.12)|(faces[:,1]>2.1)]
    elif remove=='disconnect-header':
        faces=faces[(faces[:,0]<.45)|(faces[:,0]>.75)]
    elif remove=='contradictory':
        faces=np.vstack([faces,[.55,1.20,.075]])
    elif remove=='rear-panel':
        faces=np.vstack([faces,[.55,1.20,-.075]])
    elif remove=='rotated-flank':
        walls[1]['yaw_degrees']=12.
    elif remove=='wrong-base':
        walls[1]['centre'][1]=1.8
    else:
        pts[2,1]=.2
    r=fit(faces,pts,walls)
    assert r['status']==expected


def test_repeated_observations_at_one_location_cannot_supply_second_hit():
    faces,pts,walls=observed()
    faces=faces[~((faces[:,0]>.29)&(faces[:,0]<.74)&(faces[:,1]>2.10))]
    faces=np.vstack([faces,np.repeat([[.50,2.40,.075]],20,axis=0)])
    assert fit(faces,pts,walls)['status']=='incomplete-wall-surface-support'


def test_linked_void_readback_in_world_coordinates_on_rotated_wall(tmp_path):
    import ifcopenshell
    from ifcopenshell.util.element import get_pset
    faces,pts,walls=observed()
    angle=np.deg2rad(37.)
    rot=np.array([[np.cos(angle),0,-np.sin(angle)],[0,1,0],[np.sin(angle),0,np.cos(angle)]])
    shift=np.array([3.,0,-6.4])
    for w in walls:
        w['centre']=(rot@w['centre']+shift).tolist()
        w['yaw_degrees']=37.
    c=fit(faces@rot.T+shift,pts@rot.T+shift,walls)
    assert c['status']=='review-candidate'
    assert c['coverage']['continuousHeader']['minPointsPerCell']>=2
    source={'sourcePlySha256':'1'*64,'sceneSha256':'2'*64,'sourceIfcSha256':'3'*64}
    path=tmp_path/'review.ifc'
    assembly.write_candidate(path,c,source,'synthetic-fixture','entry')
    native=assembly.readback(path,c,source)
    assert native['openingWidthMeters']==pytest.approx(1.12)
    assert native['openingHeightMeters']==pytest.approx(2.09)
    assert native['maximumCornerErrorMeters']<1e-7
    assert native['netWallVolumeM3']==pytest.approx(native['expectedNetWallVolumeM3'])
    model=ifcopenshell.open(str(path))
    assert len(model.by_type('IfcElement'))==2
    props=get_pset(model.by_type('IfcOpeningElement')[0],'Pset_BrainSNNProposal')
    assert props['Reviewed'] is False and props['PhysicalRobotValidated'] is False
    with pytest.raises(ValueError,match='source or review provenance'):
        assembly.readback(path,c,{**source,'sourceIfcSha256':'8'*64})
    changed=copy.deepcopy(c)
    changed['baseWorldYUp'][2]+=.05
    with pytest.raises(ValueError,match='world corners'):
        assembly.readback(path,changed,source)


def test_grounded_split_walls_record_raw_sill_and_preserve_soffit():
    faces, points, walls = observed()
    points[2, 1] = -.004
    fit_result = fit(faces, points, walls)
    assert fit_result['status'] == 'review-candidate'
    assert fit_result['observedLandmarksWorldYUp'] == points.tolist()
    assert fit_result['sillFit']['appliedOffsetMeters'] == pytest.approx(.004)
    assert fit_result['openingHeight'] == pytest.approx(2.10)
    points[2, 1] = -.011
    assert fit(faces, points, walls)['status'] == 'unsupported-opening-extents'
