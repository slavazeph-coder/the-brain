"""Convert an authorized 4DAnything reconstruction into BrainSNN's existing 4D viewer.

No model inference, pickle loading, physical-scale claim or automatic licensing approval.
"""
import argparse
from contextlib import contextmanager
import hashlib
import importlib.util
import io
import json
import math
import os
from pathlib import Path
import stat
import tempfile
import zipfile

import numpy as np

PIN="991f843e801118d13b226ad2b7a6b761d79027e9"
MIB=1024**2
MAX_TRACK_BYTES=256*MIB
MAX_POINTS=200_000
MAX_FRAMES=32
MAX_FRAME_BYTES=64*MIB
MAX_SEQUENCE_BYTES=512*MIB
helper=Path(__file__).resolve().parents[1]/"world-open4dgs/make_playground_preview.py"
spec=importlib.util.spec_from_file_location("preview",helper)
preview=importlib.util.module_from_spec(spec)
spec.loader.exec_module(preview)

def require(ok,msg):
    if not ok:
        raise ValueError(msg)

@contextmanager
def regular_input(path,limit):
    path=Path(path)
    # Open before checking the inode, without following a file symlink or
    # blocking on a FIFO swapped into the path between a stat and an open.
    flags=os.O_RDONLY|getattr(os,"O_NOFOLLOW",0)|getattr(os,"O_NONBLOCK",0)
    try:
        descriptor=os.open(path,flags)
    except OSError as error:
        raise ValueError("Missing regular input: "+path.name) from error
    with os.fdopen(descriptor,"rb") as stream:
        info=os.fstat(stream.fileno())
        require(stat.S_ISREG(info.st_mode) and not path.is_symlink() and 0<info.st_size<=limit,
                "Missing or oversized input: "+path.name)
        yield stream,info.st_size

def digest(path,limit):
    h=hashlib.sha256();total=0
    with regular_input(path,limit) as (stream,size):
        for block in iter(lambda:stream.read(MIB),b""):
            total+=len(block)
            require(total<=limit,"Input grew beyond its byte budget: "+Path(path).name)
            h.update(block)
        require(total==size,"Input changed size while reading: "+Path(path).name)
    return h.hexdigest()

def snapshot(path,limit):
    with regular_input(path,limit) as (stream,size):
        raw=stream.read(limit+1)
    require(len(raw)==size and len(raw)<=limit,"Input changed size while reading: "+Path(path).name)
    return raw,hashlib.sha256(raw).hexdigest()

def read_json(path):
    raw,sha=snapshot(path,MIB)
    def pairs(items):
        result={}
        for key,value in items:
            require(key not in result,"Duplicate JSON key: "+key[:80])
            result[key]=value
        return result
    def constant(value):
        raise ValueError("Nonfinite JSON value: "+value)
    def number(value):
        parsed=float(value)
        require(math.isfinite(parsed),"Nonfinite JSON number.")
        return parsed
    try:
        result=json.loads(raw,object_pairs_hook=pairs,parse_constant=constant,parse_float=number)
    except (UnicodeError,RecursionError) as error:
        raise ValueError("Invalid JSON metadata: "+path.name) from error
    require(isinstance(result,dict),"Metadata must be a JSON object: "+path.name)
    return result,sha

