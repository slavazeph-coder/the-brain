#!/usr/bin/env python3
"""Explicit, local native multi-view operations. No model download, identity or robot dispatch.
Run only on authorized recordings and reviewed local model assets. See docs/world-native-multiview.md.
"""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import re
import tempfile
import urllib.request
import urllib.parse
import importlib.metadata as metadata
import contextlib
import zipfile

MAX_FRAMES = 300
MAX_PIXELS = 1920 * 1080
MAX_JSON = 16 * 1024 * 1024
MAX_FILE = 8 * 1024**3
ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}")
TEXTURE_SCHEMA = "brainsnn.native-texture.v2"
TEXTURE_INPUT_SCHEMA = "brainsnn.native-texture-inputs.v1"
TEXTURE_ALGORITHM = "linear-rgb-bilinear-depth-mask-cosine-over-z2.v1"


def texture_inputs_sha256(inputs):
    """Bind the replay manifest, including effective tolerances and local file references."""
    return hashlib.sha256(json.dumps(inputs, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("utf-8")).hexdigest()

def require(ok, message):
    if not ok:
        raise ValueError(message)

def sha(path):
    path = Path(path)
    require(path.is_file() and path.stat().st_size <= MAX_FILE, "missing/oversized source")
    h = hashlib.sha256()
    with path.open("rb") as f:
        for part in iter(lambda: f.read(1024 * 1024), b""):
            h.update(part)
    return h.hexdigest()

def checked(path, expected):
    require(isinstance(expected, str) and re.fullmatch(r"[0-9a-f]{64}", expected), "expected SHA-256 required")
    require(sha(path) == expected, "source digest mismatch")
    return str(Path(path).resolve())

def read(path):
    path = Path(path)
    require(path.stat().st_size <= MAX_JSON, "JSON exceeds budget")
    return json.loads(path.read_text(encoding="utf-8"))

def write(path, data):
    path = Path(path)
    require(not path.exists(), "refusing to overwrite evidence")
    browser_evidence = data.get("schema") == "brainsnn.multiview-evidence.v1"
    payload = json.dumps(data, allow_nan=False, sort_keys=True, indent=None if browser_evidence else 2, separators=(",", ":") if browser_evidence else None)
    require(len(payload.encode()) <= (8*1024**2 if browser_evidence else MAX_JSON), "output exceeds budget")
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as f:
        name = f.name
        f.write(payload)
    try:
        os.link(name, path)
    finally:
        os.unlink(name)

def child(root, name):
    root = Path(root).resolve()
    result = (root / name).resolve()
    require(result.is_relative_to(root) and result.is_file(), "invalid local artifact")
    return result

def newdir(path):
    path = Path(path).resolve()
    path.mkdir(parents=False, exist_ok=False)
    return path

def authorization(a, pose=False):
    require(a.get("authorized_recording") is True and a.get("no_identity_tracking") is True, "local authorized non-identity study required")
    if pose:
        require(a.get("consented_single_subject") is True, "one consenting subject per view required")

def version(name):
    try:
        return metadata.version(name)
    except metadata.PackageNotFoundError:
        return "distribution-version-unavailable"

def bounded_npz(path, array_limits):
    """Check NPY headers before expanding arrays from a supplied geometry archive."""
    import numpy as np
    require(Path(path).stat().st_size <= 256*1024**2, "geometry archive exceeds budget")
    with zipfile.ZipFile(path) as archive:
        members = archive.infolist()
        require(len(members) <= 16 and len({m.filename for m in members}) == len(members), "invalid geometry archive members")
        require(sum(m.file_size for m in members) <= 256*1024**2, "expanded geometry exceeds budget")
        for key, maximum in array_limits.items():
            name = key + ".npy"
            require(name in archive.namelist(), "missing geometry array: " + key)
            with archive.open(name) as f:
                _bounded_array_header(f, maximum)
        arrays = {}
        for key in array_limits:
            with archive.open(key+".npy") as f:
                arrays[key] = np.load(f, allow_pickle=False)
        return arrays

def _bounded_array_header(stream, maximum):
    import numpy as np
    fmt = np.lib.format
    ver = fmt.read_magic(stream)
    require(ver in ((1, 0), (2, 0)), "unsupported array format")
    header = fmt.read_array_header_1_0 if ver == (1, 0) else fmt.read_array_header_2_0
    shape, _, dtype = header(stream, max_header_size=4096)
    require(0 < len(shape) <= 3 and all(type(x) is int and x > 0 for x in shape), "invalid array dimensions")
    require(dtype.kind in "buif" and dtype.itemsize <= 8 and math.prod(shape) <= maximum, "array exceeds numeric allocation budget")

def bounded_npy(path, maximum):
    import numpy as np
    require(Path(path).stat().st_size <= 256*1024**2, "array file exceeds budget")
    with open(path, "rb") as f:
        _bounded_array_header(f, maximum)
    return np.load(path, allow_pickle=False, mmap_mode="r")

def frame_at(capture_receipt, index):
    require(type(index) is int and 0 <= index < len(capture_receipt["frames"]), "invalid frame index")
    return capture_receipt["frames"][index]

def validate_camera(c):
    import numpy as np
    require(isinstance(c.get("id"), str) and ID.fullmatch(c["id"]), "invalid camera id")
    require(isinstance(c.get("sourceSha256"), str) and re.fullmatch(r"[0-9a-f]{64}", c["sourceSha256"]), "invalid camera source digest")
    require(c.get("lens") == "undistorted-pinhole", "undistorted pinhole camera required")
    require(all(type(c.get(k)) is int and 16 <= c[k] <= 1920 for k in ("width", "height")) and c["width"]*c["height"] <= MAX_PIXELS, "invalid camera dimensions")
    require(all(type(c.get(k)) in (int, float) and math.isfinite(c[k]) for k in ("fx", "fy", "cx", "cy", "offsetS")), "invalid camera intrinsics or offset")
    require(1 <= c["fx"] <= 100000 and 1 <= c["fy"] <= 100000 and 0 <= c["cx"] < c["width"] and 0 <= c["cy"] < c["height"] and abs(c["offsetS"]) <= 30, "camera intrinsics or offset outside bounds")
    R = np.asarray(c["cameraToWorldRotation"], dtype=float)
    C = np.asarray(c["centreM"], dtype=float)
    require(R.shape == (3,3) and C.shape == (3,) and np.isfinite(R).all() and np.isfinite(C).all() and np.max(np.abs(C)) <= 10000 and np.allclose(R.T@R, np.eye(3), atol=1e-5) and abs(np.linalg.det(R)-1) < 1e-5, "invalid camera rotation or centre")
    return R, C

def decode(job, out):
    import av
    import cv2
    authorization(job)
    camera = job["cameraId"]
    require(isinstance(camera, str) and ID.fullmatch(camera), "invalid camera id")
    path = checked(job["video"], job["videoSha256"])
    stride = job.get("stride", 1)
    require(type(stride) is int and 1 <= stride <= 120, "invalid stride")
    limit = job.get("limit", MAX_FRAMES)
    require(type(limit) is int and 2 <= limit <= MAX_FRAMES, "invalid frame limit")
    rows = []
    with av.open(path, mode="r") as container:
        require(len(container.streams.video) == 1, "one video stream required")
        stream = container.streams.video[0]
        first = None
        last = None
        for i, frame in enumerate(container.decode(stream)):
            require(i < 36000, "decode budget exceeded")
            require(frame.pts is not None and frame.time_base is not None, "missing real presentation timestamps")
            t = float(frame.pts * frame.time_base)
            require(math.isfinite(t) and (last is None or t > last), "nonmonotonic presentation timestamps")
            last = t
            if first is None:
                first = t
            if i % stride:
                continue
            require(16 <= frame.width <= 1920 and 16 <= frame.height <= 1920 and frame.width * frame.height <= MAX_PIXELS, "frame resolution exceeds budget")
            name = f"{len(rows):06d}.jpg"
            require(cv2.imwrite(str(out / name), frame.to_ndarray(format="bgr24"), [cv2.IMWRITE_JPEG_QUALITY, 95]), "frame write failed")
            rows.append(dict(index=len(rows), sourceIndex=i, videoTimeS=t-first, pts=frame.pts, timeBase=str(frame.time_base), file=name, frameSha256=sha(out/name), width=frame.width, height=frame.height))
            if len(rows) == limit:
                break
    require(len(rows) >= 2 and len({(x["width"],x["height"]) for x in rows}) == 1, "need consistent video frames")
    require(sha(path) == job["videoSha256"], "video changed during decode")
    return dict(schema="brainsnn.native-capture.v1", cameraId=camera, sourceSha256=job["videoSha256"], firstPtsS=first, frames=rows, runtime={"av":version("av")})

def capture(path):
    import cv2
    path = Path(path).resolve()
    c = read(path)
    require(c.get("schema") == "brainsnn.native-capture.v1", "capture receipt required")
    require(isinstance(c.get("cameraId"), str) and ID.fullmatch(c["cameraId"]), "invalid capture camera id")
    require(isinstance(c.get("sourceSha256"), str) and re.fullmatch(r"[0-9a-f]{64}", c["sourceSha256"]), "invalid capture source digest")
    rows = c["frames"]
    require(2 <= len(rows) <= MAX_FRAMES, "invalid frame count")
    last = -1.0
    for i, row in enumerate(rows):
        require(row["index"] == i and math.isfinite(row["videoTimeS"]) and row["videoTimeS"] > last, "invalid capture timeline")
        require(row["file"] == f"{i:06d}.jpg", "invalid frame filename")
        require(16 <= row["width"] <= 1920 and 16 <= row["height"] <= 1920 and row["width"] * row["height"] <= MAX_PIXELS, "frame budget")
        frame_path = checked(child(path.parent,row["file"]), row["frameSha256"])
        image = cv2.imread(frame_path, cv2.IMREAD_COLOR)
        require(image is not None and image.shape[:2] == (row["height"], row["width"]), "capture frame dimensions mismatch")
        last = row["videoTimeS"]
    return c, path.parent

def _native_numpy(value):
    """Handle both NumPy predictions and device-resident framework tensors."""
    import numpy as np
    if hasattr(value, "detach"):
        value = value.detach().cpu().numpy()
    return np.asarray(value)

def sam(job, out):
    import numpy as np
    import cv2
    import torch
    from sam2.build_sam import build_sam2, build_sam2_video_predictor
    from sam2.automatic_mask_generator import SAM2AutomaticMaskGenerator
    authorization(job)
    capture_sha = sha(job["capture"])
    c, root = capture(job["capture"])
    checkpoint = checked(job["checkpoint"], job["checkpointSha256"])
    variant = job.get("variant", "s")
    require(variant in ("t", "s", "b+", "l"), "SAM 2.1 variant required")
    cfg = f"configs/sam2.1/sam2.1_hiera_{variant}.yaml"
    device = job.get("device", "cuda")
    require(device in ("cpu","cuda") and (device != "cuda" or torch.cuda.is_available()), "requested device unavailable")
    chunk = job.get("chunkFrames", 30)
    cap = job.get("maxObjects", 12)
    points = job.get("pointsPerSide", 16)
    batch = job.get("pointsPerBatch", 16)
    require(type(chunk) is int and 2 <= chunk <= 60 and type(cap) is int and 1 <= cap <= 24, "segmentation budget")
    require(type(points) is int and 4 <= points <= 32 and type(batch) is int and 1 <= batch <= 64, "SAM proposal budget")
    records = []
    with torch.inference_mode():
        # Separate image model for automatic seeds; actual video predictor propagates those masks.
        image_model = build_sam2(cfg, checkpoint, device=device)
        generator = SAM2AutomaticMaskGenerator(image_model, points_per_side=points, points_per_batch=batch)
        predictor = build_sam2_video_predictor(cfg, checkpoint, device=device)
        for start in range(0,len(c["frames"]),chunk):
            subset = c["frames"][start:start+chunk]
            with tempfile.TemporaryDirectory() as folder:
                folder = Path(folder)
                for i, row in enumerate(subset):
                    # Snapshot the exact verified frame bytes before the model can consume them.
                    payload = child(root,row["file"]).read_bytes()
                    require(hashlib.sha256(payload).hexdigest() == row["frameSha256"], "SAM source frame changed")
                    (folder / f"{i:06d}.jpg").write_bytes(payload)
                first = cv2.imread(str(folder/"000000.jpg"))
                require(first is not None and first.shape[:2] == (subset[0]["height"],subset[0]["width"]), "unreadable/mismatched frame")
                proposals = sorted(generator.generate(cv2.cvtColor(first, cv2.COLOR_BGR2RGB)), key=lambda m: (-float(m["predicted_iou"])*float(m["stability_score"]), -int(m["area"])))
                selected = []
                for p in proposals:
                    raw = np.asarray(p["segmentation"])
                    require(raw.shape == first.shape[:2] and raw.dtype == np.bool_ and math.isfinite(float(p["predicted_iou"])) and math.isfinite(float(p["stability_score"])), "invalid SAM proposal")
                    m = raw
                    if not 64 <= m.sum() <= .95*m.size:
                        continue
                    if any(np.count_nonzero(m & q)/max(1,np.count_nonzero(m | q)) > .8 for q in selected):
                        continue
                    selected.append(m)
                    if len(selected) == cap:
                        break
                if not selected:
                    records.extend(dict(index=row["index"], videoTimeS=row["videoTimeS"], frameSha256=row["frameSha256"], masks=[]) for row in subset)
                    continue
                state = predictor.init_state(video_path=str(folder), offload_video_to_cpu=True, offload_state_to_cpu=True)
                try:
                    for obj, m in enumerate(selected, 1):
                        predictor.add_new_mask(state, frame_idx=0, obj_id=obj, mask=m)
                    seen = set()
                    for idx, ids, logits in predictor.propagate_in_video(state):
                        require(type(idx) is int and 0 <= idx < len(subset) and idx not in seen, "invalid SAM frame index")
                        seen.add(idx)
                        row = subset[idx]
                        require(len(ids) == len(logits) == len(selected) and set(ids) == set(range(1,len(selected)+1)), "invalid SAM object mapping")
                        masks = []
                        for obj, logit in zip(ids, logits):
                            raw = _native_numpy(logit)
                            require(raw.shape == (1,row["height"],row["width"]) and np.isfinite(raw).all(), "invalid SAM mask logits")
                            m = (raw[0] > 0).astype(np.uint8)
                            if not m.any():
                                continue
                            y,x = np.where(m)
                            name = f"mask-{row['index']:06d}-{int(obj):03d}.png"
                            require(cv2.imwrite(str(out/name),m*255), "mask write failed")
                            masks.append(dict(objectId=f"chunk-{start}-object-{int(obj)}", file=name, sha256=sha(out/name), bbox=[int(x.min()),int(y.min()),int(x.max())+1,int(y.max())+1], area=int(m.sum())))
                        records.append(dict(index=row["index"],videoTimeS=row["videoTimeS"],frameSha256=row["frameSha256"],masks=masks))
                    require(len(seen) == len(subset), "incomplete SAM propagation")
                finally:
                    predictor.reset_state(state)
    require(sha(checkpoint) == job["checkpointSha256"] and sha(job["capture"]) == capture_sha, "SAM input changed")
    return dict(schema="brainsnn.native-sam.v1",sourceSha256=c["sourceSha256"],cameraId=c["cameraId"],captureSha256=capture_sha,checkpointSha256=job["checkpointSha256"],config=cfg,device=device,parameters=dict(chunkFrames=chunk,maxObjects=cap,pointsPerSide=points,pointsPerBatch=batch),runtime={"torch":torch.__version__,"sam2":version("SAM-2")},frames=sorted(records,key=lambda f:f["index"]),limits=["Automatic seed discovery per chunk; IDs are local to a chunk and camera. No semantic or identity claim. Objects entering mid-chunk can be missed."])

def pose(job,out):
    import numpy as np
    import torch
    from mmpose.apis import init_model, inference_topdown
    from mmengine.runner import load_checkpoint
    authorization(job,pose=True)
    capture_sha = sha(job["capture"])
    c, root = capture(job["capture"])
    # Trusted operator-reviewed Python config and checkpoint, not supplied by an untrusted browser.
    config = checked(job["config"],job["configSha256"])
    require("rtmw-" in Path(config).name.lower(), "explicit RTMW config required, not RTMPose alias")
    checkpoint = checked(job["checkpoint"],job["checkpointSha256"])
    device = job.get("device","cuda")
    require(device in ("cpu","cuda") and (device!="cuda" or torch.cuda.is_available()), "device unavailable")
    model = init_model(config, checkpoint, device=device)
    require(type(model.head).__name__ == "RTMWHead" and model.head.out_channels == 133, "constructed model must have an actual RTMW 133-point head")
    require(model.dataset_meta.get("num_keypoints") == 133, "RTMW whole-body metadata required")
    # init_model is permissive about missing/unexpected checkpoint keys. A second,
    # strict load prevents a partial checkpoint from producing apparently valid poses.
    load_checkpoint(model, checkpoint, map_location="cpu", strict=True)
    resolved_config_sha = hashlib.sha256(model.cfg.pretty_text.encode("utf-8")).hexdigest()
    rows = []
    # The whole frame is the bounding box for a single-subject recording. Optional reviewed per-frame boxes.
    boxes = job.get("reviewedBoxes", {})
    require(isinstance(boxes, dict) and all(k in {str(f["index"]) for f in c["frames"]} for k in boxes), "invalid reviewed pose boxes")
    with torch.inference_mode():
        for f in c["frames"]:
            b = np.asarray(boxes.get(str(f["index"]),[0,0,f["width"],f["height"]]),dtype=np.float32)
            require(b.shape==(4,) and np.isfinite(b).all() and 0<=b[0]<b[2]<=f["width"] and 0<=b[1]<b[3]<=f["height"], "invalid subject box")
            image = checked(child(root,f["file"]),f["frameSha256"])
            result = inference_topdown(model,image,bboxes=b[None,:],bbox_format="xyxy")
            require(len(result)==1, "expected exactly one pose instance")
            p = result[0].pred_instances
            points = _native_numpy(p.keypoints)
            scores = _native_numpy(p.keypoint_scores)
            require(points.shape==(1,133,2) and scores.shape==(1,133) and np.isfinite(points).all() and np.isfinite(scores).all(), "RTMW 133-point output required")
            require(sha(image)==f["frameSha256"], "pose source frame changed")
            rows.append(dict(index=f["index"],videoTimeS=f["videoTimeS"],frameSha256=f["frameSha256"],keypoints=points[0].tolist(),scores=scores[0].tolist()))
    require(sha(checkpoint)==job["checkpointSha256"] and sha(config)==job["configSha256"] and sha(job["capture"])==capture_sha, "pose input changed")
    return dict(schema="brainsnn.native-rtmw.v1",cameraId=c["cameraId"],sourceSha256=c["sourceSha256"],captureSha256=capture_sha,configSha256=job["configSha256"],resolvedConfigSha256=resolved_config_sha,checkpointSha256=job["checkpointSha256"],checkpointStrict=True,device=device,runtime={"torch":torch.__version__,"mmpose":version("mmpose"),"mmengine":version("mmengine"),"mmcv":version("mmcv")},frames=rows,limits=["Single consenting subject only; no detection, cross-person association or identification."])

def lidar_points(path):
    import numpy as np
    path=Path(path)
    require(path.stat().st_size<=256*1024*1024,"registered LiDAR cloud exceeds budget")
    if path.suffix.lower()==".npy":
        points=bounded_npy(path, 3*2_000_000)
    elif path.suffix.lower()==".ply":
        from plyfile import PlyData
        vertices=PlyData.read(str(path),mmap="r")["vertex"]
        require(4<=vertices.count<=2_000_000,"LiDAR vertex budget")
        points=np.column_stack([vertices[k] for k in ("x","y","z")])
    else:
        raise ValueError("registered metric PLY or Nx3 NPY point cloud required")
    require(points.ndim==2 and points.shape[1]==3 and 4<=len(points)<=2_000_000 and np.isfinite(points).all() and np.max(np.abs(points))<=10000,"invalid registered point cloud")
    return points

def calibrate(job,out):
    import cv2
    import numpy as np
    authorization(job)
    room = checked(job["lidar"],job["roomSha256"])
    from scipy.spatial import cKDTree
    cloud=lidar_points(room)
    tree=cKDTree(cloud)
    anchor_gate=float(job.get("anchorToleranceM",.04))
    require(.005<=anchor_gate<=.15,"invalid LiDAR anchor gate")
    anchor_errors=[]
    survey = read(checked(job["survey"],job["surveySha256"]))
    require(survey.get("frame")=="right-handed-y-up-local-m" and survey.get("roomSha256")==job["roomSha256"], "registered metric LiDAR survey required")
    c,root = capture(job["capture"])
    f = frame_at(c, job["frameIndex"])
    image = cv2.imread(str(child(root,f["file"])))
    require(image is not None and image.shape[:2]==(f["height"],f["width"]), "invalid calibration frame")
    dictionary = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50)
    corners, ids, _ = cv2.aruco.ArucoDetector(dictionary,cv2.aruco.DetectorParameters()).detectMarkers(image)
    require(ids is not None and len(set(ids.flatten().tolist()))==len(ids), "missing or duplicate detected tag")
    X,Y,H,J = [],[],[],[]
    marker_ids=set()
    for corners2, marker_id in zip(corners,ids.flatten()):
        marker = survey["markers"].get(str(int(marker_id)))
        if marker is None:
            continue
        xyz=np.asarray(marker["cornersM"],dtype=np.float64)
        require(xyz.shape==(4,3) and np.isfinite(xyz).all() and np.max(np.abs(xyz))<10000, "invalid survey corners")
        distance,_=tree.query(xyz,k=1)
        require(np.all(distance<=anchor_gate),"surveyed marker corner lacks nearby registered LiDAR return")
        anchor_errors.extend(distance.tolist())
        require(marker["role"] in ("fit","holdout"), "explicit survey split required")
        a,b=(X,Y) if marker["role"]=="fit" else (H,J)
        a.extend(xyz);b.extend(corners2.reshape(4,2));marker_ids.add(int(marker_id))
    X,Y,H,J=map(lambda a:np.asarray(a,dtype=np.float64),(X,Y,H,J))
    require(len(X)>=12 and len(H)>=4 and np.linalg.matrix_rank(X-X.mean(axis=0),tol=.005)==3, "need >=3 fit tags spanning 3D and >=1 independent holdout tag")
    fx,fy,cx,cy=[float(job["intrinsics"][k]) for k in ("fx","fy","cx","cy")]
    require(all(math.isfinite(v) for v in (fx,fy,cx,cy)) and 1<=fx<=100000 and 1<=fy<=100000 and 0<=cx<f["width"] and 0<=cy<f["height"], "invalid intrinsics")
    require(job.get("lens")=="undistorted-pinhole", "undistort footage using independently calibrated intrinsics first")
    K=np.array([[fx,0,cx],[0,fy,cy],[0,0,1.]])
    gate=float(job.get("gatePx",3))
    require(.5<=gate<=10,"invalid reprojection gate")
    ok,rv,tv,inliers=cv2.solvePnPRansac(X,Y,K,None,iterationsCount=1000,reprojectionError=gate,confidence=.999,flags=cv2.SOLVEPNP_EPNP)
    require(ok and inliers is not None and len(inliers)>=max(8,math.ceil(.75*len(X))),"insufficient calibration consensus")
    ix=inliers.ravel()
    require(np.linalg.matrix_rank(X[ix]-X[ix].mean(axis=0),tol=.005)==3,"inlier geometry degenerate")
    rv,tv=cv2.solvePnPRefineLM(X[ix],Y[ix],K,None,rv,tv)
    R,_=cv2.Rodrigues(rv)
    require(np.all((X@R.T+tv.ravel())[:,2]>0) and np.all((H@R.T+tv.ravel())[:,2]>0),"negative anchor depth")
    residual=lambda a,b: np.linalg.norm(cv2.projectPoints(a,rv,tv,K,None)[0].reshape(-1,2)-b,axis=1)
    fit,hold=residual(X,Y),residual(H,J)
    p95=float(np.percentile(hold,95))
    offset=float(job["offsetS"])
    require(math.isfinite(offset) and abs(offset)<=30,"invalid reviewed offset")
    cam=dict(id=c["cameraId"],sourceSha256=c["sourceSha256"],width=f["width"],height=f["height"],fx=fx,fy=fy,cx=cx,cy=cy,centreM=(-R.T@tv).ravel().tolist(),cameraToWorldRotation=R.T.tolist(),offsetS=offset,lens="undistorted-pinhole")
    checked(room,job["roomSha256"]);checked(job["survey"],job["surveySha256"]);checked(child(root,f["file"]),f["frameSha256"])
    return dict(schema="brainsnn.native-calibration.v1",camera=cam,roomSha256=job["roomSha256"],surveySha256=job["surveySha256"],frameSha256=f["frameSha256"],fitPx=fit.tolist(),holdoutPx=hold.tolist(),holdoutP95Px=p95,passed=p95<=gate and float(np.percentile(fit[ix],95))<=gate,detectedMarkerIds=sorted(marker_ids),lidarPointCount=len(cloud),anchorNearestP95M=float(np.percentile(anchor_errors,95)),anchorToleranceM=anchor_gate,limits=["Automatically detected surveyed fiducials and extrinsic pose with registered cloud proximity checks. Intrinsics and fiducial correspondences supplied, not markerless calibration or independent survey validation."])

