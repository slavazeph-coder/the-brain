"""Native gsplat novel-view rendering of exact Open4DGS exported frames.

The existing prepared-capture runner trains/exports; this adapter renders those
exports with their full supported spherical harmonics and explicit calibration.
It never invents temporal correspondence or treats expected depth as measured.
"""
from __future__ import annotations

from importlib.metadata import version
import math
from pathlib import Path
import re
import time
import numpy as np
from .contracts import require, fields, number, integer, text, sha, asset, file_hash, read_file, parse, digest

MAX_PLY=256*1024**2
MAX_VERTICES=1_000_000
BASE=("x","y","z","scale_0","scale_1","scale_2","rot_0","rot_1","rot_2","rot_3","opacity","f_dc_0","f_dc_1","f_dc_2")


def load_ply(raw, expected_count=None):
    header,sep,data=raw.partition(b"end_header\n")
    require(sep and len(header)<=65536,"Bounded binary PLY header required")
    lines=header.decode("ascii").splitlines()
    require(lines[:2]==["ply","format binary_little_endian 1.0"],"Binary little-endian Gaussian PLY required")
    elements=[v for v in lines if v.startswith("element ")]
    require(len(elements)==1 and re.fullmatch(r"element vertex [0-9]+",elements[0]),"Only one vertex element allowed")
    count=int(elements[0].split()[-1]);integer(count,1,MAX_VERTICES)
    require(expected_count is None or count==expected_count,"Frame vertex count differs from metadata")
    props=[v for v in lines if v.startswith("property ")]
    require(all(re.fullmatch(r"property float [A-Za-z0-9_]+",v) for v in props),"Only float32 Gaussian properties allowed")
    names=[v.split()[-1] for v in props]
    require(len(names)==len(set(names)) and set(BASE)<=set(names) and len(names)<=64 and len(data)==count*len(names)*4,"Invalid Gaussian property or byte count")
    rows=np.frombuffer(data,dtype="<f4").reshape(count,len(names))
    require(np.isfinite(rows).all(),"Nonfinite Gaussian values")
    def columns(names_):
        return rows[:,[names.index(k) for k in names_]].copy()
    means=columns(["x","y","z"])
    require(np.abs(means).max()<=1e6,"Position outside supported bounds")
    logs=columns(["scale_0","scale_1","scale_2"])
    require((logs>=-20).all() and (logs<=8).all(),"Log scale outside supported bounds")
    quats=columns(["rot_0","rot_1","rot_2","rot_3"])
    norms=np.linalg.norm(quats,axis=1)
    require((norms>1e-8).all() and np.isfinite(norms).all(),"Invalid quaternion")
    quats/=norms[:,None]
    logits=columns(["opacity"])[:,0]
    require((np.abs(logits)<=80).all(),"Opacity logit outside supported bounds")
    dc=columns(["f_dc_0","f_dc_1","f_dc_2"])[:,None,:]
    rest=[v for v in names if v.startswith("f_rest_")]
    require(all(re.fullmatch(r"f_rest_[0-9]+",v) for v in rest),"Invalid SH property")
    k=1+len(rest)//3
    degree=math.isqrt(k)-1
    require(len(rest)%3==0 and (degree+1)**2==k and 0<=degree<=3 and set(rest)=={f"f_rest_{i}" for i in range(len(rest))},"Unsupported or incomplete spherical harmonics")
    sh=np.concatenate([dc,columns([f"f_rest_{i}" for i in range(len(rest))]).reshape(count,3,k-1).transpose(0,2,1)],axis=1) if rest else dc
    return {"means":means,"quats":quats,"scales":np.exp(logs),"opacities":1/(1+np.exp(-logits)),"colors":sh.copy(),"sh_degree":degree}


