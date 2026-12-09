"""Derive fixed relative pose measurements from calibrated, registered RGB-D pairs.

The fit uses only pixel matches and sensor depth, not the supplied initial poses,
absolute ground truth, learned depth or the pose-graph solution. No network or
robot control. Imported calibration and time synchronization are declarations.
"""
from __future__ import annotations
import argparse
import hashlib
import json
import math
from pathlib import Path
import re
import numpy as np
import cv2

SCHEMA = "brainsnn-rgbd-constraint-input/v1"
MAX_FRAMES = 2048
MAX_PAIRS = 8192
MAX_IMAGE_BYTES = 32 * 1024 * 1024
MAX_PIXELS = 4_000_000
ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}")
SHA = re.compile(r"[a-f0-9]{64}")


def need(condition, message):
    if not condition:
        raise ValueError(message)


def ident(value):
    return isinstance(value, str) and ID.fullmatch(value) is not None and ".." not in value


def number(value, lo, hi):
    return type(value) in (int, float) and math.isfinite(value) and lo <= value <= hi


def read_json(path):
    need(path.is_file() and path.stat().st_size <= 8 * 1024 * 1024, "Invalid or oversized manifest.")
    return json.loads(path.read_text(encoding="utf-8"))


def bound_bytes(root, record):
    need(isinstance(record, dict) and isinstance(record.get("file"), str)
         and isinstance(record.get("sha256"), str) and SHA.fullmatch(record["sha256"]),
         "File and SHA-256 binding required.")
    relative = Path(record["file"])
    need(not relative.is_absolute() and all(part not in ("..", ".") for part in relative.parts), "Unsafe input path.")
    path = root / relative
    need(path.resolve().is_relative_to(root.resolve()) and path.is_file()
         and path.stat().st_size <= MAX_IMAGE_BYTES, "Missing or oversized image.")
    payload = path.read_bytes()
    need(len(payload) <= MAX_IMAGE_BYTES and hashlib.sha256(payload).hexdigest() == record["sha256"], "Input digest mismatch.")
    return payload


def rotation_to_quat(r):
    # Stable eigenvector form, XYZW, deterministic sign.
    k = np.array([
        [r[0,0]-r[1,1]-r[2,2], r[1,0]+r[0,1], r[2,0]+r[0,2], r[2,1]-r[1,2]],
        [r[1,0]+r[0,1], r[1,1]-r[0,0]-r[2,2], r[2,1]+r[1,2], r[0,2]-r[2,0]],
        [r[2,0]+r[0,2], r[2,1]+r[1,2], r[2,2]-r[0,0]-r[1,1], r[1,0]-r[0,1]],
        [r[2,1]-r[1,2], r[0,2]-r[2,0], r[1,0]-r[0,1], np.trace(r)]]) / 3.0
    _, v = np.linalg.eigh(k)
    q = v[:, -1]
    if q[3] < 0:
        q = -q
    return q.tolist()


def rigid(a, b):
    """Return proper rigid transform from b coordinates to a coordinates."""
    a, b = np.asarray(a, dtype=float), np.asarray(b, dtype=float)
    need(a.shape == b.shape and a.ndim == 2 and a.shape[1] == 3 and len(a) >= 3
         and np.isfinite(a).all() and np.isfinite(b).all(), "Finite paired 3-D points required.")
    ac, bc = a-a.mean(axis=0), b-b.mean(axis=0)
    u, s, vt = np.linalg.svd(bc.T @ ac)
    need(s[0] > 1e-8 and s[1] > max(1e-8, s[0]*1e-4), "Degenerate spatial support.")
    r = vt.T @ u.T
    if np.linalg.det(r) < 0:
        vt[-1, :] *= -1
        r = vt.T @ u.T
    return r, a.mean(axis=0)-r @ b.mean(axis=0)


def residual(a, b, r, t):
    return np.linalg.norm(a-(b @ r.T+t), axis=1)