def texture(job,out):
    import cv2
    import numpy as np
    authorization(job)
    # Each frame's surface geometry is a supplied deformed UV atlas (positions + normals, NaN = unknown).
    geom=checked(job["geometry"],job["geometrySha256"])
    z = bounded_npz(geom, {"positions": 3*1024**2, "normals": 3*1024**2})
    xyz=np.asarray(z["positions"],dtype=np.float64);n=np.asarray(z["normals"],dtype=np.float64)
    require(xyz.ndim==3 and xyz.shape==n.shape and xyz.shape[2]==3 and 1<=xyz.shape[0]<=1024 and 1<=xyz.shape[1]<=1024,"UV atlas budget")
    h,w=xyz.shape[:2];P=xyz.reshape(-1,3);N=n.reshape(-1,3)
    L=np.linalg.norm(N,axis=1)
    valid=np.isfinite(P).all(axis=1)&np.isfinite(N).all(axis=1)&(np.max(np.abs(P),axis=1)<=10000)&(L>.9)&(L<1.1)
    total=np.zeros((len(P),3));weight=np.zeros(len(P));count=np.zeros(len(P),np.int16)
    target=float(job["timeS"]);tol=float(job.get("timeToleranceS",.02));dt=float(job.get("depthToleranceM",.04))
    require(math.isfinite(target) and 0<=target<=300 and .001<=tol<=.05 and .005<=dt<=.2,"texture time/depth gate")
    require(isinstance(job["views"],list) and 2<=len(job["views"])<=8,"two to eight views required")
    seen=set()
    provenance=[]
    source_snapshots=[]
    def retained(path,expected):
        # The local bundle may retain shared inputs beside its output directories.
        # These paths are never URLs and are not fetched by a browser or service.
        return dict(file=os.path.relpath(Path(path).resolve(),Path(out).resolve()),sha256=expected)
    inputs=dict(schema=TEXTURE_INPUT_SCHEMA,algorithm=TEXTURE_ALGORITHM,roomSha256=job["roomSha256"],timeS=target,timeToleranceS=tol,depthToleranceM=dt,geometry=retained(geom,job["geometrySha256"]),views=[])
    for v in job["views"]:
        cal=read(checked(v["calibration"],v["calibrationSha256"]))
        require(cal.get("schema")=="brainsnn.native-calibration.v1" and cal["passed"] is True and cal["roomSha256"]==job["roomSha256"],"passing matching calibration required")
        c=cal["camera"]
        R,C=validate_camera(c)
        require(c["id"] not in seen,"duplicate texture view");seen.add(c["id"])
        capture_sha=sha(v["capture"])
        cap,root=capture(v["capture"]);f=frame_at(cap,v["frameIndex"])
        require(cap["sourceSha256"]==c["sourceSha256"] and cap["cameraId"]==c["id"] and abs(f["videoTimeS"]-c["offsetS"]-target)<=tol,"unsynchronized frame")
        frame_path=child(root,f["file"])
        source_snapshots.extend(((v["calibration"],v["calibrationSha256"]),(v["capture"],capture_sha),(frame_path,f["frameSha256"]),(v["depth"],v["depthSha256"]),(v["mask"],v["maskSha256"])))
        rgb=cv2.imread(str(frame_path),cv2.IMREAD_COLOR)
        depth=bounded_npy(checked(v["depth"],v["depthSha256"]),MAX_PIXELS)
        mask=cv2.imread(checked(v["mask"],v["maskSha256"]),cv2.IMREAD_GRAYSCALE)
        require(v["frameSha256"]==f["frameSha256"] and rgb is not None and mask is not None and depth.shape==mask.shape==rgb.shape[:2]==(c["height"],c["width"]),"registered RGB/depth/mask required")
        require(np.all((mask==0)|(mask==255)),"binary visibility mask required")
        ids=np.flatnonzero(valid)
        q=(P[ids]-C)@R;z=q[:,2]
        ids=ids[z>.001];q=q[z>.001];z=q[:,2]
        u=c["fx"]*q[:,0]/z+c["cx"];vv=c["fy"]*q[:,1]/z+c["cy"]
        keep=np.isfinite(u)&np.isfinite(vv)&(u>=0)&(u<c["width"]-1)&(vv>=0)&(vv<c["height"]-1)
        ids,u,vv,z=ids[keep],u[keep],vv[keep],z[keep]
        a=np.floor(u).astype(int);b=np.floor(vv).astype(int)
        du=u-a;dv=vv-b
        to=C-P[ids];angle=np.sum(to*N[ids],axis=1)/(np.linalg.norm(to,axis=1)*L[ids])
        keep=angle>.1
        # Every pixel contributing color must see this surface. Checking just the
        # nearest pixel leaks foreground/background colors at occlusion boundaries.
        for dx,dy,blend in ((0,0,(1-du)*(1-dv)),(1,0,du*(1-dv)),(0,1,(1-du)*dv),(1,1,du*dv)):
            d=depth[b+dy,a+dx]
            visible=np.isfinite(d)&(d>0)&(np.abs(d-z)<=dt)&(mask[b+dy,a+dx]==255)
            keep &= (blend<=1e-12)|visible
        ids,u,vv,z,angle=ids[keep],u[keep],vv[keep],z[keep],angle[keep]
        if len(ids):
            # Bilinear RGB in linear light, with the entire footprint visibility-gated.
            a=np.floor(u).astype(int);b=np.floor(vv).astype(int);du=(u-a)[:,None];dv=(vv-b)[:,None]
            def linear(samples):
                s=samples[:,::-1]/255.
                return np.where(s<=.04045,s/12.92,((s+.055)/1.055)**2.4)
            color=(1-dv)*((1-du)*linear(rgb[b,a])+du*linear(rgb[b,a+1]))+dv*((1-du)*linear(rgb[b+1,a])+du*linear(rgb[b+1,a+1]))
            ww=angle/(z*z)
            total[ids]+=color*ww[:,None];weight[ids]+=ww;count[ids]+=1
        provenance.append(dict(cameraId=c["id"],sourceSha256=c["sourceSha256"],frameIndex=f["index"],videoTimeS=f["videoTimeS"],masterTimeS=f["videoTimeS"]-c["offsetS"],frameSha256=f["frameSha256"],calibrationSha256=v["calibrationSha256"],captureSha256=capture_sha,depthSha256=v["depthSha256"],maskSha256=v["maskSha256"],visibleTexels=int(len(ids))))
        inputs["views"].append(dict(cameraId=c["id"],calibration=retained(v["calibration"],v["calibrationSha256"]),capture=retained(v["capture"],capture_sha),frameIndex=f["index"],frameSha256=f["frameSha256"],depth=retained(v["depth"],v["depthSha256"]),mask=retained(v["mask"],v["maskSha256"])))
    good=weight>0;atlas=np.zeros((len(P),4),np.uint8)
    linear=total[good]/weight[good,None]
    srgb=np.where(linear<=.0031308,12.92*linear,1.055*np.power(linear,1/2.4)-.055)
    atlas[good,:3]=np.rint(np.clip(srgb,0,1)*255).astype(np.uint8)[:,::-1];atlas[good,3]=255
    for path,expected in source_snapshots:
        checked(path,expected)
    require(cv2.imwrite(str(out/"atlas.png"),atlas.reshape(h,w,4)),"atlas write failed")
    np.save(out/"view-count.npy",count.reshape(h,w),allow_pickle=False)
    require(sha(geom)==job["geometrySha256"],"geometry changed during fusion")
    return dict(schema=TEXTURE_SCHEMA,timeS=target,geometrySha256=job["geometrySha256"],roomSha256=job["roomSha256"],inputs=inputs,inputsSha256=texture_inputs_sha256(inputs),runtime=dict(numpy=np.__version__,opencv=cv2.__version__),views=provenance,atlasSha256=sha(out/"atlas.png"),viewCountSha256=sha(out/"view-count.npy"),validTexels=int(valid.sum()),coveredTexels=int(good.sum()),multiViewTexels=int((count>=2).sum()),limits=["Observed texels only; unknown alpha is zero. Deformed surface UV geometry and aligned depth supplied per frame. No neural rendering, learned deformation, or photorealism benchmark.","Local replay input paths must remain available with their exact bytes. Reproduction establishes derivation, not source authenticity, measured geometry, or model execution."])

