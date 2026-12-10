#!/usr/bin/env python3
"""Held-out multi-camera qualification. Local data only, source manifests remain operator-declared.
No qualification by fixture or by self-reported runtime status; independent references required.
"""
import argparse
import hashlib
import json
import math
import subprocess
import tempfile
from pathlib import Path
import numpy as np
import cv2
from world_native_multiview import read, write, checked, child, capture, authorization, require, assemble, texture as fuse_texture, texture_inputs_sha256, TEXTURE_SCHEMA, TEXTURE_INPUT_SCHEMA, TEXTURE_ALGORITHM, MAX_JSON
from world_native_texture_sequence import atlas_png

def receipt(ref,schema):
    p=Path(checked(ref["file"],ref["sha256"]))
    value=read(p)
    require(value.get("schema")==schema,"incorrect receipt type")
    return value,p.parent

def stats(x):
    require(len(x)>0,"no independent observations")
    v=np.array(x,dtype=float)
    require(np.isfinite(v).all(),"nonfinite metric")
    return dict(count=len(x),mean=float(v.mean()),median=float(np.median(v)),p95=float(np.percentile(v,95)),minimum=float(v.min()),maximum=float(v.max()))


def texture_input(ref,root):
    """Resolve an operator-retained local input, always from this receipt's directory."""
    require(isinstance(ref,dict) and set(ref)=={"file","sha256"},"hashed texture input reference required")
    name=ref["file"]
    require(isinstance(name,str) and 0<len(name)<=4096 and "\0" not in name and not Path(name).is_absolute() and "://" not in name,"relative local texture input path required")
    return checked(root/name,ref["sha256"])