def read_tracks(path,space):
    require(space in ("object","camera"),"Choose object or camera space.")
    # Parse and load the same bounded bytes. Reopening the source after header
    # validation would let a changing file bypass the allocation bounds.
    raw,sha=snapshot(path,MAX_TRACK_BYTES)
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        items=z.infolist()
        require(len(items)==3 and {i.filename for i in items}=={"object.npy","camera.npy","canonical.npy"} and
                sum(i.file_size for i in items)<=MAX_TRACK_BYTES and
                all(i.compress_type in (zipfile.ZIP_STORED,zipfile.ZIP_DEFLATED) and not i.flag_bits&1 for i in items),
                "Unexpected or oversized track archive.")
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
        with z.open(space+".npy") as stream:
            tracks=np.lib.format.read_array(stream,allow_pickle=False)
        with z.open("canonical.npy") as stream:
            canonical=np.lib.format.read_array(stream,allow_pickle=False)
    require(np.isfinite(tracks).all() and np.isfinite(canonical).all(),"Nonfinite track coordinates.")
    require(np.max(np.abs(tracks))<=1e7 and np.max(np.abs(canonical))<=1e7,"Track coordinates exceed preview budget.")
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
    require(type(meta.get("num_frames")) is int and meta["num_frames"]==count and isinstance(names,list) and len(names)==count and
            all(isinstance(x,str) and 0<len(x)<=255 and Path(x).name==x and
                not any(c in x for c in ("\\","/","\x00")) and all(ord(c)>=32 for c in x) for x in names) and len(set(names))==count and
            layout.get("frames")==names and isinstance(layout.get("layout"),list) and len(layout["layout"])==count,
            "Frame ledger and tracks disagree.")
    # Retain one deterministic subset of canonical row IDs over the complete clip.
    chosen=min(n,max_points)
    ids=np.arange(chosen,dtype=np.int64)*n//chosen
    out.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out.parent,prefix=".4danything-") as scratch:
        stage=Path(scratch)
        rows=[]
        frame_budget=min(MAX_FRAME_BYTES,(MAX_SEQUENCE_BYTES-2*MIB)//count)
        for i in range(count):
            source=recon/space/f"{i:04d}.ply"
            source_sha=digest(source,MAX_FRAME_BYTES)
            name=f"frame_{i:06d}.ply"
            item=preview.make_frame(source,stage/name,n,chosen,frame_budget)
            require(item["source_sha256"]==source_sha,"Source PLY changed during import.")
            require(item["retained_rows"]==chosen,"Frame exceeded stable subset budget.")
            # Do not claim correspondence unless retained PLY positions match the
            # actual upstream track rows. Fail rather than permute or guess.
            # The pinned SAM3D exporter writes get_xyz as f4 without filtering
            # or reordering, exactly the representation saved in tracks.npz.
            # Relative tolerance could silently accept metre-scale mistakes at
            # large coordinates; compare the actual float32 representation.
            require(np.array_equal(positions(stage/name,chosen),tracks[i,ids].astype(np.float32)),
                    "PLY rows differ from canonical track positions.")
            rows.append({"name":name,"sha256":item["preview_sha256"],"bytes":item["preview_bytes"],
                         "sourceSha256":item["source_sha256"],"sourceFrame":names[i]})
        require(sum(row["bytes"] for row in rows)<=MAX_SEQUENCE_BYTES-2*MIB,"Preview exceeds browser sequence budget.")
        for source,expected,limit in ((recon/"meta.json",meta_sha,MIB),(recon/"layout.json",layout_sha,MIB),
                                      (recon/"tracks.npz",tracks_sha,MAX_TRACK_BYTES)):
            require(digest(source,limit)==expected,"Source ledger changed during import: "+source.name)
        metadata={"fps":fps,"start_frame":0,"n_frames":count,"per_frame_counts":[chosen]*count}
        raw=(json.dumps(metadata,indent=2)+"\n").encode()
        (stage/"export_meta.json").write_bytes(raw)
        report={"schema":"brainsnn.4danything.preview.v1","sourceFormat":"4DAnything",
                "referenceRevision":PIN,"sourceMetaSha256":meta_sha,"sourceLayoutSha256":layout_sha,
                "sourceTracksSha256":tracks_sha,"metadataSha256":hashlib.sha256(raw).hexdigest(),
                "space":space,"fpsBasis":"operator-entered sampled playback rate","fps":fps,
                "frames":rows,"canonicalPointCount":n,"retainedPointCount":chosen,
                "retainedRowRule":"floor(i * canonicalPointCount / retainedPointCount)",
                "retainedRowsSha256":hashlib.sha256(ids.astype("<u4").tobytes()).hexdigest(),
                "correspondenceComparison":"exact retained float32 XYZ",
                "retainedCorrespondenceChecked":True,"sourceModelIdentityVerified":False,
                "inferenceExecuted":False,"metricVerified":False,"collisionValidated":False,
                "usage":"visual research review only; confirm upstream and input rights independently"}
        (stage/"4danything-receipt.json").write_text(json.dumps(report,indent=2,allow_nan=False)+"\n")
        require(sum(path.stat().st_size for path in stage.iterdir())<=MAX_SEQUENCE_BYTES,"Preview exceeds browser sequence budget.")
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