def assemble(job,out):
    authorization(job,pose=True)
    import bisect
    import numpy as np
    cams=[];tracks=[];times=[];seen=set()
    require(3<=len(job["views"])<=8,"two fit cameras and independent holdout required")
    for v in job["views"]:
        cal=read(checked(v["calibration"],v["calibrationSha256"]))
        p=read(checked(v["pose"],v["poseSha256"]))
        require(cal["schema"]=="brainsnn.native-calibration.v1" and cal["passed"] is True and cal["roomSha256"]==job["roomSha256"],"matching qualified calibration required")
        c=cal["camera"]
        validate_camera(c)
        require(c["id"] not in seen and p["schema"]=="brainsnn.native-rtmw.v1" and p["cameraId"]==c["id"] and p["sourceSha256"]==c["sourceSha256"],"camera/pose binding failed")
        seen.add(c["id"]);cams.append(c);tracks.append(p["frames"]);times.append([f["videoTimeS"]-c["offsetS"] for f in p["frames"]])
        require(2<=len(times[-1])<=MAX_FRAMES and all(math.isfinite(t) for t in times[-1]) and all(a<b for a,b in zip(times[-1],times[-1][1:])),"invalid pose timeline")
        for i,row in enumerate(p["frames"]):
            xy=np.asarray(row["keypoints"],dtype=float);scores=np.asarray(row["scores"],dtype=float)
            require(type(row["index"]) is int and row["index"]==i and xy.shape==(133,2) and scores.shape==(133,) and np.isfinite(xy).all() and np.isfinite(scores).all(),"invalid 133-point pose frame")
            require(isinstance(row.get("frameSha256"),str) and re.fullmatch(r"[0-9a-f]{64}",row["frameSha256"]),"invalid pose frame digest")
    hold=job["holdoutCameraId"];require(hold in seen,"independent camera required")
    tol=float(job.get("timeToleranceS",.02));threshold=float(job.get("minScore",.4))
    require(.001<=tol<=.05 and .0<threshold<=1,"invalid time/score gate")
    # Browser evidence contract has a 24,000-observation budget.
    max_sampled_frames=24000//(133*len(cams))
    stride=max(1,math.ceil(len(times[0])/max_sampled_frames))
    frames=[]
    for t in times[0][::stride]:
        if not 0<=t<=300: continue
        nearest=[]
        for c,ts,rows in zip(cams,times,tracks):
            k=bisect.bisect_left(ts,t)
            choices=[i for i in (k-1,k) if 0<=i<len(ts)]
            i=min(choices,key=lambda i:abs(ts[i]-t))
            if abs(ts[i]-t)<=tol: nearest.append((c,rows[i]))
        pts=[]
        for j in range(133):
            obs=[]
            for c,row in nearest:
                x,y=row["keypoints"][j];s=row["scores"][j]
                if math.isfinite(s) and s>=threshold and 0<=x<c["width"] and 0<=y<c["height"]:
                    obs.append(dict(cameraId=c["id"],videoTimeS=row["videoTimeS"],pixel=[x,y],sigmaPx=2,frameSha256=row["frameSha256"],role="holdout" if c["id"]==hold else "fit"))
            if obs: pts.append(dict(id=f"joint-{j}",observations=obs))
        frames.append(dict(timeS=t,points=pts))
    require(frames,"no common master timeline")
    # Fixed joint IDs; no invented edges. Existing JS reconstruction marks unobserved points unknown.
    return dict(schema="brainsnn.multiview-evidence.v1",scope="consented-pose-study",authorization=dict(localOnly=True,authorizedRecording=True,consentedParticipants=True,identityTracking=False),roomSha256=job["roomSha256"],frame="right-handed-y-up-local-m",cameras=cams,timeToleranceS=tol,reprojectionGatePx=4,maxSpeedMps=10,frames=frames,skeleton=dict(jointIds=[f"joint-{j}" for j in range(133)],edges=[]))