def robust_relative(a, b, threshold=.035, seed=0):
    """RANSAC fit on one match subset; score untouched matches separately."""
    a, b = np.asarray(a, dtype=float), np.asarray(b, dtype=float)
    need(a.shape == b.shape and a.ndim == 2 and a.shape[1] == 3 and 40 <= len(a) <= 4000
         and np.isfinite(a).all() and np.isfinite(b).all()
         and number(threshold, .005, .2), "Require 40–4000 finite RGB-D correspondences.")
    rng = np.random.default_rng(seed)
    order = rng.permutation(len(a))
    fit, check = order[len(order)//4:], order[:len(order)//4]
    best = None
    for _ in range(256):
        subset = rng.choice(fit, 3, replace=False)
        try:
            r, t = rigid(a[subset], b[subset])
        except ValueError:
            continue
        err = residual(a[fit], b[fit], r, t)
        good = fit[err <= threshold]
        score = (len(good), -float(np.median(err)))
        if len(good) >= 24 and (best is None or score > best[0]):
            best = (score, good)
    need(best is not None and len(best[1]) >= math.ceil(.65*len(fit)), "Weak RANSAC consensus.")
    r, t = rigid(a[best[1]], b[best[1]])
    fit_err = residual(a[fit], b[fit], r, t)
    check_err = residual(a[check], b[check], r, t)
    # Independent within-pair check remains outside fitting. Report all errors;
    # no silently removed held-out outliers. Distinct graph holdout pairs are a second split.
    need(float(np.mean(fit_err <= threshold)) >= .65
         and float(np.mean(check_err <= threshold)) >= .65
         and float(np.median(check_err)) <= threshold, "Independent match support rejected.")
    return r, t, {"matches":len(a), "fitMatches":len(fit), "checkMatches":len(check),
                  "fitInlierFraction":float(np.mean(fit_err <= threshold)),
                  "checkInlierFraction":float(np.mean(check_err <= threshold)),
                  "checkMedianM":float(np.median(check_err)),
                  "checkP95M":float(np.quantile(check_err, .95))}


def prepare_frame(root, row, orb, default_cal, scale, max_skew_ms):
    need(isinstance(row, dict) and ident(row.get("id")) and ident(row.get("sessionId")), "Invalid frame identity.")
    need(number(row.get("rgbTimestampMs"), 0, 9e15) and number(row.get("depthTimestampMs"), 0, 9e15)
         and abs(row["rgbTimestampMs"]-row["depthTimestampMs"]) <= max_skew_ms, "RGB/depth synchronization exceeds declared bound.")
    cal = row.get("camera", default_cal)
    need(isinstance(cal, dict) and all(number(cal.get(k), .0001 if k in ("fx","fy") else -4000, 20000) for k in ("fx","fy","cx","cy")), "Calibrated rectified pinhole intrinsics required.")
    # Header preflight using Pillow before OpenCV allocation; accept PNG/JPEG RGB and
    # lossless 16-bit PNG depth, reject huge compressed rasters and EXIF rotation.
    from io import BytesIO
    from PIL import Image
    rgb_bytes, depth_bytes = bound_bytes(root, row["rgb"]), bound_bytes(root, row["depth"])
    with Image.open(BytesIO(rgb_bytes)) as im:
        need(im.format in ("PNG","JPEG") and im.width*im.height <= MAX_PIXELS and im.getexif().get(274,1)==1, "Unsupported or oversized RGB raster.")
        shape = (im.height, im.width)
    with Image.open(BytesIO(depth_bytes)) as im:
        need(im.format == "PNG" and (im.height,im.width)==shape and im.width*im.height <= MAX_PIXELS, "Depth must be a registered PNG.")
    gray = cv2.imdecode(np.frombuffer(rgb_bytes,np.uint8),cv2.IMREAD_GRAYSCALE)
    depth = cv2.imdecode(np.frombuffer(depth_bytes,np.uint8),cv2.IMREAD_UNCHANGED)
    need(gray is not None and depth is not None and gray.shape == shape and depth.shape == shape
         and depth.dtype == np.uint16, "Expect same-size rectified RGB and unsigned 16-bit depth.")
    need(0 <= cal["cx"] < shape[1] and 0 <= cal["cy"] < shape[0], "Principal point outside raster.")
    keypoints, desc = orb.detectAndCompute(gray, None)
    need(desc is not None and len(keypoints)>=40, "Insufficient image features.")
    xy = np.asarray([k.pt for k in keypoints], dtype=float)
    u, v = np.rint(xy).astype(int).T
    u, v = np.clip(u,0,shape[1]-1), np.clip(v,0,shape[0]-1)
    z = depth[v,u].astype(float)*scale
    valid = (z>=.1)&(z<=20.)
    # Discard depth discontinuities and invalid neighboring samples.
    z2 = depth[v, np.clip(u+1,0,shape[1]-1)].astype(float)*scale
    z3 = depth[np.clip(v+1,0,shape[0]-1),u].astype(float)*scale
    valid &= (z2>=.1)&(z3>=.1)&(np.abs(z-z2)<=.05)&(np.abs(z-z3)<=.05)
    xyz = np.column_stack(((xy[:,0]-cal["cx"])*z/cal["fx"],(xy[:,1]-cal["cy"])*z/cal["fy"],z))
    return {"row":row,"xyz":xyz,"desc":desc,"valid":valid}


def correspondences(a,b):
    matcher=cv2.BFMatcher(cv2.NORM_HAMMING)
    def directed(x,y):
        return {m.queryIdx:m.trainIdx for pair in matcher.knnMatch(x,y,k=2)
                if len(pair)==2 for m,n in [pair] if m.distance<.8*n.distance}
    ab,ba=directed(a["desc"],b["desc"]),directed(b["desc"],a["desc"])
    pairs=[(i,j) for i,j in sorted(ab.items()) if ba.get(j)==i and a["valid"][i] and b["valid"][j]]
    need(len(pairs)>=40,"Insufficient reciprocal RGB-D matches.")
    i,j=np.asarray(pairs,dtype=int).T
    return a["xyz"][i], b["xyz"][j]


def build(root, manifest):
    need(manifest.get("schema")==SCHEMA and manifest.get("origin") in ("authored","recorded")
         and ident(manifest.get("graphId")) and ident(manifest.get("scaleReference"))
         and manifest.get("rectifiedRegistered") is True
         and number(manifest.get("depthUnitM"),.000001,.1)
         and number(manifest.get("maxSkewMs"),0,50)
         and number(manifest.get("ransacThresholdM"),.005,.2), "Declare a calibrated registered RGB-D acquisition protocol.")
    rows,pairs=manifest.get("frames"),manifest.get("pairs")
    need(isinstance(rows,list) and 2<=len(rows)<=MAX_FRAMES and isinstance(pairs,list) and 1<=len(pairs)<=MAX_PAIRS,"Frame or pair bounds exceeded.")
    ids=[r.get("id") for r in rows]
    need(all(ident(i) for i in ids) and len(set(ids))==len(ids) and manifest.get("anchorId") in ids,"Invalid or duplicate frame IDs.")
    by_id=dict(zip(ids,rows))
    # Freeze pair assignment before any measurement. No fit-to-holdout promotion.
    seen=set()
    for pair in pairs:
        a,b=pair.get("from"),pair.get("to")
        need(a in by_id and b in by_id and a!=b and pair.get("split") in ("fit","holdout"),"Invalid predeclared pair.")
        key=tuple(sorted((a,b)))
        need(key not in seen,"Duplicate view pair.");seen.add(key)
    cv2.setNumThreads(1)
    orb=cv2.ORB_create(nfeatures=2400)
    from functools import lru_cache
    @lru_cache(maxsize=32)
    def load(i):
        return prepare_frame(root,by_id[i],orb,manifest.get("camera"),manifest["depthUnitM"],manifest["maxSkewMs"])
    nodes=[]
    # Initial poses are copied unchanged; never enter relative measurement fitting.
    for row in rows:
        p,q=row.get("initialPosition"),row.get("initialQuaternion")
        need(isinstance(p,list) and len(p)==3 and all(number(x,-1e6,1e6) for x in p)
             and isinstance(q,list) and len(q)==4 and all(number(x,-1,1) for x in q)
             and abs(math.hypot(*q)-1)<=1e-5,"Valid initial camera-to-common-frame pose required.")
        # Hash every source, including a frame whose pairs later fail.
        bound_bytes(root,row["rgb"]);bound_bytes(root,row["depth"])
        nodes.append({"id":row["id"],"sessionId":row["sessionId"],"sourceSha256":row["rgb"]["sha256"],"position":p,"quaternion":q})
    need(len({n["sourceSha256"] for n in nodes})==len(nodes),"Duplicate RGB source bytes.")
    edges,diagnostics=[],[]
    for index,pair in enumerate(pairs):
        a,b=pair["from"],pair["to"]
        try:
            aa,bb=correspondences(load(a),load(b))
            r,t,stats=robust_relative(aa,bb,manifest["ransacThresholdM"],index)
            eid=f"pair-{index}"
            # Bind both raw RGB/depth inputs and the predeclared pair; the audit retains failures.
            evidence=hashlib.sha256(json.dumps([pair,by_id[a]["rgb"],by_id[a]["depth"],by_id[b]["rgb"],by_id[b]["depth"]],
                                               sort_keys=True,separators=(",",":")).encode()).hexdigest()
            edges.append({"id":eid,"referenceId":evidence,"split":pair["split"],"from":a,"to":b,
                          "translation":t.tolist(),"quaternion":rotation_to_quat(r),"weight":1})
            diagnostics.append({"pair":pair,"status":"accepted","referenceId":evidence,**stats})
        except (ValueError,cv2.error) as exc:
            diagnostics.append({"pair":pair,"status":"rejected","reason":str(exc)[:250]})
    adjacent={i:[] for i in ids}
    for e in edges:
        if e["split"]=="fit":
            adjacent[e["from"]].append(e["to"]);adjacent[e["to"]].append(e["from"])
    visited={manifest["anchorId"]};queue=list(visited)
    for i in queue:
        for j in adjacent[i]:
            if j not in visited:
                visited.add(j);queue.append(j)
    graph={"schema":"brainsnn-spatial-constraint-graph/v1","origin":manifest["origin"],"graphId":manifest["graphId"],
           "anchorId":manifest["anchorId"],"units":"declared-metres","scaleReference":manifest["scaleReference"],
           "translationSigma":manifest["ransacThresholdM"],"rotationSigma":.08,"nodes":nodes,"edges":edges}
    audit={"schema":"brainsnn-rgbd-constraint-audit/v1","graphId":manifest["graphId"],"origin":manifest["origin"],
           "sourceManifestSha256":hashlib.sha256(json.dumps(manifest,sort_keys=True,separators=(",",":"),allow_nan=False).encode()).hexdigest(),
           "fitConnected":len(visited)==len(ids),"unconnectedFrames":sorted(set(ids)-visited),
           "acceptedFit":sum(e["split"]=="fit" for e in edges),"acceptedHoldout":sum(e["split"]=="holdout" for e in edges),
           "pairs":diagnostics,"metricVerified":False,"geometryRegenerated":False,"dispatchAllowed":False}
    return (graph if audit["fitConnected"] else None),audit


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest",type=Path);parser.add_argument("out",type=Path)
    args=parser.parse_args()
    manifest=read_json(args.manifest)
    graph,audit=build(args.manifest.parent,manifest)
    args.out.mkdir(parents=True,exist_ok=False)
    (args.out/"audit.json").write_text(json.dumps(audit,indent=2,allow_nan=False)+"\n")
    if graph is None:
        raise SystemExit("Fit graph disconnected; audit retained, no graph exported.")
    (args.out/"graph.json").write_text(json.dumps(graph,separators=(",",":"),allow_nan=False)+"\n")
    print(json.dumps({k:audit[k] for k in ("fitConnected","acceptedFit","acceptedHoldout","metricVerified")}))
if __name__=="__main__":
    main()
