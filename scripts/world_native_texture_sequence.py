#!/usr/bin/env python3
"""Export time-indexed observed UV texture + moving mesh GLBs.
Geometry/deformation and registered RGB-D are supplied, never guessed.
"""
import argparse
import hashlib
import json
import struct
import math
from pathlib import Path
import numpy as np
from world_native_multiview import authorization,checked,read,write,newdir,texture,require,sha,bounded_npz,TEXTURE_SCHEMA

def atlas_png(path):
    """Check PNG dimensions before native decoding; unknown texels keep zero alpha."""
    import cv2
    path=Path(path)
    require(path.is_file() and path.stat().st_size<=16*1024*1024,"texture PNG exceeds budget")
    data=path.read_bytes()
    require(len(data)>=33 and data[:8]==b"\x89PNG\r\n\x1a\n" and data[12:16]==b"IHDR","RGBA PNG required")
    w,h,depth,color=struct.unpack(">IIBB",data[16:26])
    require(1<=w<=1024 and 1<=h<=1024 and depth==8 and color==6,"bounded eight-bit RGBA PNG required")
    rgba=cv2.imdecode(np.frombuffer(data,dtype=np.uint8),cv2.IMREAD_UNCHANGED)
    require(rgba is not None and rgba.shape==(h,w,4) and rgba.dtype==np.uint8,"invalid RGBA atlas")
    require(np.all((rgba[:,:,3]==0)|(rgba[:,:,3]==255)),"binary observed/unknown atlas alpha required")
    return data

def glb(path,geometry,atlas,topology=None,geometry_sha256=None,atlas_sha256=None):
    geometry_sha256=geometry_sha256 or sha(geometry)
    atlas_sha256=atlas_sha256 or sha(atlas)
    checked(geometry,geometry_sha256);checked(atlas,atlas_sha256)
    arrays=bounded_npz(geometry,{"vertices":200000*3,"uv":200000*2,"triangles":400000*3})
    vertices=np.asarray(arrays["vertices"],dtype="<f4")
    uv=np.asarray(arrays["uv"],dtype="<f4")
    raw=arrays["triangles"]
    require(vertices.ndim==2 and vertices.shape[1]==3 and 3<=len(vertices)<=200000 and np.isfinite(vertices).all() and np.max(np.abs(vertices))<=10000,"invalid mesh")
    require(uv.shape==(len(vertices),2) and np.isfinite(uv).all() and np.all((uv>=0)&(uv<=1)),"UV coordinates required")
    require(raw.ndim==2 and raw.shape[1]==3 and 1<=len(raw)<=400000 and np.issubdtype(raw.dtype,np.integer) and raw.min()>=0 and raw.max()<len(vertices),"invalid mesh indices")
    faces=raw.astype("<u4")
    require(np.all((faces[:,0]!=faces[:,1])&(faces[:,0]!=faces[:,2])&(faces[:,1]!=faces[:,2])),"degenerate face indices")
    corners=vertices[faces].astype(np.float64)
    require(np.all(np.linalg.norm(np.cross(corners[:,1]-corners[:,0],corners[:,2]-corners[:,0]),axis=1)>1e-12),"zero-area mesh triangle")
    digest=hashlib.sha256(uv.tobytes()+faces.tobytes()).hexdigest()
    require(topology is None or topology==digest,"UV topology changes across sequence")
    binary=bytearray();views=[]
    def add(b,target=None):
        while len(binary)%4:binary.append(0)
        view=dict(buffer=0,byteOffset=len(binary),byteLength=len(b))
        if target:view["target"]=target
        binary.extend(b);views.append(view);return len(views)-1
    image=atlas_png(atlas)
    checked(geometry,geometry_sha256);checked(atlas,atlas_sha256)
    add(vertices.tobytes(),34962);add(uv.tobytes(),34962);add(faces.tobytes(),34963);add(image)
    acc=[dict(bufferView=0,componentType=5126,count=len(vertices),type="VEC3",min=vertices.min(axis=0).tolist(),max=vertices.max(axis=0).tolist()),dict(bufferView=1,componentType=5126,count=len(uv),type="VEC2"),dict(bufferView=2,componentType=5125,count=faces.size,type="SCALAR")]
    while len(binary)%4:binary.append(0)
    doc={"asset":{"version":"2.0","generator":"BrainSNN native UV fusion"},"extensionsUsed":["KHR_materials_unlit"],"scene":0,"scenes":[{"nodes":[0]}],"nodes":[{"mesh":0}],"meshes":[{"primitives":[{"attributes":{"POSITION":0,"TEXCOORD_0":1},"indices":2,"material":0}]}],"materials":[{"pbrMetallicRoughness":{"baseColorTexture":{"index":0},"metallicFactor":0,"roughnessFactor":1},"extensions":{"KHR_materials_unlit":{}},"alphaMode":"MASK","alphaCutoff":.5,"doubleSided":True}],"textures":[{"source":0,"sampler":0}],"samplers":[{"magFilter":9729,"minFilter":9729,"wrapS":33071,"wrapT":33071}],"images":[{"bufferView":3,"mimeType":"image/png"}],"buffers":[{"byteLength":len(binary)}],"bufferViews":views,"accessors":acc}
    j=json.dumps(doc,separators=(",",":"),allow_nan=False).encode()
    j+=b" "*((-len(j))%4)
    with Path(path).open("xb") as f:
        f.write(struct.pack("<4sII",b"glTF",2,12+8+len(j)+8+len(binary)))
        f.write(struct.pack("<I4s",len(j),b"JSON"));f.write(j)
        f.write(struct.pack("<I4s",len(binary),b"BIN\0"));f.write(binary)
    return digest