def camera(row):
    fields(row,{"width","height","fx","fy","cx","cy","worldFromCamera"})
    w=integer(row["width"],16,1024);h=integer(row["height"],16,1024)
    require(w*h<=524288,"View pixel budget exceeded")
    fx=number(row["fx"],1,10000);fy=number(row["fy"],1,10000)
    cx=number(row["cx"],-w,2*w);cy=number(row["cy"],-h,2*h)
    p=row["worldFromCamera"]
    require(isinstance(p,list) and len(p)==4 and all(isinstance(r,list) and len(r)==4 for r in p),"Camera requires a 4x4 matrix")
    pose=np.array([[number(v,-1e6,1e6) for v in r] for r in p],dtype=np.float64)
    rot=pose[:3,:3]
    require(np.allclose(pose[3],[0,0,0,1],atol=1e-7) and np.allclose(rot.T@rot,np.eye(3),atol=1e-5) and abs(np.linalg.det(rot)-1)<1e-5,"Rigid right-handed pose required")
    view=np.linalg.inv(pose).astype(np.float32)
    k=np.array([[fx,0,cx],[0,fy,cy],[0,0,1]],np.float32)
    return w,h,view,k


def render_native(params,view):
    import torch
    from gsplat import rasterization
    require(version("gsplat")=="1.5.3" and torch.cuda.is_available(),"Pinned gsplat 1.5.3 and CUDA required; no CPU/fake fallback")
    w,h,m,k=camera(view)
    device=torch.device("cuda")
    def tensor(a):
        return torch.as_tensor(np.ascontiguousarray(a),dtype=torch.float32,device=device)
    kwargs={key:tensor(params[key]) for key in ("means","quats","scales","opacities","colors")}
    torch.cuda.synchronize();start=time.perf_counter()
    with torch.inference_mode():
        output,alpha,_=rasterization(**kwargs,viewmats=tensor(m)[None],Ks=tensor(k)[None],width=w,height=h,
            sh_degree=params["sh_degree"],render_mode="RGB+ED",near_plane=.01,far_plane=10000,packed=True)
    torch.cuda.synchronize()
    elapsed=(time.perf_counter()-start)*1000
    rgba=output[0].float().cpu().numpy();a=alpha[0,:,:,0].float().cpu().numpy()
    require(rgba.shape==(h,w,4) and a.shape==(h,w) and np.isfinite(rgba).all() and np.isfinite(a).all(),"Native renderer returned invalid values")
    return np.clip(rgba[:,:,:3],0,1),a,rgba[:,:,3],{"durationMs":elapsed,"gsplat":version("gsplat"),"torch":torch.__version__,"cuda":torch.version.cuda,"gpu":torch.cuda.get_device_name()}


def validate_sequence(request,root):
    fields(request,{"schema","metadataSha256","coordinateFrame","cameraAxes","scaleBasis","registrationSha256","views"})
    require(request["schema"]=="brainsnn.native-gaussian-views.v1" and request["coordinateFrame"]=="export-native" and request["cameraAxes"]=="camera-x-right-y-down-z-forward","Use export-native coordinates and rectified pinhole cameras")
    text(request["scaleBasis"]);sha(request["registrationSha256"])
    meta_path,_=asset(root,"export_meta.json",request["metadataSha256"],128*1024)
    meta=parse(read_file(meta_path,128*1024))
    fps=number(meta["fps"],1,240);first=integer(meta["start_frame"],0,9999999);n=integer(meta["n_frames"],2,1800)
    counts=meta["per_frame_counts"];require(isinstance(counts,list) and len(counts)==n and all(type(v)is int and 1<=v<=MAX_VERTICES for v in counts),"Invalid export counts")
    require(isinstance(request["views"],list) and 1<=len(request["views"])<=32,"View count outside bounds")
    total=0;pixels=0;selected=[]
    for row in request["views"]:
        fields(row,{"frameNumber","frameSha256","timeS","camera"},("referenceRgb","referenceRgbSha256"))
        f=integer(row["frameNumber"],first,first+n-1)
        t=number(row["timeS"],0,100000)
        require(abs(t-f/fps)<=1e-6,"View time must match the exact exported frame")
        w,h,_,_=camera(row["camera"]);pixels+=w*h
        require(pixels<=4_194_304,"Total render pixel budget exceeded")
        p,info=asset(root,f"frame_{f:06d}.ply",row["frameSha256"],MAX_PLY)
        total+=info["bytes"];require(total<=512*1024**2,"Selected frame byte budget exceeded")
        require(("referenceRgb" in row)==("referenceRgbSha256" in row),"Reference image and digest required together")
        selected.append((row,p,counts[f-first]))
    return selected


