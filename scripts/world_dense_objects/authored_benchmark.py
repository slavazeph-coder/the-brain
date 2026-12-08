"""Deterministic authored dense-image contract benchmark, NOT real ML performance."""
import argparse
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
from time import perf_counter
import numpy as np
from PIL import Image
import cv2

from robotics.world_worker.dense_object_recovery import recover, atomic_json
from robotics.world_worker.dense_detection_eval import evaluate


def fixture():
    w=h=2048
    raster=np.zeros((h,w,3),np.uint8)
    objects=[]
    for row in range(21):
        for col in range(21):
            x=27+col*95;y=27+row*95
            raster[y:y+8,x:x+8,0]=255
            objects.append({"id":str(len(objects)+1),"label":"marker","box":[x,y,x+8,y+8]})
    image=Image.fromarray(raster)
    stream=BytesIO();image.save(stream,format="PNG")
    digest=sha256(stream.getvalue()).hexdigest()
    truth={"schema":"brainsnn.dense-detection-truth.v1","origin":"authored","frozen":True,"classes":["marker"],
           "frames":[{"frameId":"dense-grid","sceneId":"authored-dense","split":"test","width":w,"height":h,"imageSha256":digest,"objects":objects}]}
    return image,truth


def authored_detector(image):
    # Emulate a fixed 256-pixel input detector's inability to resolve undersampled
    # markers. The exact same procedure is used on full frames and crops.
    w,h=image.size;scale=min(1.,256/max(w,h))
    small=np.asarray(image.resize((max(1,round(w*scale)),max(1,round(h*scale))),Image.Resampling.NEAREST))
    foreground=(small[:,:,0]>200).astype(np.uint8)
    n,labels,stats,_=cv2.connectedComponentsWithStats(foreground)
    for k in range(1,n):
        if stats[k,cv2.CC_STAT_AREA]<4:continue
        mask=Image.fromarray(((labels==k)*255).astype(np.uint8)).resize((w,h),Image.Resampling.NEAREST)
        yield "marker",.9,np.asarray(mask)>0


def run():
    image,truth=fixture();f=truth["frames"][0];rows=[]
    for mode,calls,policy in (("full-frame",1,"raster"),("coverage-crops",32,"coverage"),
                              ("uniform-budget-9",9,"raster"),("coverage-budget-9",9,"coverage")):
        t=perf_counter()
        result=recover(image,authored_detector,tile=512,max_calls=calls,pixel_budget=16_000_000,policy=policy)
        result.update({"frameId":f["frameId"],"imageSha256":f["imageSha256"]})
        pred={"schema":"brainsnn.dense-object-evidence.v1","origin":"authored","frames":[result]}
        report=evaluate(truth,pred,.5)
        rows.append({"mode":mode,"runtimeSeconds":perf_counter()-t,"metrics":report,
                     "detections":len(result["instances"]),"duplicatesSuppressed":result["suppressedDuplicates"]})
    return {"schema":"brainsnn.dense-authored-contract-study.v1","objects":len(f["objects"]),"rows":rows,
            "qualification":"Authored marker fixture, fixed-resolution toy backend. Full-frame versus full-crop costs differ; uniform and coverage budget-9 conditions share identical call/pixel ceilings. No real model or external leaderboard comparison."}


if __name__=="__main__":
    p=argparse.ArgumentParser();p.add_argument("out",type=Path);a=p.parse_args()
    report=run();atomic_json(a.out,report)
    print(json.dumps({"objects":report["objects"],"rows":[{"mode":r["mode"],"recall":r["metrics"]["overall"]["recall"],
          "mAP50":r["metrics"]["overall"]["mAP"],"calls":r["metrics"]["totalCalls"],"pixels":r["metrics"]["totalInputPixels"],
          "detections":r["detections"],"duplicates":r["duplicatesSuppressed"]} for r in report["rows"]]}))
