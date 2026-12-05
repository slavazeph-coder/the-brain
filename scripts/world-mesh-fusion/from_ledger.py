"""Fuse depth inferred from the exact retained camera raster, never a resampled video.

Uses the existing pinned relative depth model. Anchor to the source-bound, scaled
reconstruction cloud, with spatially held-out projected anchors and cross-camera
support. Projection-based anchors are approximate; this is not independent metrology.
"""
from __future__ import annotations

import argparse
import hashlib
from io import BytesIO
import json
from pathlib import Path
import sys

import numpy as np
from PIL import Image

sys.path.insert(0,str(Path(__file__).resolve().parents[2]))
from robotics.world_worker import densify, mesh_views, geometry
from robotics.world_worker.mesh_appearance import photograph
from fuse_rgbd import integrate

EDGE = 160


def sha(data):
    return hashlib.sha256(data).hexdigest()


def anchors(points, frame):
    """Nearest projected reconstruction point per raster pixel."""
    pose = np.asarray(frame['worldFromCamera'],dtype=float)
    local = (points-pose[:3,3])@pose[:3,:3]
    x,y,z = local[local[:,2] > .05].T
    u,v = frame['fx']*x/z+frame['cx'],frame['fy']*y/z+frame['cy']
    w,h = frame['width'],frame['height']
    inside = (u>=-.5)&(u<w-.5)&(v>=-.5)&(v<h-.5)
    cols,rows = np.floor(u[inside]+.5).astype(int),np.floor(v[inside]+.5).astype(int)
    depth = np.full(w*h,np.inf)
    np.minimum.at(depth,rows*w+cols,z[inside])
    return depth.reshape(h,w)


