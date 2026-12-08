"""Independent dense-detection scorer. Fixed scene splits, source hashes, AP50/AP75.

COCO-style 101-point interpolation over declared classes with GT support;
size strata use GT dimensions and ignore matching excluded GT. Not RF-ODv2.
"""
import argparse
from hashlib import sha256
import json
import math
from pathlib import Path

from robotics.world_worker.dense_object_recovery import validate_frame,require,atomic_json

SIZES=("tiny","small","medium","large")
DENSITIES=("1-50","51-100","101-400","401+")


def size(box,w,h):
    extent=min((box[2]-box[0])/w,(box[3]-box[1])/h)
    return "tiny" if extent<.01 else "small" if extent<.03 else "medium" if extent<.10 else "large"


def density(n):
    return "1-50" if n<=50 else "51-100" if n<=100 else "101-400" if n<=400 else "401+"


def iou(a,b):
    inter=max(0,min(a[2],b[2])-max(a[0],b[0]))*max(0,min(a[3],b[3])-max(a[1],b[1]))
    return inter/((a[2]-a[0])*(a[3]-a[1])+(b[2]-b[0])*(b[3]-b[1])-inter)


def ap101(pairs,n):
    if n==0:return None
    if not pairs:return 0.0
    tp=0;recall=[];precision=[]
    for rank,t in enumerate(pairs,1):
        tp+=t;recall.append(tp/n);precision.append(tp/rank)
    # precision envelope with all 101 recall levels, including unreachable ones
    for i in range(len(precision)-2,-1,-1):
        precision[i]=max(precision[i],precision[i+1])
    j=0;value=0
    for k in range(101):
        while j<len(recall) and recall[j]+1e-12<k/100:j+=1
        if j<len(recall):value+=precision[j]
    return value/101


