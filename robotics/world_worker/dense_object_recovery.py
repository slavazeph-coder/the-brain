"""Budgeted full-frame + overlapping native-resolution instance-mask recovery.

An independent first-party implementation. A detector receives a PIL RGB crop and
yields (label, score, boolean mask). No upstream Splagent code, RF-ODv2 data,
remote model calls, automatic geometry creation or robot commands.
"""
from __future__ import annotations

import argparse
from dataclasses import dataclass, field
from hashlib import sha256
from io import BytesIO
import json
import math
import os
from pathlib import Path
import tempfile

import numpy as np
from PIL import Image

from robotics.world_worker import camera_frames, frame_mask_source

SCHEMA = "brainsnn.dense-object-evidence.v1"
MAX_PIXELS = 24_000_000
MAX_CANDIDATES = 4096
MAX_MASK_PIXELS = 64_000_000
MAX_INSTANCES = 1024
MAX_BYTES = 32 * 1024**2


def require(ok, message):
    if not ok:
        raise ValueError(message)


def starts(length, tile, overlap):
    if length <= tile:
        return [0]
    stride = max(1, int(tile * (1-overlap)))
    result = list(range(0, length-tile+1, stride))
    if result[-1] != length-tile:
        result.append(length-tile)
    return result


def windows(image, tile, overlap, max_calls, pixel_budget, policy="coverage"):
    """Predeclare a deterministic, image-only schedule; no ground truth is read.

    Full-frame pass always first. Adaptive coverage uses coarse texture and
    uncovered grid cells, rather than detector labels, to avoid truth leakage.
    Each requested pixel and call is charged; this is not measured FLOPs.
    """
    w,h=image.size
    require(type(tile) is int and 128<=tile<=1536 and type(max_calls) is int and 1<=max_calls<=64,
            "Invalid crop size or call budget.")
    require(type(overlap) in (float,int) and .1<=overlap<=.5 and type(pixel_budget) is int
            and w*h<=pixel_budget<=128_000_000, "Invalid overlap or pixel budget.")
    require(1<=w*h<=MAX_PIXELS and max(w,h)<=8192 and policy in ("coverage","raster"),
            "Invalid raster or schedule policy.")
    result=[(0,0,w,h)]
    if max_calls==1 or max(w,h)<=tile:
        return result
    crops=[(x,y,min(w,x+tile),min(h,y+tile))
           for y in starts(h,tile,overlap) for x in starts(w,tile,overlap)]
    require(len(crops)<=4096,"Too many possible crop windows; increase tile size.")
    # A bounded preview supplies texture and coverage, not detector predictions.
    preview=np.asarray(image.convert("L").resize((64,64),Image.Resampling.BILINEAR),dtype=float)
    energy=np.zeros((64,64),float)
    energy[:,1:]+=np.abs(np.diff(preview,axis=1))
    energy[1:,:]+=np.abs(np.diff(preview,axis=0))
    seen=np.zeros((64,64),bool)
    def bounds(box):
        x,y,X,Y=box
        return (slice(y*64//h,max(y*64//h+1,math.ceil(Y*64/h))),
                slice(x*64//w,max(x*64//w+1,math.ceil(X*64/w))))
    remaining=pixel_budget-w*h
    while crops and len(result)<max_calls:
        available=[c for c in crops if (c[2]-c[0])*(c[3]-c[1])<=remaining]
        if not available:
            break
        def rank(c):
            s=bounds(c)
            return (float((~seen[s]).mean()),float(energy[s].mean()),-c[1],-c[0])
        c=max(available,key=rank) if policy=="coverage" else available[0]
        crops.remove(c);result.append(c)
        seen[bounds(c)]=True
        remaining-=(c[2]-c[0])*(c[3]-c[1])
    return result


@dataclass
class Candidate:
    label: str
    score: float
    box: tuple
    pixels: np.ndarray
    partial: bool
    source: int
    supporting: list = field(default_factory=list)
    alternatives: set = field(default_factory=set)

    @property
    def area(self):
        return int(np.count_nonzero(self.pixels))


def intersection(a,b):
    x=max(a.box[0],b.box[0]);y=max(a.box[1],b.box[1])
    X=min(a.box[2],b.box[2]);Y=min(a.box[3],b.box[3])
    if X<=x or Y<=y:return 0
    ap=a.pixels[y-a.box[1]:Y-a.box[1],x-a.box[0]:X-a.box[0]]
    bp=b.pixels[y-b.box[1]:Y-b.box[1],x-b.box[0]:X-b.box[0]]
    return int(np.count_nonzero(ap & bp))


def consolidate(candidates):
    """Mask IoU, not box proximity, suppresses duplicate same-class instances.

    Crop-edge fragments can be replaced by an intact view only with substantial
    containment. Never union masks or resolve overlapping different classes.
    """
    chosen=[]
    for c in sorted(candidates,key=lambda v:(v.partial,-v.score,v.source,v.box,v.label)):
        duplicate=None
        for old in chosen:
            if old.label.casefold()!=c.label.casefold():continue
            n=intersection(c,old)
            if not n:continue
            ca,oa=c.area,old.area
            iou=n/(ca+oa-n)
            fragment=c.partial and not old.partial and n/ca>=.9 and ca/oa>=.2
            if iou>=.5 or fragment:
                duplicate=old;break
        if duplicate is not None:
            duplicate.supporting.append(c.source)
        else:
            chosen.append(c)
            require(len(chosen)<=MAX_INSTANCES,"Instance limit exceeded; use separate target vocabulary or smaller review regions.")
    # Retain label conflicts; the downstream fusion gate must not resolve them
    # by scores from differently sized crops.
    for i,a in enumerate(chosen):
        for b in chosen[i+1:]:
            if a.label.casefold()==b.label.casefold():continue
            n=intersection(a,b)
            if n and n/(a.area+b.area-n)>=.6:
                a.alternatives.add(b.label);b.alternatives.add(a.label)
    return chosen


def recover(image, detect, *, tile=512, overlap=.2, max_calls=32,
            pixel_budget=32_000_000, policy="coverage", labels=None):
    w,h=image.size
    require(1<=w*h<=MAX_PIXELS and max(w,h)<=8192,'Raster exceeds review limit.')
    image=image.convert("RGB")
    plan=windows(image,tile,overlap,max_calls,pixel_budget,policy)
    require(labels is None or isinstance(labels,(list,tuple)) and 1<=len(labels)<=128
            and all(isinstance(x,str) and 1<=len(x.strip())<=100 and x.isprintable() for x in labels),
            "Invalid target vocabulary.")
    selected=None if labels is None else {x.strip().casefold() for x in labels}
    candidates=[];retained_pixels=0;attempts=0;calls=[]
    for i,(x,y,X,Y) in enumerate(plan):
        crop=image.crop((x,y,X,Y))
        count=0;raw_count=0
        for label,score,mask in detect(crop):
            attempts+=1;raw_count+=1
            require(attempts<=MAX_CANDIDATES,"Detector candidate budget exhausted; no truncated inventory is published.")
            require(isinstance(label,str) and 1<=len(label.strip())<=100 and label.isprintable()
                    and type(score) in (float,int) and math.isfinite(score) and 0<=score<=1,
                    "Invalid detector label or score.")
            label=label.strip()
            a=np.asarray(mask)
            require(a.shape==(Y-y,X-x) and a.dtype==np.bool_,"Detector mask must bind the exact crop dimensions.")
            if selected is not None and label.casefold() not in selected:continue
            rows,cols=np.nonzero(a)
            if not len(rows):continue
            lx,ly,rx,ry=int(cols.min()),int(rows.min()),int(cols.max())+1,int(rows.max())+1
            partial=(x>0 and lx<=1 or y>0 and ly<=1 or X<w and rx>=X-x-1 or Y<h and ry>=Y-y-1)
            retained_pixels+=(rx-lx)*(ry-ly)
            require(retained_pixels<=MAX_MASK_PIXELS,"Retained mask memory budget exceeded.")
            candidates.append(Candidate(label,float(score),(x+lx,y+ly,x+rx,y+ry),
                                        a[ly:ry,lx:rx].copy(),bool(partial),i,[i]))
            count+=1
        calls.append({"id":i,"box":[x,y,X,Y],"candidateCount":count,"rawDetectorCount":raw_count,
                      "detectorCapMayBeReached":raw_count>=96,"pixels":(X-x)*(Y-y)})
    merged=consolidate(candidates)
    results=[]
    for i,c in enumerate(merged):
        results.append({"id":str(i+1),"label":c.label,"score":c.score,"box":list(c.box),
                        "area":c.area,"runs":frame_mask_source.mask_runs(c.pixels),
                        "partial":c.partial,"sourceCall":c.source,
                        "supportingCalls":sorted(set(c.supporting)),
                        "ambiguousLabels":sorted(c.alternatives)})
    return {"width":w,"height":h,"calls":calls,"inputPixels":sum(c["pixels"] for c in calls),
            "rawCandidates":len(candidates),"suppressedDuplicates":len(candidates)-len(results),
            "instances":results,"policy":policy,"inferenceBudget":{"calls":max_calls,"pixels":pixel_budget},
            "geometryVerified":False,"metricVerified":False,"dispatchAllowed":False}


def fusion_masks(result):
    """Explicit compatibility gate for the existing 32-mask per view fuser."""
    items=[x for x in result["instances"] if not x["partial"] and not x["ambiguousLabels"]]
    require(len(items)<=32,"Dense inventory exceeds the 32-mask fusion gate. Select target labels or separate regions; no masks silently discarded.")
    for item in items:
        x,y,X,Y=item["box"];patch=np.zeros((Y-y,X-x),bool)
        for at,n in item["runs"]:patch.flat[at:at+n]=True
        full=np.zeros((result["height"],result["width"]),bool)
        full[y:Y,x:X]=patch
        yield item["label"],full


def validate_frame(raw):
    """Validate exact boxes, crop support, confidence and RLE; no trust in claimed geometry."""
    require(isinstance(raw,dict) and type(raw.get("width")) is int and type(raw.get("height")) is int,
            "Missing frame dimensions.")
    w,h=raw["width"],raw["height"]
    require(w>0 and h>0 and w*h<=MAX_PIXELS and max(w,h)<=8192,"Invalid dimensions.")
    require(raw.get("geometryVerified") is False and raw.get("metricVerified") is False and raw.get("dispatchAllowed") is False,
            "Only reviewable 2-D evidence is supported.")
    calls=raw.get("calls")
    require(isinstance(calls,list) and 1<=len(calls)<=64 and raw.get("inputPixels")==sum(c.get("pixels",0) for c in calls),"Invalid call ledger.")
    for i,c in enumerate(calls):
        box=c.get("box")
        require(c.get("id")==i and isinstance(box,list) and len(box)==4 and all(type(v) is int for v in box),"Invalid crop ledger.")
        x,y,X,Y=box
        require(0<=x<X<=w and 0<=y<Y<=h and c["pixels"]==(X-x)*(Y-y),"Invalid crop coordinates.")
    require(calls[0]["box"]==[0,0,w,h],"Missing full-frame pass.")
    budget=raw.get("inferenceBudget")
    require(isinstance(budget,dict) and type(budget.get("calls")) is int and len(calls)<=budget["calls"]<=64
            and type(budget.get("pixels")) is int and raw["inputPixels"]<=budget["pixels"]<=128_000_000,"Invalid inference budget.")
    items=raw.get("instances");require(isinstance(items,list) and len(items)<=MAX_INSTANCES,"Invalid instance count.")
    ids=set()
    for item in items:
        key,label,score=item.get("id"),item.get("label"),item.get("score")
        require(isinstance(key,str) and 1<=len(key)<=100 and key not in ids and isinstance(label,str)
                and 1<=len(label)<=100 and label.isprintable() and type(score) in (float,int)
                and math.isfinite(score) and 0<=score<=1,"Invalid instance identity or score.")
        ids.add(key)
        box=item.get("box")
        require(isinstance(box,list) and len(box)==4 and all(type(v) is int for v in box),"Invalid instance box.")
        x,y,X,Y=box;require(0<=x<X<=w and 0<=y<Y<=h,"Instance outside image.")
        src=item.get("sourceCall");support=item.get("supportingCalls")
        require(type(src) is int and 0<=src<len(calls) and isinstance(support,list) and src in support
                and all(type(k) is int and 0<=k<len(calls) for k in support),"Invalid crop evidence reference.")
        a,b,A,B=calls[src]["box"];require(a<=x<X<=A and b<=y<Y<=B,"Mask extends outside its source crop.")
        require(type(item.get("partial")) is bool and isinstance(item.get("ambiguousLabels"),list)
                and all(isinstance(k,str) and 1<=len(k)<=100 for k in item["ambiguousLabels"]),"Invalid evidence flags.")
        end=0;area=0;runs=item.get("runs")
        require(isinstance(runs,list) and 1<=len(runs)<=200000,"Invalid mask runs.")
        for run in runs:
            require(isinstance(run,list) and len(run)==2 and all(type(v) is int for v in run),"Invalid run.")
            at,n=run;require(end<=at and n>0 and at+n<=(X-x)*(Y-y),"Mask run outside box.")
            end=at+n;area+=n
        require(item.get("area")==area,"Mask area mismatch.")
    return raw


def build_job(job,out,detect,producer,frame_ids,**options):
    root=camera_frames._root(job);path=camera_frames._path(root,"output/camera-frames.json")
    digest=camera_frames._digest(path);ledger=camera_frames.load_record(root)
    require(isinstance(producer,str) and 1<=len(producer)<=200 and producer.isprintable(),"Invalid producer.")
    require(1<=len(frame_ids)<=16 and len(set(frame_ids))==len(frame_ids),"Choose 1–16 exact registered frames.")
    views={v["frame_id"]:v for v in ledger["frames"]}
    require(all(i in views for i in frame_ids),"Unknown camera frame ID.")
    frames=[];encoded_bytes=2048
    for key in frame_ids:
        info=views[key]["image"];p=camera_frames._path(root,info["name"])
        with p.open("rb") as stream:data=stream.read(info["bytes"]+1)
        require(len(data)==info["bytes"] and sha256(data).hexdigest()==info["sha256"],"Retained image changed.")
        with Image.open(BytesIO(data)) as opened:
            require(opened.size==(info["width"],info["height"]),"Image dimensions changed.")
            r=recover(opened,detect,**options)
        r.update({"frameId":key,"imageSha256":info["sha256"]})
        validate_frame(r)
        encoded_bytes+=len(json.dumps(r,separators=(",",":"),allow_nan=False).encode())
        require(encoded_bytes<=MAX_BYTES,"Dense evidence exceeds 32 MiB; select fewer views.")
        frames.append(r)
    require(camera_frames._digest(path)==digest,"Camera ledger changed during detection.")
    result={"schema":SCHEMA,"origin":"registered-camera","ledgerSha256":digest,"producer":producer,
            "frames":frames,"geometryVerified":False,"metricVerified":False,"dispatchAllowed":False}
    atomic_json(out,result)
    return result


def atomic_json(out,value):
    out=Path(out)
    payload=json.dumps(value,separators=(",",":"),allow_nan=False).encode()
    require(len(payload)<=MAX_BYTES,"Evidence exceeds byte limit.")
    with tempfile.NamedTemporaryFile(dir=out.parent,delete=False) as f:
        name=f.name;f.write(payload)
    try:os.link(name,out)
    finally:os.unlink(name)


def main():
    from robotics.world_worker.instance_mask_detector import scored_detector,WEIGHT_SHA256
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--job",type=Path,required=True);p.add_argument("--out",type=Path,required=True)
    p.add_argument("--weights",type=Path,required=True);p.add_argument("--frame-id",action="append",required=True)
    p.add_argument("--label",action="append");p.add_argument("--score",type=float,default=.35)
    p.add_argument("--tile",type=int,default=512);p.add_argument("--calls",type=int,default=32)
    p.add_argument("--pixels",type=int,default=32_000_000)
    a=p.parse_args()
    detect=scored_detector(a.weights,a.score,max_detections=96)
    build_job(a.job,a.out,detect,"Mask R-CNN COCO_V1 "+WEIGHT_SHA256+" score "+str(a.score),a.frame_id,
              tile=a.tile,max_calls=a.calls,pixel_budget=a.pixels,labels=a.label)
if __name__=="__main__":main()
