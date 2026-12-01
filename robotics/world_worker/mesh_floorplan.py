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


def render(triangles, *, edge=768, cut_y=None):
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
    tested=0
    for tri in t:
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
    return Image.fromarray(rgba),report


def export(mesh,out,*,edge=768,cut_y=None):
    out=Path(out).absolute()
    if out.exists() or out.is_symlink():
        raise FileExistsError('Choose a fresh orthographic output directory.')
    triangles,source=load_mesh(mesh)
    image,report=render(triangles,edge=edge,cut_y=cut_y)
    report['sourceGlb']=source
    png=io.BytesIO()
    image.save(png,format='PNG')
    raw=png.getvalue()
    report['image']={'name':'floorplan-preview.png','bytes':len(raw),
                     'sha256':hashlib.sha256(raw).hexdigest()}
    out.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out.parent) as temporary:
        stage=Path(temporary)/'bundle'
        stage.mkdir()
        (stage/'floorplan-preview.png').write_bytes(raw)
        (stage/'floorplan-preview.json').write_text(json.dumps(report,indent=2,allow_nan=False)+'\n')
        _publish_directory(stage,out)
    return report


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--mesh',type=Path,required=True)
    p.add_argument('--out',type=Path,required=True)
    p.add_argument('--edge',type=int,default=768)
    p.add_argument('--cut-y',type=float)
    args=p.parse_args()
    try:
        print(json.dumps(export(args.mesh,args.out,edge=args.edge,cut_y=args.cut_y),indent=2))
    except (ValueError,OSError,RuntimeError) as error:
        p.exit(2,str(error)+'\n')


if __name__=='__main__':
    main()