def reproduce_texture(ref,job,capture_map,calib,bindings):
    """Regenerate the atlas and counts from bound source frames and retained RGB-D inputs.

    Rehashing an edited candidate is not derivation evidence. v1 receipts omitted the
    replay manifest, so they remain readable artifacts but cannot qualify here.
    """
    path=Path(checked(ref["file"],ref["sha256"]))
    tr=read(path);root=path.parent
    require(tr.get("schema")==TEXTURE_SCHEMA,"texture v2 replay inputs required; legacy v1 receipts are unqualified and must be regenerated")
    inputs=tr.get("inputs")
    require(isinstance(inputs,dict) and set(inputs)=={"schema","algorithm","roomSha256","timeS","timeToleranceS","depthToleranceM","geometry","views"},"complete texture replay inputs required")
    require(inputs["schema"]==TEXTURE_INPUT_SCHEMA and inputs["algorithm"]==TEXTURE_ALGORITHM,"unsupported texture replay algorithm")
    require(texture_inputs_sha256(inputs)==tr.get("inputsSha256"),"texture replay input digest mismatch")
    require(all(type(inputs.get(k)) in (int,float) and math.isfinite(inputs[k]) for k in ("timeS","timeToleranceS","depthToleranceM")),"finite texture replay time/depth gates required")
    require(0<=inputs["timeS"]<=300 and .001<=inputs["timeToleranceS"]<=.05 and .005<=inputs["depthToleranceM"]<=.2,"texture replay time/depth gate")
    require(inputs["timeS"]==tr.get("timeS") and inputs["roomSha256"]==tr.get("roomSha256")==job["roomSha256"],"texture replay time or room mismatch")
    geometry=texture_input(inputs["geometry"],root)
    require(inputs["geometry"]["sha256"]==tr.get("geometrySha256"),"texture replay geometry mismatch")
    views=inputs["views"];claimed=tr.get("views")
    require(isinstance(views,list) and isinstance(claimed,list) and 2<=len(views)<=8 and len(claimed)==len(views),"two to eight contributing texture views required")
    replay=[];seen=set()
    for view in views:
        require(isinstance(view,dict) and set(view)=={"cameraId","calibration","capture","frameIndex","frameSha256","depth","mask"},"complete texture view inputs required")
        c=view["cameraId"]
        require(isinstance(c,str) and c in capture_map and c not in seen,"unknown or duplicate texture camera")
        seen.add(c)
        calibration=texture_input(view["calibration"],root);cap_path=texture_input(view["capture"],root)
        require(view["calibration"]["sha256"]==bindings[c]["calibration"]["sha256"] and view["capture"]["sha256"]==bindings[c]["capture"]["sha256"],"texture calibration or capture does not match qualified camera")
        cap,frames=capture_map[c];index=view["frameIndex"]
        require(type(index) is int and index in frames,"texture frame index mismatch")
        frame=frames[index]
        require(view["frameSha256"]==frame["frameSha256"],"texture source frame mismatch")
        require(abs(frame["videoTimeS"]-calib[c]["camera"]["offsetS"]-inputs["timeS"])<=inputs["timeToleranceS"],"texture source timestamp mismatch")
        replay.append(dict(calibration=calibration,calibrationSha256=view["calibration"]["sha256"],capture=cap_path,frameIndex=index,frameSha256=frame["frameSha256"],depth=texture_input(view["depth"],root),depthSha256=view["depth"]["sha256"],mask=texture_input(view["mask"],root),maskSha256=view["mask"]["sha256"]))
    atlas=child(root,"atlas.png");counts=child(root,"view-count.npy")
    checked(atlas,tr.get("atlasSha256"));checked(counts,tr.get("viewCountSha256"))
    # Bound dimensions before OpenCV decodes the PNG; replay separately derives alpha/counts.
    atlas_png(atlas)
    with tempfile.TemporaryDirectory(prefix="brainsnn-texture-replay-") as output:
        expected=fuse_texture(dict(authorized_recording=True,no_identity_tracking=True,roomSha256=inputs["roomSha256"],geometry=geometry,geometrySha256=inputs["geometry"]["sha256"],timeS=inputs["timeS"],timeToleranceS=inputs["timeToleranceS"],depthToleranceM=inputs["depthToleranceM"],views=replay),Path(output))
        for key in ("schema","timeS","roomSha256","geometrySha256","views","runtime","atlasSha256","viewCountSha256","validTexels","coveredTexels","multiViewTexels"):
            require(tr.get(key)==expected[key],"texture atlas does not reproduce from retained inputs: "+key)
        require(all(v["visibleTexels"]>0 for v in expected["views"]),"every texture view must contribute visible texels")
    checked(path,ref["sha256"]);checked(atlas,tr["atlasSha256"]);checked(counts,tr["viewCountSha256"])
    return tr,root


def verify_capture_source(video, cap):
    """Reproduce the retained JPEGs and timestamps from the actual encoded video."""
    import av
    rows=cap["frames"]
    indices=[f.get("sourceIndex") for f in rows]
    require(all(type(i) is int and 0<=i<36000 for i in indices) and indices[0]==0 and all(a<b for a,b in zip(indices,indices[1:])),"invalid decoded source indices")
    wanted=dict(zip(indices,rows));seen=set();first=None;last=None
    with av.open(video,mode="r") as container:
        require(len(container.streams.video)==1,"one source video stream required")
        for i,frame in enumerate(container.decode(container.streams.video[0])):
            require(i<36000 and frame.pts is not None and frame.time_base is not None,"invalid source presentation timestamp")
            time=float(frame.pts*frame.time_base)
            require(math.isfinite(time) and (last is None or time>last),"nonmonotonic source presentation timestamps")
            last=time
            if first is None:first=time
            if i in wanted:
                f=wanted[i]
                require((frame.width,frame.height)==(f["width"],f["height"]),"decoded source dimensions mismatch")
                require(frame.pts==f["pts"] and str(frame.time_base)==f["timeBase"] and math.isclose(time-first,f["videoTimeS"],abs_tol=1e-9,rel_tol=0),"decoded source timestamp mismatch")
                ok,encoded=cv2.imencode(".jpg",frame.to_ndarray(format="bgr24"),[cv2.IMWRITE_JPEG_QUALITY,95])
                require(ok and hashlib.sha256(encoded.tobytes()).hexdigest()==f["frameSha256"],"decoded source frame does not reproduce; use the capture runtime")
                seen.add(i)
            if i==indices[-1]:break
    require(seen==set(indices) and math.isclose(first,cap["firstPtsS"],abs_tol=1e-9,rel_tol=0),"source capture is incomplete or has a different origin")
    checked(video,cap["sourceSha256"])