def calibrate(disparity, reference):
    """Fit only training anchors; reject weak coverage and held-out mismatch."""
    disparity = np.asarray(disparity,dtype=float)
    if disparity.shape != reference.shape:
        raise ValueError('Depth predictor must return the exact requested raster dimensions.')
    valid = np.isfinite(reference)&np.isfinite(disparity)&(reference>0)
    rows,cols = np.where(valid)
    if len(rows)<60:
        return None, {'status':'insufficient-anchors','anchors':len(rows)}
    # Deterministic spatial blocks hold out entire neighbouring pixel groups.
    hold = ((rows//8)*3+cols//8)%5 == 0
    if hold.sum()<12 or (~hold).sum()<40:
        return None, {'status':'insufficient-held-out-anchors','anchors':len(rows)}
    d,z = disparity[rows,cols],reference[rows,cols]
    fit = densify.fit_inverse_depth(d[~hold],z[~hold])
    if fit is None:
        return None, {'status':'unfit-depth','anchors':len(rows)}
    slope,shift,train_error,inliers = fit
    lo,hi = np.percentile(z[~hold],[2,98])
    prediction = densify.depth_map(disparity,slope,shift,(max(.05,.5*lo),min(20.,2*hi)))
    test = prediction[rows[hold],cols[hold]]
    measured = z[hold]
    present = np.isfinite(test)
    if present.sum()<.8*len(test):
        return None, {'status':'insufficient-held-out-predictions','anchors':len(rows)}
    errors = np.abs(test[present]-measured[present])/measured[present]
    median,p90 = float(np.median(errors)),float(np.percentile(errors,90))
    stats = {'status':'aligned','anchors':len(rows),'trainingInliers':inliers,
             'trainingMedianRelativeInverseResidual':train_error,'heldOutAnchors':int(hold.sum()),
             'heldOutCompared':int(present.sum()),'heldOutMedianRelativeDepthError':median,
             'heldOutP90RelativeDepthError':p90}
    if train_error>.15 or median>.12 or p90>.30:
        stats['status'] = 'held-out-alignment-rejected'
        return None,stats
    return prediction,stats


def confirm(frame, all_frames):
    """Retain points seen consistently from a different camera centre."""
    idx,depth,k,pose = frame
    fx,fy,cx,cy = k
    rows,cols = np.where(np.isfinite(depth))
    z = depth[rows,cols]
    points = np.column_stack(((cols-cx)*z/fx,(rows-cy)*z/fy,z))@pose[:3,:3].T+pose[:3,3]
    supported, contradicted = np.zeros(len(z),bool),np.zeros(len(z),bool)
    for other_idx,target,other_k,other_pose in all_frames:
        if other_idx==idx or np.linalg.norm(other_pose[:3,3]-pose[:3,3])<.01:
            continue
        local = (points-other_pose[:3,3])@other_pose[:3,:3]
        visible = np.flatnonzero(local[:,2]>.05)
        x,y,d = local[visible].T
        ax,ay,ox,oy = other_k
        u,v = ax*x/d+ox,ay*y/d+oy
        h,w = target.shape
        inside = (u>=-.5)&(u<w-.5)&(v>=-.5)&(v<h-.5)
        ids,d = visible[inside],d[inside]
        observed = target[np.floor(v[inside]+.5).astype(int),np.floor(u[inside]+.5).astype(int)]
        tol = np.maximum(.05,.04*observed)
        known = np.isfinite(observed)
        supported[ids] |= known&(np.abs(observed-d)<=tol)
        # Nearer target may occlude this point; a farther target contradicts it.
        contradicted[ids] |= known&(d<observed-tol)
    mask = supported&~contradicted
    result = np.full(depth.shape,np.nan)
    result[rows[mask],cols[mask]] = z[mask]
    return result


def build(capture,handoff,out,predict,*,model_record,voxel=.04,max_depth=8.,surface_detail=False):
    capture,handoff,out = map(Path,(capture,handoff,out))
    if out.exists() or out.is_symlink():
        raise FileExistsError('Choose a fresh output directory.')
    source = json.loads(mesh_views._bytes(capture/'source.json',1024**2))
    _,glb = mesh_views.load_mesh(capture/'scene.glb')
    views,views_sha = mesh_views.load_views(capture/'views.json',glb['sha256'])
    handoff_bytes = mesh_views._bytes(handoff,geometry.ARENA_CLOUD_MAX_BYTES)
    if (source.get('schema')!='brainsnn.mesh-camera-bridge.v1' or
        source.get('sourceGlbSha256')!=glb['sha256'] or
        source.get('viewsSha256')!=views_sha or source.get('handoffSha256')!=sha(handoff_bytes)):
        raise ValueError('Camera bundle does not bind the exact handoff, mesh and registered raster ledger.')
    cloud = geometry.load_arena_cloud(handoff)
    if cloud['units']!='m' or cloud['sourceFrame']=='survey-scan' or sha(handoff.read_bytes())!=sha(handoff_bytes):
        raise ValueError('Expected unchanged, scaled camera reconstruction points.')
    points = np.asarray(cloud['points'],dtype=float)[:,:3]
    estimated, images, reports = [],{},[]
    for frame in views['frames']:
        image = photograph(capture/'views.json',frame)
        scaled = mesh_views.scaled_frame(frame,EDGE)
        size = (scaled['width'],scaled['height'])
        if min(size)<24:
            raise ValueError('Registered raster is too narrow.')
        # Depth is inferred on the identical image used for registration, after
        # its recorded rectification and a known pixel-centre resize.
        raster = image.resize(size,Image.Resampling.BILINEAR)
        disparity = predict(raster)
        depth,stats = calibrate(disparity,anchors(points,scaled))
        stats.update(id=frame['id'],registeredRasterSha256=frame['rgb']['sha256'])
        reports.append(stats)
        if depth is None:
            continue
        rgb = np.asarray(raster,dtype=np.uint8)
        buf = BytesIO()
        raster.save(buf,format='JPEG',quality=92,subsampling=0)
        images[frame['id']] = (buf.getvalue(),rgb)
        k = tuple(scaled[x] for x in ('fx','fy','cx','cy'))
        estimated.append((frame['id'],depth,k,np.asarray(frame['worldFromCamera'],float)))
    confirmed, rows = [],[]
    by_id = {r['id']:r for r in reports}
    for f in estimated:
        depth = confirm(f,estimated)
        n = int(np.count_nonzero(np.isfinite(depth)&(depth<=max_depth)))
        by_id[f[0]]['multiViewSupportedPixels'] = n
        if n<32:
            by_id[f[0]]['status'] = 'insufficient-multi-view-support'
            continue
        confirmed.append((f[0],depth,f[2],f[3]))
        rows.append(images[f[0]])
    if len(confirmed)<2:
        raise ValueError('Fewer than two registered rasters have held-out alignment and independent-view support.')
    fixture = {'syntheticFixture':views['syntheticFixture']} if 'syntheticFixture' in views else {}
    identity = {'registrationBasis':'exact retained camera raster SHA-256 and pose; no video PTS inferred',
                'inputViewsSha256':views_sha,'inputGlbSha256':glb['sha256'],
                'handoffSha256':sha(handoff_bytes),'ledgerSha256':source['ledgerSha256'],
                'depthModel':model_record,'registeredFrameCount':len(views['frames']),
                'alignmentReports':reports,'independentMetrology':False}
    return integrate(confirmed,rows,out,voxel,max_depth,'reconstruction-anchored-model-estimated',
                     views['poseSource'],identity,fixture,photo_views={f['id']:f for f in views['frames']},
                     photo_ledger=capture/'views.json',surface_detail=surface_detail)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    for name in ('capture','handoff','out','model'):
        p.add_argument('--'+name,type=Path,required=True)
    p.add_argument('--voxel',type=float,default=.04)
    p.add_argument('--surface-detail',action='store_true',help='Select bounded source-supported voxels and export observed points.')
    args = p.parse_args()
    try:
        session = densify.load_session(args.model)
        def predict(image):
            values = densify.predict_disparity(session,image)
            return np.asarray(Image.fromarray(values.astype('float32')).resize(image.size,Image.Resampling.BILINEAR),float)
        print(json.dumps(build(args.capture,args.handoff,args.out,predict,
                               model_record=densify.MODEL,voxel=args.voxel,surface_detail=args.surface_detail),indent=2))
    except (ValueError,OSError,RuntimeError,ImportError) as error:
        p.exit(2,str(error)+'\n')


if __name__=='__main__':
    main()
