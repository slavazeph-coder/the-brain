"""Exact-raster depth calibration and cross-view filtering; authored fixtures."""
from pathlib import Path
import sys

import numpy as np
import pytest

sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'scripts/world-mesh-fusion'))
import from_ledger as depth_bridge


def test_spatial_holdout_recovers_inverse_depth_and_rejects_bad_alignment():
    yy,xx = np.indices((80,80))
    reference = 1.+xx/80+yy/160
    disparity = (1/reference-.15)/.7
    depth,stats = depth_bridge.calibrate(disparity,reference)
    assert stats['heldOutAnchors'] >= 12
    np.testing.assert_allclose(depth,reference,rtol=1e-6)
    hold = ((yy//8)*3+xx//8)%5==0
    broken = disparity.copy()
    broken[hold] += .5
    depth,stats = depth_bridge.calibrate(broken,reference)
    assert depth is None
    assert stats['status']=='held-out-alignment-rejected'


def test_projected_anchors_keep_nearest_and_skip_behind_camera():
    f = dict(worldFromCamera=np.eye(4).tolist(),fx=10,fy=10,cx=2,cy=2,width=5,height=5)
    points = np.array([[0,0,1],[0,0,2],[0,0,-1],[100,0,1]])
    z = depth_bridge.anchors(points,f)
    assert z[2,2]==1 and np.isfinite(z).sum()==1


def test_multi_view_support_rejects_duplicate_and_disagreeing_poses():
    pose = np.eye(4)
    other = pose.copy()
    other[0,3] = .1
    k = (20,20,15.5,11.5)
    z = np.full((24,32),2.)
    a = ('a',z,k,pose)
    b = ('b',z,k,other)
    assert np.isfinite(depth_bridge.confirm(a,[a,b])).sum()>600
    assert not np.isfinite(depth_bridge.confirm(a,[a,('b',z,k,pose)])).any()
    assert not np.isfinite(depth_bridge.confirm(a,[a,('b',z*2,k,other)])).any()