def execute(request,root,out):
    from PIL import Image
    selected=validate_sequence(request,root);reports=[]
    for i,(row,path,count) in enumerate(selected):
        raw=read_file(path,MAX_PLY);require(digest(raw)==row["frameSha256"],"Frame changed after verification")
        params=load_ply(raw,count)
        rgb,alpha,depth,runtime=render_native(params,row["camera"])
        name=f"view-{i:03d}"
        Image.fromarray(np.rint(rgb*255).astype(np.uint8),"RGB").save(Path(out)/(name+"-rgb.png"))
        Image.fromarray(np.rint(np.clip(alpha,0,1)*255).astype(np.uint8),"L").save(Path(out)/(name+"-alpha.png"))
        # Expected optical Z is derived from learned Gaussians, not a physical sensor.
        np.save(Path(out)/(name+"-expected-z.npy"),depth.astype("<f4"),allow_pickle=False)
        evaluation=None
        if "referenceRgb" in row:
            ref,_=asset(root,row["referenceRgb"],row["referenceRgbSha256"],16*1024**2)
            with Image.open(ref) as img:
                require(img.size==(rgb.shape[1],rgb.shape[0]),"Reference raster dimensions differ; no implicit resizing")
                target=np.asarray(img.convert("RGB"),dtype=np.float32)/255
            mse=float(np.mean((rgb-target)**2))
            evaluation={"mse":mse,"psnrDb":None if mse==0 else -10*math.log10(mse),"exactMatch":mse==0,
                        "basis":"operator-supplied comparison image; independence unverified"}
        reports.append({"view":i,"frameNumber":row["frameNumber"],"timeS":row["timeS"],"frameSha256":row["frameSha256"],
                        "camera":row["camera"],"gaussians":count,"shDegree":params["sh_degree"],
                        "alphaCoverage":float(np.mean(alpha>=.1)),"comparison":evaluation,"nativeRuntime":runtime,
                        "artifacts":{suffix:file_hash(Path(out)/(name+suffix),32*1024**2) for suffix in ("-rgb.png","-alpha.png","-expected-z.npy")}})
    return {"schema":"brainsnn.native-gaussian-report.v1","metadataSha256":request["metadataSha256"],"registrationSha256":request["registrationSha256"],
            "views":reports,"nativeRendererExecuted":True,"trainingExecuted":False,"interpolatedGaussians":False,
            "physicalValidated":False,"hardwareCommandsAllowed":False,"scaleBasis":request["scaleBasis"]}

def loop_views(request, raw_report):
    """Bind neural rendering to actual mesh-driven simulated camera poses.
    Neural outputs do not feed back into the mesh policy or establish safety.
    """
    fields(request,{"schema","loopReportSha256","registrationSha256","metadataSha256","scaleBasis","frames"})
    require(request["schema"]=="brainsnn.loop-gaussian-request.v1" and digest(raw_report)==sha(request["loopReportSha256"]),"Loop report digest mismatch")
    report=parse(raw_report)
    require(report.get("schema")=="brainsnn.closed-loop-mesh-report.v1" and report.get("closedLoopExecuted") is True and report.get("physicalValidated") is False,"Expected mesh simulation report")
    require(report.get("registrationSha256")==sha(request["registrationSha256"]),"Loop/appearance registration mismatch")
    rows=request["frames"];require(isinstance(rows,list) and 1<=len(rows)<=32,"Frame mapping count")
    steps=report.get("steps");require(isinstance(steps,list) and len(steps)<=120,"Malformed loop steps")
    seen=set();views=[]
    for row in rows:
        fields(row,{"step","frameNumber","frameSha256","timeS"})
        i=integer(row["step"],0,len(steps)-1);require(i not in seen and steps[i].get("step")==i,"Duplicate or mismatched loop step");seen.add(i)
        cam=dict(steps[i]["camera"]);cam.pop("id",None);camera(cam)
        views.append({"frameNumber":row["frameNumber"],"frameSha256":row["frameSha256"],"timeS":row["timeS"],"camera":cam})
    return {"schema":"brainsnn.native-gaussian-views.v1","metadataSha256":sha(request["metadataSha256"]),"coordinateFrame":"export-native",
            "cameraAxes":"camera-x-right-y-down-z-forward","scaleBasis":text(request["scaleBasis"]),"registrationSha256":request["registrationSha256"],"views":views}