def verify_spatial_report(job):
    """Use the same implementation as the viewer, bound to native pose/calibration receipts."""
    evidence_path=Path(checked(job["evidence"],job["evidenceSha256"]))
    require(evidence_path.stat().st_size<=8*1024*1024,"evidence exceeds browser budget")
    evidence=read(evidence_path)
    expected=assemble({**job,"views":[dict(calibration=v["calibration"]["file"],calibrationSha256=v["calibration"]["sha256"],pose=v["pose"]["file"],poseSha256=v["pose"]["sha256"]) for v in job["views"]],"minScore":job["thresholds"]["minPoseScore"]},None)
    require(evidence==expected,"spatial evidence does not reproduce from native pose and calibration receipts")
    report_path=Path(checked(job["report"],job["reportSha256"]))
    report=read(report_path)
    module=(Path(__file__).resolve().parents[1]/"brainsnn-r3f-app/public/world/multiview-evidence.mjs").as_uri()
    script=("import fs from 'node:fs';import {verifyReport} from "+json.dumps(module)+";"
            "try{await verifyReport(fs.readFileSync(process.argv[1],'utf8'),JSON.parse(fs.readFileSync(process.argv[2],'utf8')));process.stdout.write('verified');}"
            "catch{process.stderr.write('Report does not reproduce from exact source.');process.exitCode=1;}")
    try:
        result=subprocess.run(["node","--input-type=module","-e",script,str(evidence_path),str(report_path)],check=False,capture_output=True,text=True,timeout=30)
    except (OSError,subprocess.TimeoutExpired) as exc:
        raise ValueError("Node report reproduction could not complete") from exc
    require(result.returncode==0 and result.stdout=="verified","spatial report does not reproduce from exact source")
    checked(evidence_path,job["evidenceSha256"]);checked(report_path,job["reportSha256"])
    return report


def thresholds(job):
    t=job["thresholds"]
    require(all(type(t.get(k)) in (int,float) and math.isfinite(t[k]) for k in ("minMaskIoU","minPCK","maxSyncMs","minWorldCoverage","maxWorldP95M","minTextureCoverage","maxTextureMAE","maxCalibrationPx","minPoseScore","pckFraction")),"predeclared finite thresholds required")
    require(.5<=t["minMaskIoU"]<=1 and .5<=t["minPCK"]<=1 and 0<t["maxSyncMs"]<=50 and .5<=t["minWorldCoverage"]<=1 and 0<t["maxWorldP95M"]<=.2 and .5<=t["minTextureCoverage"]<=1 and 0<t["maxTextureMAE"]<=50 and 0<t["maxCalibrationPx"]<=5 and 0<t["minPoseScore"]<=1 and 0<t["pckFraction"]<=.2,"thresholds outside qualification policy")
    return t

