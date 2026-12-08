import copy
import numpy as np
import pytest
from PIL import Image

from robotics.world_worker import dense_object_recovery as d
from robotics.world_worker.dense_detection_eval import evaluate,ap101
from scripts.world_dense_objects.authored_benchmark import run,fixture,authored_detector


def test_crop_coordinates_budgets_and_same_class_distinct_instances():
    image=Image.new("RGB",(640,512))
    plan=d.windows(image,256,.2,9,1_000_000)
    assert plan[0]==(0,0,640,512) and len(plan)<=9
    assert sum((X-x)*(Y-y) for x,y,X,Y in plan)<=1_000_000
    a=d.Candidate("bolt",.6,(10,10,20,20),np.ones((10,10),bool),False,0,[0])
    b=d.Candidate("bolt",.8,(10,10,20,20),np.ones((10,10),bool),False,1,[1])
    c=d.Candidate("bolt",.9,(21,10,31,20),np.ones((10,10),bool),False,1,[1])
    z=d.consolidate([a,b,c]);assert len(z)==2
    assert sorted(z[1].supporting)==[0,1]


def test_fragment_replacement_and_disagreement():
    a=d.Candidate("bolt",.6,(10,10,20,20),np.ones((10,10),bool),False,0,[0])
    b=d.Candidate("bolt",.99,(15,10,20,20),np.ones((10,5),bool),True,1,[1])
    c=d.Candidate("nut",.9,(10,10,20,20),np.ones((10,10),bool),False,2,[2])
    z=d.consolidate([a,b,c]);assert len(z)==2
    assert all(v.alternatives for v in z)
    assert next(v for v in z if v.label=="bolt").box==(10,10,20,20)


def test_dense_fixture_and_contract():
    result=run();a,b,*matched=result["rows"]
    assert result["objects"]==441
    assert b["metrics"]["overall"]["recall"]>a["metrics"]["overall"]["recall"]
    assert b["metrics"]["overall"]["recall"]>=.85
    assert b["metrics"]["overall"]["precision"]>=.85
    assert b["metrics"]["density"]["401+"]["groundTruth"]==441
    assert b["duplicatesSuppressed"]>0
    assert matched[0]["metrics"]["totalCalls"]==matched[1]["metrics"]["totalCalls"]==9
    assert matched[0]["metrics"]["totalInputPixels"]==matched[1]["metrics"]["totalInputPixels"]
    image,truth=fixture()
    r=d.recover(image,authored_detector,tile=512,max_calls=32,pixel_budget=16_000_000)
    with pytest.raises(ValueError,match="32-mask"):list(d.fusion_masks(r))
    r.update({"frameId":"dense-grid","imageSha256":truth["frames"][0]["imageSha256"]})
    bad=copy.deepcopy(r);bad["instances"][0]["runs"]=[[0,1000000]]
    with pytest.raises(ValueError):d.validate_frame(bad)
    with pytest.raises(ValueError,match="different|differs"):
        evaluate(truth,{"schema":d.SCHEMA,"frames":[{**r,"imageSha256":"a"*64}]})


def test_ap_interpolation_and_empty_class():
    assert ap101([],3)==0
    assert ap101([1,1],2)==1
    assert ap101([0,1],1)==.5
    assert ap101([1],0) is None


def test_invalid_shapes_and_budget():
    with pytest.raises(ValueError,match="dimensions"):
        d.recover(Image.new("RGB",(32,32)),lambda _: [("bolt",.8,np.zeros((2,2),bool))])
    with pytest.raises(ValueError):
        d.windows(Image.new("RGB",(512,512)),256,.2,2,100)