def sequence(job,out):
    authorization(job)
    frames=job["frames"]
    require(isinstance(frames,list) and 2<=len(frames)<=120,"two to 120 texture frames required")
    last=-1;topology=None;items=[];atlas_shape=None
    for i,f in enumerate(frames):
        t=float(f["timeS"])
        require(math.isfinite(t) and 0<=t<=300 and t>last and f["roomSha256"]==job["roomSha256"],"strict time order and common frame required")
        last=t
        d=newdir(out/f"{i:06d}")
        source=checked(f["geometry"],f["geometrySha256"])
        shape=bounded_npz(source,{"positions":3*1024**2})["positions"].shape
        require(len(shape)==3 and shape[2]==3 and 1<=shape[0]<=1024 and 1<=shape[1]<=1024,"invalid dense UV geometry")
        require(atlas_shape is None or shape==atlas_shape,"atlas dimensions changed");atlas_shape=shape
        result=texture({**f,"authorized_recording":True,"no_identity_tracking":True},d)
        topology=glb(d/"surface.glb",source,d/"atlas.png",topology,geometry_sha256=f["geometrySha256"],atlas_sha256=result["atlasSha256"])
        require(result.get("schema")==TEXTURE_SCHEMA and "inputsSha256" in result,"replayable texture receipt required")
        write(d/"receipt.json",result)
        items.append(dict(timeS=t,geometrySha256=f["geometrySha256"],receipt=f"{i:06d}/receipt.json",receiptSchema=result["schema"],receiptSha256=sha(d/"receipt.json"),inputsSha256=result["inputsSha256"],glb=f"{i:06d}/surface.glb",glbSha256=sha(d/"surface.glb"),atlas=f"{i:06d}/atlas.png",atlasSha256=result["atlasSha256"],coveredTexels=result["coveredTexels"],multiViewTexels=result["multiViewTexels"]))
    return dict(schema="brainsnn.native-texture-sequence.v1",roomSha256=job["roomSha256"],textureReceiptSchema=TEXTURE_SCHEMA,topologySha256=topology,frames=items,qualificationPerformed=False,reviewRequired=True,limits=["Per-time observed RGB-D texture and supplied moving mesh; GLB sequence, not learned deformation, continuous interpolation or independently measured photorealistic novel-view synthesis.","Retain every per-frame v2 receipt and its referenced input files for atlas replay; exporting this sequence does not perform held-out qualification."])

if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("job",type=Path);p.add_argument("output",type=Path)
    a=p.parse_args()
    d=newdir(a.output)
    write(d/"receipt.json",sequence(read(a.job),d))