def qualify(job):
    authorization(job,pose=True)
    require(job.get("recordingKind")=="real-authorized-multicamera","real recording declaration required; not a synthetic fixture")
    require(job.get("independentReference") is True,"independent reference annotations required")
    t=thresholds(job)
    reference=read(checked(job["reference"],job["referenceSha256"]))
    require(reference.get("schema")=="brainsnn.native-heldout-reference.v1","reference schema required")
    require(reference.get("recordingId")==job["recordingId"],"recording reference mismatch")
    require(3<=len(job["views"])<=8,"minimum three cameras")
    capture_map={};seg={};poses={};calib={};texture_map={};bindings={}
    for view in job["views"]:
        cp=Path(checked(view["capture"]["file"],view["capture"]["sha256"]))
        cap,root=capture(cp)
        verify_capture_source(checked(view["video"],cap["sourceSha256"]),cap)
        c=cap["cameraId"]
        require(c not in capture_map,"duplicate camera")
        s,sr=receipt(view["sam"],"brainsnn.native-sam.v1")
        p,pr=receipt(view["pose"],"brainsnn.native-rtmw.v1")
        ca,cr=receipt(view["calibration"],"brainsnn.native-calibration.v1")
        require(s["cameraId"]==p["cameraId"]==ca["camera"]["id"]==c and s["sourceSha256"]==p["sourceSha256"]==ca["camera"]["sourceSha256"]==cap["sourceSha256"],"receipt not bound to source")
        require(ca["roomSha256"]==job["roomSha256"] and ca["passed"] is True,"calibration not passed")
        require(s["checkpointSha256"]==job["samCheckpointSha256"] and p["checkpointSha256"]==job["poseCheckpointSha256"],"model weights do not match predeclared run")
        frame_map={f["index"]:f for f in cap["frames"]}
        require((ca["camera"]["width"],ca["camera"]["height"])==(cap["frames"][0]["width"],cap["frames"][0]["height"]),"calibration dimensions mismatch")
        require(ca.get("frameSha256") in {f["frameSha256"] for f in cap["frames"]},"calibration frame mismatch")
        residuals=np.asarray(ca.get("holdoutPx"),dtype=float)
        require(residuals.ndim==1 and len(residuals)>=4 and np.isfinite(residuals).all() and (residuals>=0).all(),"independent calibration residuals required")
        require(type(ca.get("holdoutP95Px")) in (int,float) and math.isclose(ca["holdoutP95Px"],float(np.percentile(residuals,95)),abs_tol=1e-9,rel_tol=0),"calibration holdout metric mismatch")
        for result in (s,p):
            require(len(result["frames"])==len(frame_map),"missing inference frames")
            require(len({x["index"] for x in result["frames"]})==len(frame_map),"duplicated inference frames")
            for f in result["frames"]:
                require(type(f["index"]) is int and f["index"] in frame_map,"unknown inference frame")
                require(f["frameSha256"]==frame_map[f["index"]]["frameSha256"],"inference frame digest mismatch")
                require(type(f.get("videoTimeS")) in (int,float) and math.isclose(f["videoTimeS"],frame_map[f["index"]]["videoTimeS"],abs_tol=1e-9,rel_tol=0),"inference timestamp mismatch")
        for f in p["frames"]:
            points=np.asarray(f["keypoints"],dtype=float);scores=np.asarray(f["scores"],dtype=float)
            # RTMW's SimCCLabel decoder returns raw maximum-response scores,
            # not probabilities. Preserve finite values; minPoseScore below
            # withholds low/negative scores without rejecting a valid receipt.
            require(points.shape==(133,2) and scores.shape==(133,) and np.isfinite(points).all() and np.isfinite(scores).all(),"invalid 133-joint inference output")
        capture_map[c]=(cap,frame_map)
        bindings[c]=view
        seg[c]=(s,sr);poses[c]=p;calib[c]=ca
    require(len({c[0]["sourceSha256"] for c in capture_map.values()})==len(capture_map),"duplicate video source")
    # Annotation matching may select a local mask ID but never select by maximizing IoU.
    ious=[];pck=[];pixel=[];sync=[];spatial=[];texture=[];texture_coverage=[]
    mask_keys=set();joint_keys=set();sync_keys=set();world_keys=set();texture_keys=set()
    mask_cameras=set();joint_cameras=set();sync_cameras=set()
    by_camera={c:dict(mask=[],pose=[],timing=[]) for c in capture_map}
    world_counts={};world_known={}
    for row in reference["masks"]:
        c=row["cameraId"];idx=row["index"];key=(c,idx,row["objectId"]);require(key not in mask_keys,"duplicate mask reference");mask_keys.add(key);mask_cameras.add(c)
        cap,fs=capture_map[c];f=fs[idx];require(row["frameSha256"]==f["frameSha256"],"mask reference frame mismatch")
        sr,root=seg[c]
        actual=next(x for x in sr["frames"] if x["index"]==idx)
        expected=cv2.imread(checked(row["mask"],row["sha256"]),cv2.IMREAD_GRAYSCALE)
        require(expected is not None and expected.shape==(f["height"],f["width"]) and np.isin(expected,[0,255]).all() and np.any(expected),"reference binary mask required")
        matches=[m for m in actual["masks"] if m["objectId"]==row["objectId"]]
        if not matches:
            ious.append(0.);by_camera[c]["mask"].append(0.);continue
        require(len(matches)==1,"duplicate candidate mask")
        m=matches[0];candidate=cv2.imread(checked(child(root,m["file"]),m["sha256"]),cv2.IMREAD_GRAYSCALE)
        require(candidate is not None and candidate.shape==expected.shape and np.isin(candidate,[0,255]).all(),"invalid candidate mask")
        a=expected>127;b=candidate>127
        ious.append(float(np.count_nonzero(a&b)/np.count_nonzero(a|b)));by_camera[c]["mask"].append(ious[-1])
    for row in reference["joints2d"]:
        c=row["cameraId"];idx=row["index"];j=row["joint"];key=(c,idx,j);require(key not in joint_keys,"duplicate pose reference");joint_keys.add(key);joint_cameras.add(c)
        require(type(j) is int and 0<=j<133,"joint index")
        f=capture_map[c][1][idx];require(row["frameSha256"]==f["frameSha256"],"pose reference frame mismatch")
        pred=next(x for x in poses[c]["frames"] if x["index"]==idx)
        scale=float(row["personScalePx"]);require(math.isfinite(scale) and scale>0,"positive independent person scale required")
        target=np.asarray(row["pixel"],dtype=float);require(target.shape==(2,) and np.isfinite(target).all() and 0<=target[0]<f["width"] and 0<=target[1]<f["height"],"invalid reference joint")
        if pred["scores"][j]<job["thresholds"]["minPoseScore"]:
            pck.append(0.);by_camera[c]["pose"].append(0.);continue
        d=float(np.linalg.norm(np.asarray(pred["keypoints"][j])-target))
        pixel.append(d);pck.append(float(d/scale<=t["pckFraction"]));by_camera[c]["pose"].append(pck[-1])
    for row in reference["timing"]:
        c=row["cameraId"];idx=row["index"];key=(c,idx);require(key not in sync_keys,"duplicate timing reference");sync_keys.add(key);sync_cameras.add(c)
        f=capture_map[c][1][idx];require(row["frameSha256"]==f["frameSha256"],"timing frame mismatch")
        sync.append(abs(f["videoTimeS"]-calib[c]["camera"]["offsetS"]-float(row["independentMasterTimeS"]))*1000);by_camera[c]["timing"].append(sync[-1])
    report=verify_spatial_report(job)
    require(report["schema"]=="brainsnn.multiview-report.v1" and report["roomSha256"]==job["roomSha256"],"spatial report mismatch")
    require({c["id"]:c["sourceSha256"] for c in report["cameras"]}=={c:x[0]["sourceSha256"] for c,x in capture_map.items()},"spatial report source mismatch")
    report_frames={round(x["timeS"],6):x for x in report["frames"]}
    require(len(report_frames)==len(report["frames"]),"spatial frame times collide at reference precision")
    for row in reference["joints3d"]:
        key=(round(float(row["timeS"]),6),row["jointId"]);require(key not in world_keys,"duplicate 3D reference");world_keys.add(key)
        world_counts[key[0]]=world_counts.get(key[0],0)+1
        target=np.asarray(row["pointM"],dtype=float);require(target.shape==(3,) and np.isfinite(target).all(),"invalid 3D reference")
        frame=report_frames.get(key[0]);pred=next((p for p in frame["points"] if p["id"]==key[1]),None) if frame else None
        if pred and pred.get("pointM") is not None:
            spatial.append(float(np.linalg.norm(np.asarray(pred["pointM"])-target)))
            world_known[key[0]]=world_known.get(key[0],0)+1
    require(isinstance(job["textures"],list) and len(job["textures"])<=120,"texture sequence budget")
    for v in job["textures"]:
        tr,root=reproduce_texture(v,job,capture_map,calib,bindings)
        k=round(tr["timeS"],6);require(k not in texture_map and tr["roomSha256"]==job["roomSha256"],"duplicate or mismatched atlas")
        texture_map[k]=(tr,root)
    for row in reference["textures"]:
        require(type(row.get("timeS")) in (int,float) and math.isfinite(row["timeS"]) and 0<=row["timeS"]<=300,"texture reference timestamp required")
        k=round(float(row["timeS"]),6);require(k not in texture_keys,"duplicate texture reference");texture_keys.add(k)
        holdout=row["holdoutCameraId"];index=row.get("frameIndex")
        require(holdout in capture_map and type(index) is int and index in capture_map[holdout][1],"texture holdout frame index required")
        frame=capture_map[holdout][1][index]
        require(row["frameSha256"]==frame["frameSha256"],"texture holdout frame mismatch")
        if k not in texture_map:
            texture_coverage.append(0.);continue
        tr,root=texture_map[k]
        require(row["geometrySha256"]==tr["geometrySha256"],"atlas geometry mismatch")
        require(holdout not in {v["cameraId"] for v in tr["views"]},"texture reference must use held-out camera")
        require(abs(frame["videoTimeS"]-calib[holdout]["camera"]["offsetS"]-row["timeS"])<=tr["inputs"]["timeToleranceS"],"texture holdout timestamp mismatch")
        a=cv2.imdecode(np.frombuffer(atlas_png(Path(checked(child(root,"atlas.png"),tr["atlasSha256"]))),np.uint8),cv2.IMREAD_UNCHANGED)
        b=cv2.imdecode(np.frombuffer(atlas_png(Path(checked(row["atlas"],row["sha256"]))),np.uint8),cv2.IMREAD_UNCHANGED)
        require(a is not None and b is not None and a.shape==b.shape and a.ndim==3 and a.shape[2]==4,"RGBA reference atlas required")
        ref=b[:,:,3]>0;both=(a[:,:,3]>0)&ref
        require(ref.any(),"empty texture reference")
        texture_coverage.append(float(both.sum()/ref.sum()))
        if both.any():
            # RGB MAE across covered reference texels. Missing texels counted separately in coverage.
            texture.append(float(np.mean(np.abs(a[both,:3].astype(float)-b[both,:3].astype(float)))))
    require(set(texture_map).issubset(texture_keys),"texture candidate timestamp has no independent reference")
    # Every declared camera and evaluated time must retain meaningful coverage.
    for c in capture_map:
        require(len({i for cc,i,_ in mask_keys if cc==c})>=5 and len({i for cc,i,_ in joint_keys if cc==c})>=5 and len({i for cc,i in sync_keys if cc==c})>=5,"insufficient per-camera reference coverage")
    require(all(n>=6 for n in world_counts.values()),"insufficient per-time 3D reference coverage")
    # Prevent a tiny cherry-picked frame from qualifying the overall system.
    require(len(ious)>=15 and len(mask_cameras)>=3 and len(pck)>=100 and len(joint_cameras)>=3 and len(sync)>=15 and len(sync_cameras)>=3 and len(world_keys)>=30 and len(texture_keys)>=5,"insufficient independent reference coverage")
    require(len({(c,i) for c,i,_ in mask_keys})>=15 and len({(c,i) for c,i,_ in joint_keys})>=15 and len({k[0] for k in world_keys})>=5,"insufficient temporal reference coverage")
    m=dict(maskIoU=stats(ious),pck=float(np.mean(pck)),posePixels=stats(pixel) if pixel else None,timingMs=stats(sync),worldErrorM=stats(spatial) if spatial else None,worldCoverage=len(spatial)/len(world_keys),textureMAE=stats(texture) if texture else None,textureCoverage=stats(texture_coverage),calibrationHoldoutP95Px={c:v["holdoutP95Px"] for c,v in calib.items()})
    m["byCamera"]={c:dict(maskIoU=stats(v["mask"]),pck=float(np.mean(v["pose"])),timingMs=stats(v["timing"])) for c,v in by_camera.items()}
    m["worldCoverageByTime"]={str(time):world_known.get(time,0)/n for time,n in world_counts.items()}
    gates=dict(mask=all(v["maskIoU"]["mean"]>=t["minMaskIoU"] for v in m["byCamera"].values()),pose=all(v["pck"]>=t["minPCK"] for v in m["byCamera"].values()),timing=all(v["timingMs"]["p95"]<=t["maxSyncMs"] for v in m["byCamera"].values()),world=m["worldErrorM"] is not None and min(m["worldCoverageByTime"].values())>=t["minWorldCoverage"] and m["worldErrorM"]["p95"]<=t["maxWorldP95M"],texture=len(texture)==len(texture_keys) and m["textureCoverage"]["minimum"]>=t["minTextureCoverage"] and m["textureMAE"] is not None and m["textureMAE"]["maximum"]<=t["maxTextureMAE"],calibration=max(m["calibrationHoldoutP95Px"].values())<=t["maxCalibrationPx"])
    return dict(schema="brainsnn.native-heldout-qualification.v1",recordingId=job["recordingId"],referenceSha256=job["referenceSha256"],reportSha256=job["reportSha256"],evidenceSha256=job["evidenceSha256"],sourceFramesReproduced=True,spatialReportReproduced=True,textureAtlasesReproduced=len(texture_map)==len(texture_keys),textureReplayCount=len(texture_map),modelExecutionVerified=False,inputsSha256=job["manifestSha256"],thresholds=t,metrics=m,gates=gates,passedNumericGates=all(gates.values()),reviewRequired=True,fieldSafetyCertified=False,realSourceIndependentlyAuthenticated=False,limits=["Source authenticity, independence of annotations, consent, and model license must be reviewed; numeric pass alone is not production release.","Texture replay verifies derivation from retained geometry, calibration, depth, masks and decoded frames, not whether supplied geometry/depth or reference annotations were independently measured. Legacy v1 texture receipts cannot qualify."])

def main(argv=None):
    p=argparse.ArgumentParser()
    p.add_argument("manifest",type=Path);p.add_argument("receipt",type=Path)
    a=p.parse_args(argv)
    # Parse and identify the same bounded bytes. A separate read followed by a
    # path hash could bind an operator's newer edit to the older evaluated job.
    with a.manifest.open("rb") as source:
        payload=source.read(MAX_JSON+1)
    require(len(payload)<=MAX_JSON,"JSON exceeds budget")
    job=json.loads(payload.decode("utf-8"))
    require(isinstance(job,dict),"qualification manifest must be an object")
    manifest_sha=hashlib.sha256(payload).hexdigest()
    job["manifestSha256"]=manifest_sha
    result=qualify(job)
    # Long source/atlas replay must not publish against a replaced manifest.
    checked(a.manifest,manifest_sha)
    write(a.receipt,result)


if __name__=="__main__":
    main()
