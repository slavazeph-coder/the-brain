"""Convert an authorized 4DAnything reconstruction into BrainSNN's existing 4D viewer.

No model inference, pickle loading, physical-scale claim or automatic licensing approval.
"""
import argparse
import hashlib
import importlib.util
import json
import math
from pathlib import Path
import tempfile
import zipfile

import numpy as np

PIN="991f843e801118d13b226ad2b7a6b761d79027e9"
MIB=1024**2
MAX_TRACK_BYTES=256*MIB
MAX_POINTS=200_000
MAX_FRAMES=32
helper=Path(__file__).resolve().parents[1]/"world-open4dgs/make_playground_preview.py"
spec=importlib.util.spec_from_file_location("preview",helper)
preview=importlib.util.module_from_spec(spec)
spec.loader.exec_module(preview)

def require(ok,msg):
    if not ok:
        raise ValueError(msg)

def digest(path,limit):
    require(path.is_file() and not path.is_symlink() and 0<path.stat().st_size<=limit,"Missing or oversized input: "+path.name)
    h=hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda:f.read(MIB),b""):
            h.update(block)
    return h.hexdigest()

def read_json(path):
    sha=digest(path,MIB)
    return json.loads(path.read_bytes()),sha

def read_tracks(path,space):
    sha=digest(path,MAX_TRACK_BYTES)
    with zipfile.ZipFile(path) as z:
        items=z.infolist()
        require(len(items)==3 and {i.filename for i in items}=={"object.npy","camera.npy","canonical.npy"} and
                sum(i.file_size for i in items)<=MAX_TRACK_BYTES,"Unexpected or oversized track archive.")
        # Inspect array headers before loading, including shape and dtype.
        shapes={}
        for entry in items:
            with z.open(entry) as f:
                version=np.lib.format.read_magic(f)
                require(version in ((1,0),(2,0)),"Unsupported track array header.")
                read=np.lib.format.read_array_header_1_0 if version==(1,0) else np.lib.format.read_array_header_2_0
                shape,order,dtype=read(f)
                require(dtype.kind=="f" and dtype.itemsize in (4,8) and len(shape) in (2,3) and
                        all(0<n<=MAX_POINTS for n in shape) and math.prod(shape)*dtype.itemsize==entry.file_size-f.tell(),
                        "Invalid track array shape or type.")
                shapes[entry.filename]=shape
        shape=shapes[space+".npy"]
        require(len(shape)==3 and 2<=shape[0]<=MAX_FRAMES and shape[2]==3 and
                shapes["object.npy"]==shapes["camera.npy"]==shape and shapes["canonical.npy"]==(shape[1],3),
                "Inconsistent canonical track dimensions.")
    with np.load(path,allow_pickle=False) as z:
        tracks=z[space]
        canonical=z["canonical"]
    require(np.isfinite(tracks).all() and np.isfinite(canonical).all(),"Nonfinite track coordinates.")
    require(np.max(np.abs(tracks))<=1e7 and np.max(np.abs(canonical))<=1e7,"Track coordinates exceed preview budget.")
    require(digest(path,MAX_TRACK_BYTES)==sha,"Track archive changed during import.")
    return tracks,sha

def positions(path,count):
    with path.open("rb") as f:
        _,_,record,names=preview.read_header(f,count)
        indices=[names.index(a) for a in ("x","y","z")]
        result=np.array([[row[i] for i in indices] for row in record.iter_unpack(f.read())])
    require(result.shape==(count,3),"Invalid retained position count.")
    return result

def convert(clip,out,*,fps,space="object",max_points=20_000):
    require(space in ("object","camera"),"Choose object or camera space.")
    require(type(fps) in (int,float) and math.isfinite(fps) and 1<=fps<=240,"Enter the actual sampled playback FPS (1–240).")
    require(type(max_points) is int and 1<=max_points<=20_000,"Choose 1–20,000 preview points.")
    clip=Path(clip);out=Path(out)
    require(not out.exists() and not out.is_symlink(),"Choose a new output directory.")
    recon=clip/"recon"
    meta,meta_sha=read_json(recon/"meta.json")
    layout,layout_sha=read_json(recon/"layout.json")
    tracks,tracks_sha=read_tracks(recon/"tracks.npz",space)
    count,n,_=tracks.shape
    names=meta.get("frames")
    require(meta.get("num_frames")==count and isinstance(names,list) and len(names)==count and
            all(isinstance(x,str) and 0<len(x)<=255 and Path(x).name==x for x in names) and len(set(names))==count and
            layout.get("frames")==names and isinstance(layout.get("layout"),list) and len(layout["layout"])==count,
            "Frame ledger and tracks disagree.")
    # Retain one deterministic subset of canonical row IDs over the complete clip.
    chosen=min(n,max_points)
    ids=np.arange(chosen,dtype=np.int64)*n//chosen
    out.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out.parent,prefix=".4danything-") as scratch:
        stage=Path(scratch)
        rows=[]
        for i in range(count):
            source=recon/space/f"{i:04d}.ply"
            digest(source,64*MIB)
            name=f"frame_{i:06d}.ply"
            item=preview.make_frame(source,stage/name,n,chosen,64*MIB)
            require(item["retained_rows"]==chosen,"Frame exceeded stable subset budget.")
            # Do not claim correspondence unless retained PLY positions match the
            # actual upstream track rows. Fail rather than permute or guess.
            require(np.allclose(positions(stage/name,chosen),tracks[i,ids],rtol=1e-5,atol=1e-5),
                    "PLY rows differ from canonical track positions.")
            rows.append({"name":name,"sha256":item["preview_sha256"],"bytes":item["preview_bytes"],
                         "sourceSha256":item["source_sha256"],"sourceFrame":names[i]})
        require(sum(row["bytes"] for row in rows)<=510*MIB,"Preview exceeds browser sequence budget.")
        metadata={"fps":fps,"start_frame":0,"n_frames":count,"per_frame_counts":[chosen]*count}
        raw=(json.dumps(metadata,indent=2)+"\n").encode()
        (stage/"export_meta.json").write_bytes(raw)
        report={"schema":"brainsnn.4danything.preview.v1","sourceFormat":"4DAnything",
                "referenceRevision":PIN,"sourceMetaSha256":meta_sha,"sourceLayoutSha256":layout_sha,
                "sourceTracksSha256":tracks_sha,"metadataSha256":hashlib.sha256(raw).hexdigest(),
                "space":space,"fpsBasis":"operator-entered sampled playback rate","fps":fps,
                "frames":rows,"canonicalPointCount":n,"retainedPointCount":chosen,
                "retainedCorrespondenceChecked":True,"sourceModelIdentityVerified":False,
                "inferenceExecuted":False,"metricVerified":False,"collisionValidated":False,
                "usage":"visual research review only; confirm upstream and input rights independently"}
        (stage/"4danything-receipt.json").write_text(json.dumps(report,indent=2,allow_nan=False)+"\n")
        preview.publish(stage,out)
    return report

if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--clip",type=Path,required=True)
    p.add_argument("--out",type=Path,required=True)
    p.add_argument("--fps",type=float,required=True)
    p.add_argument("--space",choices=("object","camera"),default="object")
    p.add_argument("--max-points",type=int,default=20_000)
    a=p.parse_args()
    print(json.dumps(convert(a.clip,a.out,fps=a.fps,space=a.space,max_points=a.max_points),indent=2))
