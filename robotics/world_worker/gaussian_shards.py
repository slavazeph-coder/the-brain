"""Stream a standard binary Gaussian PLY into lossless spatial shards.

This is an operator-local packaging/extraction tool, not a Gaussian trainer,
quantizer, photogrammetric alignment method or survey certificate.
"""
from __future__ import annotations
import argparse
import gzip
import hashlib
import json
import math
from pathlib import Path
import re
import shutil
import tempfile
import numpy as np

MAX_INPUT_BYTES=32*1024**3
MAX_VERTICES=100_000_000
MAX_TILES=1024
CHUNK=32768
MAX_HEADER=65536
NAME=re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,63}$")
TILE=re.compile(r"^tile_[0-9]{4}\.bin\.gz$")
REQUIRED={"x","y","z","f_dc_0","f_dc_1","f_dc_2","opacity","scale_0","scale_1","scale_2","rot_0","rot_1","rot_2","rot_3"}

def sha(path):
    with path.open("rb") as f:return hashlib.file_digest(f,"sha256").hexdigest()

def header(f):
    lines=[];total=0
    while total<MAX_HEADER:
        raw=f.readline(MAX_HEADER-total)
        if not raw or not raw.endswith(b"\n"):raise ValueError("Truncated or oversized PLY header.")
        total+=len(raw)
        line=raw.decode("ascii").strip();lines.append(line)
        if line=="end_header":break
    if lines[:2]!=["ply","format binary_little_endian 1.0"] or lines[-1]!="end_header":
        raise ValueError("Only binary little-endian Gaussian PLY accepted.")
    n=None;props=[]
    for line in lines[2:-1]:
        p=line.split()
        if not p or p[0] in ("comment","obj_info"):continue
        if len(p)==3 and p[:2]==["element","vertex"] and n is None:n=int(p[2])
        elif n is not None and len(p)==3 and p[:2]==["property","float"] and NAME.fullmatch(p[2]) and p[2] not in props:props.append(p[2])
        else:raise ValueError("Only scalar float Gaussian vertices accepted.")
    if n is None or not 1<=n<=MAX_VERTICES or not REQUIRED<=set(props) or len(props)>128:
        raise ValueError("Invalid vertex count or Gaussian fields.")
    return n,props,total

def ply_header(n,props):
    return ("ply\nformat binary_little_endian 1.0\nelement vertex "+str(n)+"\n"+"".join("property float "+p+"\n" for p in props)+"end_header\n").encode("ascii")

def pack(source,out,tile_m):
    source,out=Path(source),Path(out)
    if out.exists() or not source.is_file() or source.is_symlink() or source.stat().st_size>MAX_INPUT_BYTES:
        raise ValueError("Need bounded source PLY and nonexistent output directory.")
    if not math.isfinite(tile_m) or not .25<=tile_m<=1000:raise ValueError("Tile size must be 0.25–1000 source units.")
    out.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out.parent,prefix=".splat-pack-") as tmp:
        root=Path(tmp);rawdir=root/"raw";rawdir.mkdir();publish=root/"publish";publish.mkdir()
        tiles={};source_hash=hashlib.sha256()
        with source.open("rb") as f:
            count,props,offset=header(f);stride=4*len(props);expected=offset+count*stride
            if source.stat().st_size!=expected:raise ValueError("PLY byte count differs from header.")
            f.seek(0);source_hash.update(f.read(offset))
            ids=[props.index(k) for k in ("x","y","z")]
            for start in range(0,count,CHUNK):
                n=min(CHUNK,count-start);raw=f.read(n*stride)
                if len(raw)!=n*stride:raise ValueError("Source truncated during pack.")
                source_hash.update(raw)
                rows=np.frombuffer(raw,dtype="<f4").reshape(n,len(props))
                if not np.isfinite(rows).all():raise ValueError("Nonfinite Gaussian attribute.")
                xyz=rows[:,ids].astype(np.float64)
                if np.max(np.abs(xyz))>1e7:raise ValueError("Rebase very large coordinates first.")
                keys=np.floor(xyz/tile_m).astype(np.int64)
                unique,inv=np.unique(keys,axis=0,return_inverse=True)
                # Stable within each tile; input order across tiles is deliberately not retained.
                order=np.argsort(inv,kind="stable")
                split=np.searchsorted(inv[order],np.arange(len(unique)+1))
                for i,key in enumerate(unique):
                    k=tuple(int(v) for v in key);indices=order[split[i]:split[i+1]];p=xyz[indices]
                    if k not in tiles:
                        if len(tiles)>=MAX_TILES:raise ValueError("Too many tiles; increase tile size.")
                        tiles[k]={"name":f"tile_{len(tiles):04d}.bin.gz","key":list(k),"count":0,
                                  "min":p.min(0).tolist(),"max":p.max(0).tolist()}
                    t=tiles[k];t["count"]+=len(indices)
                    t["min"]=np.minimum(t["min"],p.min(0)).tolist();t["max"]=np.maximum(t["max"],p.max(0)).tolist()
                    with (rawdir/t["name"]).open("ab") as w:w.write(rows[indices].tobytes())
            if f.read(1):raise ValueError("Source grew during pack.")
        for t in tiles.values():
            src=rawdir/t["name"];dst=publish/t["name"]
            if src.stat().st_size!=t["count"]*stride:raise ValueError("Tile length mismatch.")
            with src.open("rb") as a,dst.open("wb") as b:
                with gzip.GzipFile(fileobj=b,mode="wb",filename="",mtime=0,compresslevel=6) as g:shutil.copyfileobj(a,g,CHUNK*stride)
            t["bytes"]=dst.stat().st_size;t["sha256"]=sha(dst);src.unlink()
        manifest={"schema":"brainsnn.gaussian-shards.v1","sourceSha256":source_hash.hexdigest(),"sourceBytes":expected,
                  "count":count,"properties":props,"recordBytes":stride,"tileSourceUnits":tile_m,"tiles":list(tiles.values()),
                  "compressedPayloadBytes":sum(t["bytes"] for t in tiles.values()),"losslessAttributes":True,
                  "sourceOrderPreserved":False,"coordinateFrame":"source frame, scale not verified","metricVerified":False}
        (publish/"manifest.json").write_text(json.dumps(manifest,indent=2,allow_nan=False)+"\n")
        publish.rename(out)
    return manifest

