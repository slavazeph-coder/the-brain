"""Coordinate-bound orthographic preview of a registered visual triangle mesh.

This is a geometric surface rendering, not a surveyed floor plan, occupancy map
or a proof of navigability. Unknown pixels are transparent.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import math
from pathlib import Path
import tempfile

import numpy as np
from PIL import Image

from .mesh_views import load_mesh
from robotics.scene_compiler.nav2_export import _publish_directory

MAX_EDGE=1024
MAX_PIXEL_TESTS=40_000_000


def _render(triangles, *, edge=768, cut_y=None, layers=None):
    if type(edge) is not int or not 32<=edge<=MAX_EDGE:
        raise ValueError('Choose an integer map edge from 32 to 1024 pixels.')
    if cut_y is not None and (type(cut_y) not in (int,float) or not math.isfinite(cut_y)):
        raise ValueError('Cut height must be a finite Y coordinate in the mesh frame.')
    t=np.asarray(triangles,dtype=float)
    if t.ndim!=3 or t.shape[1:]!=(3,3) or not 1<=len(t)<=200_000 or not np.isfinite(t).all():
        raise ValueError('Expected a bounded finite triangle mesh.')
    lo=t.reshape(-1,3).min(axis=0); hi=t.reshape(-1,3).max(axis=0)
    span=hi-lo
    if not 1e-4<=max(span[0],span[2])<=10_000:
        raise ValueError('Mesh has no usable horizontal extent or exceeds the visual map budget.')
    # Equal metres per pixel in X and Z. Pixel (0,0) means its centre.
    step=float(max(span[0],span[2])/(edge-2))
    w=min(edge,max(3,math.ceil(span[0]/step-1e-9)+2))
    h=min(edge,max(3,math.ceil(span[2]/step-1e-9)+2))
    x0,z0=float(lo[0]-step/2),float(lo[2]-step/2)
    heights=np.full((h,w),-np.inf,dtype=float)
    face_ids=np.full((h,w),-1,dtype=np.int32) if layers is not None else None
    bary=np.zeros((h,w,2),dtype=np.float64) if layers is not None else None
    tested=0
    for index,tri in enumerate(t):
        x=(tri[:,0]-x0)/step; z=(tri[:,2]-z0)/step
        den=(z[1]-z[2])*(x[0]-x[2])+(x[2]-x[1])*(z[0]-z[2])
        # Vertical faces have no horizontal projected area. Never thicken them
        # into unsupported floor pixels; use the separate navigation exporter.
        if abs(den)<1e-12:
            continue
        left=max(0,math.ceil(x.min()-1e-8));right=min(w-1,math.floor(x.max()+1e-8))
        top=max(0,math.ceil(z.min()-1e-8));bottom=min(h-1,math.floor(z.max()+1e-8))
        if left>right or top>bottom:
            continue
        tested+=(right-left+1)*(bottom-top+1)
        if tested>MAX_PIXEL_TESTS:
            raise ValueError('Orthographic work budget exceeded; choose a smaller map edge.')
        yy,xx=np.ogrid[top:bottom+1,left:right+1]
        a=((z[1]-z[2])*(xx-x[2])+(x[2]-x[1])*(yy-z[2]))/den
        b=((z[2]-z[0])*(xx-x[2])+(x[0]-x[2])*(yy-z[2]))/den
        c=1-a-b
        inside=(a>=-1e-9)&(b>=-1e-9)&(c>=-1e-9)
        y=a*tri[0,1]+b*tri[1,1]+c*tri[2,1]
        if cut_y is not None:
            inside &= y<=cut_y+1e-9
        region=heights[top:bottom+1,left:right+1]
        if face_ids is not None:
            nearer=inside&(y>region)
            face_ids[top:bottom+1,left:right+1][nearer]=index
            weights=bary[top:bottom+1,left:right+1]
            weights[nearer]=np.stack((a[nearer],b[nearer]),axis=-1)
        np.maximum(region,np.where(inside,y,-np.inf),out=region)
    hit=np.isfinite(heights)
    rgba=np.zeros((h,w,4),dtype=np.uint8)
    if hit.any():
        # Height shading is explicitly geometric, not photographic.
        values=heights[hit]
        low,high=float(values.min()),float(values.max())
        n=(values-low)/max(high-low,1e-9)
        rgba[hit]=np.column_stack((70+np.rint(100*n),105+np.rint(115*n),
                                   135+np.rint(100*n),np.full(len(n),255))).astype(np.uint8)
    else:
        low=high=None
    report={'schema':'brainsnn.mesh-orthographic.v1','width':w,'height':h,
            'coordinateFrame':'right-handed-y-up','horizontalAxes':['x','z'],
            'pixelConvention':'integer pixel centres; columns +X, rows +Z; no north alignment implied',
            'pixelToWorldXZ':[[step,0,x0],[0,step,z0],[0,0,1]],
            'worldXZToPixel':[[1/step,0,-x0/step],[0,1/step,-z0/step],[0,0,1]],
            'metresPerPixelAsDeclared':step,'cutY':cut_y,
            'surfaceHeightRangeM':[low,high],
            'supportedPixels':int(hit.sum()),'unknownPixels':int(hit.size-hit.sum()),
            'unknownEncoding':'alpha=0','visualOnly':True,'photoTextured':False,
            'metricVerified':False,'collisionValidated':False,
            'roomCompletenessVerified':False,
            'interpretation':'Highest triangle surface at each pixel, optionally below explicit cutY. Roofs or ceilings may obscure interior. Unknown is not free space.'}
    photo=None
    if layers is not None:
        photo,stats=project_textures(face_ids,bary,layers)
        report['textureProjection']=stats
    return Image.fromarray(rgba),report,photo


def render(triangles, *, edge=768, cut_y=None):
    image,report,_=_render(triangles,edge=edge,cut_y=cut_y)
    return image,report


def texture_layers(mesh, expected, source):
    """Decode only embedded opaque base-color textures from the exact GLB."""
    import trimesh
    from .mesh_interchange import glb_document,canonical
    from .mesh_views import _bytes
    raw=_bytes(Path(mesh),50*1024**2)
    if hashlib.sha256(raw).hexdigest()!=source['sha256']:
        raise ValueError('Mesh changed during orthographic texture projection.')
    doc=glb_document(raw)
    if not doc.get('textures'):
        return None
    scene=trimesh.load_scene(io.BytesIO(raw),file_type='glb',process=False)
    parts=list(scene.dump())
    triangles=np.concatenate([p.triangles for p in parts])
    if triangles.shape!=expected.shape or not np.allclose(canonical(triangles),canonical(expected),rtol=1e-6,atol=1e-6):
        raise ValueError('Texture mesh does not match independently decoded geometry.')
    coords,owners,images=[],[],[]
    total=0
    for part in parts:
        mat=getattr(part.visual,'material',None)
        image=getattr(mat,'baseColorTexture',None)
        if image is None:
            image=getattr(mat,'image',None)
        if image is None:
            coords.append(np.zeros((len(part.faces),3,2),dtype=float))
            owners.append(np.full(len(part.faces),-1,dtype=np.int32))
            continue
        total+=image.width*image.height
        if image.width*image.height>24_000_000 or total>64_000_000:
            raise ValueError('Orthographic texture projection exceeds its decoded pixel budget; use geometry-only.')
        uv=np.asarray(getattr(part.visual,'uv',None),dtype=float)
        if uv.shape!=(len(part.vertices),2) or not np.isfinite(uv).all():
            raise ValueError('Textured primitives require finite matching UV coordinates.')
        if np.any(uv < -1e-6) or np.any(uv > 1+1e-6):
            raise ValueError('Orthographic preview requires bounded non-repeating UVs.')
        # BrainSNN's own bake uses opaque photo textures. Do not infer visibility
        # through partially transparent or blended materials.
        if getattr(mat,'alphaMode',None) not in (None,'OPAQUE'):
            raise ValueError('Transparent or blended source material is unsupported.')
        if 'A' in image.getbands() and image.getchannel('A').getextrema()!=(255,255):
            raise ValueError('Transparent source textures are unsupported.')
        factor=getattr(mat,'baseColorFactor',None)
        if factor is not None:
            values=np.asarray(factor,dtype=float)
            # Only the unmodified photo colours are supported by this derivative.
            if not (np.allclose(values,1) or np.allclose(values,255)):
                raise ValueError('Tinted photo materials require geometry-only preview.')
        index=len(images)
        images.append(image)
        coords.append(np.clip(uv[part.faces],0,1))
        owners.append(np.full(len(part.faces),index,dtype=np.int32))
    return triangles,(np.concatenate(coords),np.concatenate(owners),images)


def project_textures(face_ids,bary,layers):
    uv,owners,images=layers
    rgba=np.zeros((*face_ids.shape,4),dtype=np.uint8)
    visible=face_ids>=0
    rgba[visible]=[100,100,100,255]
    indices=np.full(face_ids.shape,-1,dtype=np.int32)
    indices[visible]=owners[face_ids[visible]]
    for material,image in enumerate(images):
        pixels=indices==material
        if not pixels.any():
            continue
        weights=bary[pixels]
        face=uv[face_ids[pixels]]
        uvs=face[:,0]*weights[:,0:1]+face[:,1]*weights[:,1:2]+face[:,2]*(1-weights.sum(axis=1,keepdims=True))
        # Trimesh UV is bottom-left origin; PIL rows increase down.
        x=np.clip(np.floor(uvs[:,0]*image.width).astype(int),0,image.width-1)
        y=np.clip(np.floor((1-uvs[:,1])*image.height).astype(int),0,image.height-1)
        rgba[pixels,:3]=np.asarray(image.convert('RGB'))[y,x]
    textured=int(np.count_nonzero(indices>=0))
    return Image.fromarray(rgba),{'projectedTexturePixels':textured,
            'neutralSurfacePixels':int(visible.sum())-textured,
            'independentPhotographicCoverageVerified':False,
            'interpretation':'Samples the baked GLB material. Neutral or unsupported texels already present in the bake remain in the image; textured material is not proof of observed photo coverage.'}


def export(mesh,out,*,edge=768,cut_y=None,geometry_only=False):
    out=Path(out).absolute()
    if out.exists() or out.is_symlink():
        raise FileExistsError('Choose a fresh orthographic output directory.')
    triangles,source=load_mesh(mesh)
    layers=None
    if not geometry_only:
        textured=texture_layers(mesh,triangles,source)
        if textured is not None:
            triangles,layers=textured
    image,report,photo=_render(triangles,edge=edge,cut_y=cut_y,layers=layers)
    report['sourceGlb']=source
    png=io.BytesIO()
    image.save(png,format='PNG')
    raw=png.getvalue()
    report['image']={'name':'floorplan-preview.png','bytes':len(raw),
                     'sha256':hashlib.sha256(raw).hexdigest()}
    photo_raw=None
    if photo is not None:
        buf=io.BytesIO();photo.save(buf,format='PNG');photo_raw=buf.getvalue()
        report['orthophoto']={'name':'orthophoto-preview.png','bytes':len(photo_raw),
                             'sha256':hashlib.sha256(photo_raw).hexdigest(),
                             'basis':'mesh-texture-projection','metricVerified':False}
    out.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out.parent) as temporary:
        stage=Path(temporary)/'bundle'
        stage.mkdir()
        (stage/'floorplan-preview.png').write_bytes(raw)
        if photo_raw is not None:
            (stage/'orthophoto-preview.png').write_bytes(photo_raw)
        (stage/'floorplan-preview.json').write_text(json.dumps(report,indent=2,allow_nan=False)+'\n')
        _publish_directory(stage,out)
    return report


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--mesh',type=Path,required=True)
    p.add_argument('--out',type=Path,required=True)
    p.add_argument('--edge',type=int,default=768)
    p.add_argument('--cut-y',type=float)
    p.add_argument('--geometry-only',action='store_true')
    args=p.parse_args()
    try:
        print(json.dumps(export(args.mesh,args.out,edge=args.edge,cut_y=args.cut_y,geometry_only=args.geometry_only),indent=2))
    except (ValueError,OSError,RuntimeError) as error:
        p.exit(2,str(error)+'\n')


if __name__=='__main__':
    main()
