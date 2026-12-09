import importlib.util
import hashlib
from pathlib import Path
import numpy as np
import cv2
import pytest

ROOT=Path(__file__).resolve().parents[2]
spec=importlib.util.spec_from_file_location("rgbd_constraints",ROOT/"scripts/world-spatial-refine/rgbd_constraints.py")
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)

def test_proper_rigid_transform_and_robust_rejection():
    rng=np.random.default_rng(34)
    b=rng.uniform(-1,1,(200,3))
    theta=.32
    r=np.array([[np.cos(theta),-np.sin(theta),0],[np.sin(theta),np.cos(theta),0],[0,0,1]])
    t=np.array([.1,-.04,.03])
    a=b@r.T+t
    a[:20]+=rng.uniform(.3,.8,(20,3))
    rr,tt,stats=m.robust_relative(a,b,.02,9)
    assert np.allclose(rr,r,atol=1e-9) and np.allclose(tt,t,atol=1e-9)
    assert np.allclose(m.rotation_to_quat(rr),[0,0,np.sin(theta/2),np.cos(theta/2)],atol=1e-9)
    assert stats["checkInlierFraction"]>=.65
    with pytest.raises(ValueError,match="Degenerate"):
        m.rigid(np.zeros((10,3)),np.zeros((10,3)))

def fixture(tmp):
    # Authored textured, translated planar target with known depth. Actual ORB,
    # reciprocal descriptors and 3-D RANSAC execute; not physical RGB-D data.
    rng=np.random.default_rng(9)
    gray=rng.integers(0,256,(300,400),dtype=np.uint8)
    gray=cv2.GaussianBlur(gray,(3,3),0)
    depth=np.full(gray.shape,1000,dtype=np.uint16)
    def put(name,im):
        p=tmp/name;assert cv2.imwrite(str(p),im)
        return {"file":name,"sha256":hashlib.sha256(p.read_bytes()).hexdigest()}
    rows=[]
    for i in range(4):
        shifted=cv2.warpAffine(gray,np.float32([[1,0,-i*8],[0,1,0]]),(400,300))
        rows.append({"id":f"f{i}","sessionId":"s1" if i<2 else "s2",
                     "rgbTimestampMs":i*100,"depthTimestampMs":i*100,
                     "rgb":put(f"rgb{i}.png",shifted),"depth":put(f"depth{i}.png",depth),
                     "initialPosition":[i*.025,0,0],"initialQuaternion":[0,0,0,1]})
    return {"schema":m.SCHEMA,"origin":"authored","graphId":"test","anchorId":"f0",
            "scaleReference":"authored-depth","rectifiedRegistered":True,
            "depthUnitM":.001,"maxSkewMs":10,"ransacThresholdM":.025,
            "camera":{"fx":400,"fy":400,"cx":199.5,"cy":149.5},
            "frames":rows,"pairs":[{"from":f"f{i}","to":f"f{j}","split":"fit" if j==i+1 else "holdout"}
                                 for i in range(4) for j in range(i+1,4)]}

def test_actual_image_to_fixed_constraint_and_holdout(tmp_path):
    manifest=fixture(tmp_path)
    graph,audit=m.build(tmp_path,manifest)
    assert audit["fitConnected"] and audit["acceptedFit"]==3 and audit["acceptedHoldout"]==3
    assert graph["origin"]=="authored" and not audit["metricVerified"]
    for edge in graph["edges"]:
        d=int(edge["to"][1:])-int(edge["from"][1:])
        assert np.allclose(edge["translation"],[d*.02,0,0],atol=.012)
    # Initial pose edits cannot affect image measurements.
    manifest["frames"][1]["initialPosition"]=[5,2,1]
    second,_=m.build(tmp_path,manifest)
    assert second["edges"]==graph["edges"]
    manifest["frames"][0]["rgb"]["sha256"]="0"*64
    with pytest.raises(ValueError,match="digest"):
        m.build(tmp_path,manifest)

def test_no_graph_when_fit_disconnected(tmp_path):
    manifest=fixture(tmp_path)
    manifest["pairs"]=[p for p in manifest["pairs"] if p["from"]!="f1" or p["to"]!="f2"]
    graph,audit=m.build(tmp_path,manifest)
    assert graph is None and not audit["fitConnected"] and "f3" in audit["unconnectedFrames"]