def extract(root,out,max_y=None,selected=None,max_points=5_000_000):
    root,out=Path(root),Path(out);mf=root/"manifest.json"
    if out.exists() or not mf.is_file() or mf.stat().st_size>4*1024*1024 or not 1<=max_points<=MAX_VERTICES:
        raise ValueError("Invalid manifest, output or point budget.")
    m=json.loads(mf.read_bytes());props=m.get("properties");tiles=m.get("tiles")
    if (m.get("schema")!="brainsnn.gaussian-shards.v1" or not isinstance(props,list) or len(props)>128
        or not all(isinstance(p,str) and NAME.fullmatch(p) for p in props) or len(set(props))!=len(props)
        or not REQUIRED<=set(props) or not isinstance(tiles,list) or not 1<=len(tiles)<=MAX_TILES
        or m.get("recordBytes")!=4*len(props)):
        raise ValueError("Invalid Gaussian shard manifest.")
    if max_y is not None and not math.isfinite(max_y):raise ValueError("Cut height must be finite.")
    names=[t.get("name") for t in tiles]
    if (len(set(names))!=len(names) or any(not isinstance(n,str) or not TILE.fullmatch(n) for n in names)
        or any(type(t.get("count")) is not int or not 1<=t["count"]<=MAX_VERTICES for t in tiles)
        or sum(t["count"] for t in tiles)!=m.get("count") or not 1<=m["count"]<=MAX_VERTICES):
        raise ValueError("Invalid tile declarations.")
    if selected is not None and (not selected or not set(selected)<=set(names)):raise ValueError("Unknown selected tile.")
    stride=m["recordBytes"];iy=props.index("y");n=0;out.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out.parent,prefix=".splat-extract-") as tmp:
        raw=Path(tmp)/"records"
        with raw.open("wb") as w:
            for t in tiles:
                if selected is not None and t["name"] not in selected:continue
                path=root/t["name"]
                if path.is_symlink() or not path.is_file() or path.stat().st_size!=t.get("bytes") or sha(path)!=t.get("sha256"):
                    raise ValueError("Tile digest mismatch.")
                with gzip.open(path,"rb") as g:
                    for start in range(0,t["count"],CHUNK):
                        batch=min(CHUNK,t["count"]-start);b=g.read(batch*stride)
                        if len(b)!=batch*stride:raise ValueError("Tile truncated.")
                        rows=np.frombuffer(b,dtype="<f4").reshape(batch,len(props))
                        if not np.isfinite(rows).all():raise ValueError("Nonfinite tile attributes.")
                        if max_y is not None:rows=rows[rows[:,iy]<=max_y]
                        n+=len(rows)
                        if n>max_points:raise ValueError("Point budget exceeded; select fewer tiles or a cut.")
                        w.write(rows.tobytes())
                    if g.read(1):raise ValueError("Tile exceeds declared vertex count.")
        if not n:raise ValueError("No points matched the requested cut.")
        part=Path(tmp)/"result.ply"
        with part.open("wb") as w,raw.open("rb") as r:w.write(ply_header(n,props));shutil.copyfileobj(r,w)
        part.rename(out)
    return {"schema":"brainsnn.gaussian-shard-extract.v1","manifestSha256":sha(mf),"outputSha256":sha(out),
            "points":n,"bytes":out.stat().st_size,"maxYSourceUnits":max_y,"selectedTiles":selected,"metricVerified":False}

def main():
    p=argparse.ArgumentParser(description=__doc__);sub=p.add_subparsers(dest="cmd",required=True)
    a=sub.add_parser("pack");a.add_argument("source",type=Path);a.add_argument("out",type=Path);a.add_argument("--tile",type=float,default=10.)
    b=sub.add_parser("extract");b.add_argument("root",type=Path);b.add_argument("out",type=Path);b.add_argument("--max-y",type=float);b.add_argument("--tile",action="append");b.add_argument("--max-points",type=int,default=5_000_000)
    args=p.parse_args()
    result=pack(args.source,args.out,args.tile) if args.cmd=="pack" else extract(args.root,args.out,args.max_y,args.tile,args.max_points)
    print(json.dumps(result,indent=2,allow_nan=False))

if __name__=="__main__":main()