def advisory(job,out):
    # Explicit opt-in; send only numeric aggregate metrics, not footage, poses, paths, or identity.
    require(job.get("allowAggregateAgentRequest") is True,"explicit aggregate-only network authorization required")
    report_path=checked(job["report"],job["reportSha256"])
    report=read(report_path)
    checked(report_path,job["reportSha256"])
    require(report.get("schema")=="brainsnn.multiview-report.v1","reviewed report required")
    allowed=("cameraCount","frames","observations","points","reconstructed","unknown","medianFitReprojectionPx","rmsFitReprojectionPx","fitViewCount","holdoutViewCount","holdoutWithinGate","holdoutUnavailable","medianHoldoutReprojectionPx")
    metrics={k:v for data in (report["coverage"],report["metrics"]) for k,v in data.items() if k in allowed and (v is None or type(v) in (int,float) and math.isfinite(v))}
    provider=job["provider"];require(provider=="nemotron","Nemotron provider required; use world_native_grace.py for Grace Omni")
    prefix="BRAIN_NATIVE_"+provider.upper()
    endpoint=os.environ[prefix+"_URL"];token=os.environ.get(prefix+"_TOKEN","");model=os.environ[prefix+"_MODEL"]
    u=urllib.parse.urlparse(endpoint)
    require(u.scheme=="https" and u.hostname and not u.username and not u.password and not u.query and not u.fragment and u.path.endswith("/v1/chat/completions"),"operator-configured HTTPS chat endpoint required")
    require(bool(token),"authenticated endpoint token required")
    if provider=="nemotron": require("nemotron" in model.lower(),"Nemotron model required")
    body=dict(model=model,messages=[dict(role="system",content="Draft a short advisory explaining aggregate multi-view metrics. Distinguish fit from holdout; no commands, certification or invented measurements. Human review required."),dict(role="user",content=json.dumps(metrics,allow_nan=False))],max_tokens=500,stream=False)
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self,*args,**kwargs):
            raise ValueError("agent redirect refused")
    req=urllib.request.Request(endpoint,json.dumps(body).encode(),headers={"Authorization":"Bearer "+token,"Content-Type":"application/json"},method="POST")
    with urllib.request.build_opener(NoRedirect()).open(req,timeout=30) as res:
        data=res.read(256*1024+1)
    require(len(data)<=256*1024,"oversized response")
    answer=json.loads(data)
    require(isinstance(answer,dict) and isinstance(answer.get("choices"),list) and len(answer["choices"])==1,"one completed advisory required")
    choice=answer["choices"][0]
    require(choice.get("finish_reason")=="stop","agent advisory did not complete")
    message=choice.get("message",{})
    require(message.get("role")=="assistant" and not message.get("tool_calls") and not message.get("function_call"),"advisory cannot contain tool calls")
    text=message.get("content")
    require(isinstance(text,str) and text.strip() and len(text)<=16000,"invalid advisory")
    checked(report_path,job["reportSha256"])
    return dict(schema="brainsnn.native-agent-advisory.v1",reportFileSha256=job["reportSha256"],provider=provider,requestedModel=model,reportedModel=answer.get("model"),metrics=metrics,draft=text,reviewRequired=True,hardwareCommandsAllowed=False,measurementMutationAllowed=False)

def main():
    p=argparse.ArgumentParser()
    p.add_argument("operation",choices=["decode","sam","pose","calibrate","texture","assemble","advisory"])
    p.add_argument("job",type=Path)
    p.add_argument("output",type=Path)
    args=p.parse_args()
    require(args.operation in globals(),"invalid operation")
    job=read(args.job)
    # Publish final receipt last, only after successful operation. Partial assets are not qualified.
    out=newdir(args.output)
    result=globals()[args.operation](job,out)
    write(out/"receipt.json",result)

if __name__=="__main__":
    main()