def evaluate(truth,predictions,threshold=.5):
    require(truth.get("schema")=="brainsnn.dense-detection-truth.v1" and truth.get("origin") in ("authored","recorded")
            and truth.get("frozen") is True,"Frozen ground-truth manifest required.")
    require(predictions.get("schema")=="brainsnn.dense-object-evidence.v1","Unexpected predictions.")
    require(threshold in (.5,.75),"Only fixed IoU .50 or .75 supported.")
    frames=truth.get("frames");classes=truth.get("classes")
    require(isinstance(frames,list) and 1<=len(frames)<=2048 and isinstance(classes,list)
            and 1<=len(classes)<=256 and all(isinstance(c,str) and c.strip() for c in classes)
            and len(set(classes))==len(classes),"Invalid evaluation manifest.")
    scene_splits={};by_id={}
    for f in frames:
        key,scene,split=f.get("frameId"),f.get("sceneId"),f.get("split")
        require(isinstance(key,str) and key and key not in by_id and isinstance(scene,str) and scene
                and split in ("train","validation","test"),"Invalid frame or scene split.")
        require(scene not in scene_splits or scene_splits[scene]==split,"Scene leakage across splits.")
        scene_splits[scene]=split;by_id[key]=f
        w,h=f["width"],f["height"]
        require(type(w) is int and type(h) is int and w>0 and h>0,"Invalid truth dimensions.")
        digest=f.get("imageSha256")
        require(isinstance(digest,str) and len(digest)==64 and all(x in "0123456789abcdef" for x in digest),"Missing truth image hash.")
        objects=f.get("objects")
        require(isinstance(objects,list) and len(objects)<=4096,"Invalid truth objects.")
        ids=set()
        for obj in objects:
            b=obj.get("box");oid=obj.get("id")
            require(isinstance(oid,str) and oid not in ids and obj.get("label") in classes and isinstance(b,list)
                    and len(b)==4 and all(type(v) is int for v in b),"Invalid truth instance.")
            ids.add(oid)
            require(0<=b[0]<b[2]<=w and 0<=b[1]<b[3]<=h,"Truth box outside source.")
    test={k:v for k,v in by_id.items() if v["split"]=="test"}
    require(test,"No held-out test scenes.")
    pred={}
    for f in predictions["frames"]:
        key=f.get("frameId")
        require(key in test and key not in pred,"Prediction set must contain each test frame exactly once.")
        validate_frame(f);t=test[key]
        require(f["imageSha256"]==t["imageSha256"] and (f["width"],f["height"])==(t["width"],t["height"]),"Prediction source differs from ground truth.")
        require(all(o["label"] in classes for o in f["instances"]),"Prediction outside fixed vocabulary.")
        pred[key]=f
    require(set(pred)==set(test),"Missing held-out frames, including empty predictions.")
    def stratum(frame_keys,band=None):
        values=[];micro_tp=micro_fp=total=0;labels=[]
        for label in classes:
            targets={};ignored={};used={}
            for key in frame_keys:
                f=test[key];active=[];other=[]
                for obj in f["objects"]:
                    if obj["label"]!=label:continue
                    (active if band is None or size(obj["box"],f["width"],f["height"])==band else other).append(obj)
                targets[key]=active;ignored[key]=other;used[key]=set()
            n=sum(map(len,targets.values()));total+=n;ordered=[]
            for key in frame_keys:
                for p in pred[key]["instances"]:
                    if p["label"]==label:ordered.append((p,key))
            ordered.sort(key=lambda z:(-z[0]["score"],z[1],z[0]["id"]))
            hits=[]
            for p,key in ordered:
                possible=[(iou(p["box"],o["box"]),i) for i,o in enumerate(targets[key]) if i not in used[key]]
                v,i=max(possible,default=(0,-1))
                if v>=threshold:
                    used[key].add(i);hits.append(1);continue
                # Excluded GT can absorb a matched prediction, but duplicates of
                # active GT remain false positives, even if predicted size differs.
                active_overlap=any(iou(p["box"],o["box"])>=threshold for o in targets[key])
                if not active_overlap and any(iou(p["box"],o["box"])>=threshold for o in ignored[key]):continue
                f=test[key]
                if band is not None and not active_overlap and size(p["box"],f["width"],f["height"])!=band:continue
                hits.append(0)
            tp=sum(hits);fp=len(hits)-tp;micro_tp+=tp;micro_fp+=fp
            ap=ap101(hits,n)
            if ap is not None:values.append(ap)
            labels.append({"label":label,"groundTruth":n,"tp":tp,"fp":fp,"ap":ap})
        return {"groundTruth":total,"tp":micro_tp,"fp":micro_fp,"fn":total-micro_tp,
                "recall":micro_tp/total if total else None,
                "precision":micro_tp/(micro_tp+micro_fp) if micro_tp+micro_fp else None,
                "mAP":sum(values)/len(values) if values else None,"classes":labels}
    keys=sorted(test)
    return {"schema":"brainsnn.dense-detection-evaluation.v1","origin":truth["origin"],"iou":threshold,
            "frames":len(test),"scenes":len({f["sceneId"] for f in test.values()}),
            "overall":stratum(keys),"size":{b:stratum(keys,b) for b in SIZES},
            "density":{b:stratum([k for k in keys if density(len(test[k]["objects"]))==b]) for b in DENSITIES},
            "totalCalls":sum(len(f["calls"]) for f in pred.values()),
            "totalInputPixels":sum(f["inputPixels"] for f in pred.values()),
            "qualification":"2-D box evaluation; not segmentation, metric geometry, real-world safety or RF-ODv2 score."}


def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("truth",type=Path)
    p.add_argument("predictions",type=Path);p.add_argument("out",type=Path);a=p.parse_args()
    def load(path):
        require(path.stat().st_size<=32*1024**2,"Manifest exceeds byte limit.")
        return json.loads(path.read_text(encoding="utf-8"))
    truth,pred=load(a.truth),load(a.predictions)
    result={"ap50":evaluate(truth,pred,.5),"ap75":evaluate(truth,pred,.75),
            "truthSha256":sha256(a.truth.read_bytes()).hexdigest(),"predictionsSha256":sha256(a.predictions.read_bytes()).hexdigest()}
    atomic_json(a.out,result)
if __name__=="__main__":main()
