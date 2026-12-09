#!/usr/bin/env python3
"""Held-out multi-camera qualification. Local data only, source manifests remain operator-declared.
No qualification by fixture or by self-reported runtime status; independent references required.
"""
import argparse
import math
from pathlib import Path
import numpy as np
import cv2
from world_native_multiview import read, write, checked, child, capture, authorization, require, sha

def receipt(ref,schema):
    p=Path(checked(ref["file"],ref["sha256"]))
    value=read(p)
    require(value.get("schema")==schema,"incorrect receipt type")
    return value,p.parent

def stats(x):
    require(len(x)>0,"no independent observations")
    v=np.array(x,dtype=float)
    require(np.isfinite(v).all(),"nonfinite metric")
    return dict(count=len(x),mean=float(v.mean()),median=float(np.median(v)),p95=float(np.percentile(v,95)))

def qualify(job):
    authorization(job,pose=True)
    require(job.get("recordingKind")=="real-authorized-multicamera","real recording declaration required; not a synthetic fixture")
    require(job.get("independentReference") is True,"independent reference annotations required")
    reference=read(checked(job["reference"],job["referenceSha256"]))
    require(reference.get("schema")=="brainsnn.native-heldout-reference.v1","reference schema required")
    require(reference.get("recordingId")==job["recordingId"],"recording reference mismatch")
    require(3<=len(job["views"])<=8,"minimum three cameras")
    capture_map={};seg={};poses={};calib={};texture_map={}
    for view in job["views"]:
        cp=Path(checked(view["capture"]["file"],view["capture"]["sha256"]))
        cap,root=capture(cp)
        checked(view["video"],cap["sourceSha256"])
        c=cap["cameraId"]
        require(c not in capture_map,"duplicate camera")
        s,sr=receipt(view["sam"],"brainsnn.native-sam.v1")
        p,pr=receipt(view["pose"],"brainsnn.native-rtmw.v1")
        ca,cr=receipt(view["calibration"],"brainsnn.native-calibration.v1")
        require(s["cameraId"]==p["cameraId"]==ca["camera"]["id"]==c and s["sourceSha256"]==p["sourceSha256"]==ca["camera"]["sourceSha256"]==cap["sourceSha256"],"receipt not bound to source")
        require(ca["roomSha256"]==job["roomSha256"] and ca["passed"] is True,"calibration not passed")
        require(s["checkpointSha256"]==job["samCheckpointSha256"] and p["checkpointSha256"]==job["poseCheckpointSha256"],"model weights do not match predeclared run")
        frame_map={f["index"]:f for f in cap["frames"]}
        for result in (s,p):
            require(len(result["frames"])==len(frame_map),"missing inference frames")
            require(len({x["index"] for x in result["frames"]})==len(frame_map),"duplicated inference frames")
            for f in result["frames"]:
                require(f["frameSha256"]==frame_map[f["index"]]["frameSha256"],"inference frame digest mismatch")
        capture_map[c]=(cap,frame_map)
        seg[c]=(s,sr);poses[c]=p;calib[c]=ca
    require(len({c[0]["sourceSha256"] for c in capture_map.values()})==len(capture_map),"duplicate video source")
    # Annotation matching may select a local mask ID but never select by maximizing IoU.
    ious=[];pck=[];pixel=[];sync=[];spatial=[];texture=[];texture_coverage=[]
    mask_keys=set();joint_keys=set();sync_keys=set();world_keys=set();texture_keys=set()
    mask_cameras=set();joint_cameras=set();sync_cameras=set()
    for row in reference["masks"]:
        c=row["cameraId"];idx=row["index"];key=(c,idx,row["objectId"]);require(key not in mask_keys,"duplicate mask reference");mask_keys.add(key);mask_cameras.add(c)
        cap,fs=capture_map[c];f=fs[idx];require(row["frameSha256"]==f["frameSha256"],"mask reference frame mismatch")
        sr,root=seg[c]
        actual=next(x for x in sr["frames"] if x["index"]==idx)
        expected=cv2.imread(checked(row["mask"],row["sha256"]),cv2.IMREAD_GRAYSCALE)
        require(expected is not None and expected.shape==(f["height"],f["width"]) and np.isin(expected,[0,255]).all() and np.any(expected),"reference binary mask required")
        matches=[m for m in actual["masks"] if m["objectId"]==row["objectId"]]
        if not matches:
            ious.append(0.);continue
        require(len(matches)==1,"duplicate candidate mask")
        m=matches[0];candidate=cv2.imread(checked(child(root,m["file"]),m["sha256"]),cv2.IMREAD_GRAYSCALE)
        require(candidate is not None and candidate.shape==expected.shape and np.isin(candidate,[0,255]).all(),"invalid candidate mask")
        a=expected>127;b=candidate>127
        ious.append(float(np.count_nonzero(a&b)/np.count_nonzero(a|b)))
    for row in reference["joints2d"]:
        c=row["cameraId"];idx=row["index"];j=row["joint"];key=(c,idx,j);require(key not in joint_keys,"duplicate pose reference");joint_keys.add(key);joint_cameras.add(c)
        require(type(j) is int and 0<=j<133,"joint index")
        f=capture_map[c][1][idx];require(row["frameSha256"]==f["frameSha256"],"pose reference frame mismatch")
        pred=next(x for x in poses[c]["frames"] if x["index"]==idx)
        scale=float(row["personScalePx"]);require(math.isfinite(scale) and scale>0,"positive independent person scale required")
        target=np.asarray(row["pixel"],dtype=float);require(target.shape==(2,) and np.isfinite(target).all() and 0<=target[0]<f["width"] and 0<=target[1]<f["height"],"invalid reference joint")
        if pred["scores"][j]<job["thresholds"]["minPoseScore"]:
            pck.append(0.);continue
        d=float(np.linalg.norm(np.asarray(pred["keypoints"][j])-target))
        pixel.append(d);pck.append(float(d/scale<=job["thresholds"]["pckFraction"]))
    for row in reference["timing"]:
        c=row["cameraId"];idx=row["index"];key=(c,idx);require(key not in sync_keys,"duplicate timing reference");sync_keys.add(key);sync_cameras.add(c)
        f=capture_map[c][1][idx];require(row["frameSha256"]==f["frameSha256"],"timing frame mismatch")
        sync.append(abs(f["videoTimeS"]-calib[c]["camera"]["offsetS"]-float(row["independentMasterTimeS"]))*1000)
    report=read(checked(job["report"],job["reportSha256"]))
    require(report["schema"]=="brainsnn.multiview-report.v1" and report["roomSha256"]==job["roomSha256"],"spatial report mismatch")
    require({c["id"]:c["sourceSha256"] for c in report["cameras"]}=={c:x[0]["sourceSha256"] for c,x in capture_map.items()},"spatial report source mismatch")
    report_frames={round(x["timeS"],6):x for x in report["frames"]}
    for row in reference["joints3d"]:
        key=(round(float(row["timeS"]),6),row["jointId"]);require(key not in world_keys,"duplicate 3D reference");world_keys.add(key)
        target=np.asarray(row["pointM"],dtype=float);require(target.shape==(3,) and np.isfinite(target).all(),"invalid 3D reference")
        frame=report_frames.get(key[0]);pred=next((p for p in frame["points"] if p["id"]==key[1]),None) if frame else None
        if pred and pred.get("pointM") is not None:
            spatial.append(float(np.linalg.norm(np.asarray(pred["pointM"])-target)))
    for v in job["textures"]:
        tr,root=receipt(v,"brainsnn.native-texture.v1")
        k=round(tr["timeS"],6);require(k not in texture_map and tr["roomSha256"]==job["roomSha256"],"duplicate or mismatched atlas")
        require(all(x["cameraId"] in capture_map and x["frameSha256"] in {f["frameSha256"] for f in capture_map[x["cameraId"]][1].values()} for x in tr["views"]),"atlas source mismatch")
        texture_map[k]=(tr,root)
    for row in reference["textures"]:
        k=round(float(row["timeS"]),6);require(k not in texture_keys,"duplicate texture reference");texture_keys.add(k)
        tr,root=texture_map[k]
        require(row["geometrySha256"]==tr["geometrySha256"],"atlas geometry mismatch")
        require(row["holdoutCameraId"] in capture_map and row["holdoutCameraId"] not in {v["cameraId"] for v in tr["views"]},"texture reference must use held-out camera")
        require(row["frameSha256"] in {f["frameSha256"] for f in capture_map[row["holdoutCameraId"]][1].values()},"texture holdout frame mismatch")
        a=cv2.imread(checked(child(root,"atlas.png"),tr["atlasSha256"]),cv2.IMREAD_UNCHANGED)
        b=cv2.imread(checked(row["atlas"],row["sha256"]),cv2.IMREAD_UNCHANGED)
        require(a is not None and b is not None and a.shape==b.shape and a.ndim==3 and a.shape[2]==4,"RGBA reference atlas required")
        ref=b[:,:,3]>0;both=(a[:,:,3]>0)&ref
        require(ref.any(),"empty texture reference")
        texture_coverage.append(float(both.sum()/ref.sum()))
        if both.any():
            # RGB MAE across covered reference texels. Missing texels counted separately in coverage.
            texture.append(float(np.mean(np.abs(a[both,:3].astype(float)-b[both,:3].astype(float)))))
    # Prevent a tiny cherry-picked frame from qualifying the overall system.
    require(len(ious)>=15 and len(mask_cameras)>=3 and len(pck)>=100 and len(joint_cameras)>=3 and len(sync)>=15 and len(sync_cameras)>=3 and len(world_keys)>=30 and len(texture_keys)>=5,"insufficient independent reference coverage")
    require(len({(c,i) for c,i,_ in mask_keys})>=15 and len({(c,i) for c,i,_ in joint_keys})>=15 and len({k[0] for k in world_keys})>=5,"insufficient temporal reference coverage")
    m=dict(maskIoU=stats(ious),pck=float(np.mean(pck)),posePixels=stats(pixel) if pixel else None,timingMs=stats(sync),worldErrorM=stats(spatial) if spatial else None,worldCoverage=len(spatial)/len(world_keys),textureMAE=stats(texture) if texture else None,textureCoverage=stats(texture_coverage),calibrationHoldoutP95Px={c:v["holdoutP95Px"] for c,v in calib.items()})
    t=job["thresholds"]
    require(all(type(t[k]) in (int,float) and math.isfinite(t[k]) for k in ("minMaskIoU","minPCK","maxSyncMs","minWorldCoverage","maxWorldP95M","minTextureCoverage","maxTextureMAE","maxCalibrationPx","minPoseScore","pckFraction")),"predeclared finite thresholds required")
    require(.5<=t["minMaskIoU"]<=1 and .5<=t["minPCK"]<=1 and 0<t["maxSyncMs"]<=50 and .5<=t["minWorldCoverage"]<=1 and 0<t["maxWorldP95M"]<=.2 and .5<=t["minTextureCoverage"]<=1 and 0<t["maxTextureMAE"]<=50 and 0<t["maxCalibrationPx"]<=5 and 0<t["minPoseScore"]<=1 and 0<t["pckFraction"]<=.2,"thresholds outside qualification policy")
    gates=dict(mask=m["maskIoU"]["mean"]>=t["minMaskIoU"],pose=m["pck"]>=t["minPCK"],timing=m["timingMs"]["p95"]<=t["maxSyncMs"],world=m["worldErrorM"] is not None and m["worldCoverage"]>=t["minWorldCoverage"] and m["worldErrorM"]["p95"]<=t["maxWorldP95M"],texture=m["textureMAE"] is not None and m["textureCoverage"]["mean"]>=t["minTextureCoverage"] and m["textureMAE"]["mean"]<=t["maxTextureMAE"],calibration=max(m["calibrationHoldoutP95Px"].values())<=t["maxCalibrationPx"])
    return dict(schema="brainsnn.native-heldout-qualification.v1",recordingId=job["recordingId"],referenceSha256=job["referenceSha256"],reportSha256=job["reportSha256"],inputsSha256=job["manifestSha256"],thresholds=t,metrics=m,gates=gates,passedNumericGates=all(gates.values()),reviewRequired=True,fieldSafetyCertified=False,realSourceIndependentlyAuthenticated=False,limits=["Source authenticity, independence of annotations, consent, and model license must be reviewed; numeric pass alone is not production release."])

if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("manifest",type=Path);p.add_argument("receipt",type=Path)
    a=p.parse_args()
    job=read(a.manifest);job["manifestSha256"]=sha(a.manifest)
    write(a.receipt,qualify(job))
