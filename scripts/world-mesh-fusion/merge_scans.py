"""Fuse multiple independently captured, explicitly aligned RGB-D sequences.

Only supplied rigid scan-to-world transforms are accepted. Cross-scan reprojection
is an internal consistency gate, not automatic registration or metrology.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import re
import sys

import numpy as np

sys.path.insert(0,str(Path(__file__).resolve().parents[2]))
from robotics.world_worker.depth_reprojection import _read,_source_pair,_frames,_direction
from robotics.world_worker import camera_frames
from fuse_rgbd import integrate,_rgb,WORLD

SCHEMA='brainsnn.registered-multi-scan.v1'
ID=re.compile(r'[A-Za-z0-9][A-Za-z0-9_-]{0,23}')
SHA=re.compile(r'[a-f0-9]{64}')


def transform(value):
    if not isinstance(value,list) or len(value)!=4 or value[-1]!=[0,0,0,1]:
        raise ValueError('Provide a homogeneous worldFromScan matrix.')
    camera_frames._pose(value[:3])
    m=np.asarray(value,dtype=float)
    if np.max(np.abs(m[:3,3]))>10_000:
        raise ValueError('Scan origin exceeds the local metric world budget.')
    return m


def overlap(groups):
    """Use actual reprojected, z-buffered depth agreement in both directions."""
    edges=[]
    graph={key:set() for key in groups}
    for i,(name,left) in enumerate(groups.items()):
        for right_name,right in list(groups.items())[i+1:]:
            pairs=[]
            # The aggregate 32-frame limit bounds the pairwise work.
            for a in left:
                for b in right:
                    forward=_direction(a,b,.05,.03)
                    reverse=_direction(b,a,.05,.03)
                    if forward['status']=='supported' and reverse['status']=='supported':
                        pairs.append((forward,reverse))
            qualified=[(f,r) for f,r in pairs if min(f['agreementFraction'],r['agreementFraction'])>=.7]
            # Refuse an edge if most of its mutually supported pairs contradict.
            accepted=bool(qualified) and len(qualified)>=.5*len(pairs)
            if accepted:
                graph[name].add(right_name);graph[right_name].add(name)
            best=max((min(f['agreementFraction'],r['agreementFraction']) for f,r in pairs),default=None)
            edges.append({'left':name,'right':right_name,'supportedPairs':len(pairs),
                          'qualifiedPairs':len(qualified),'bestBidirectionalAgreement':best,
                          'accepted':accepted})
    seen=set()
    todo=[next(iter(graph))]
    while todo:
        key=todo.pop()
        if key not in seen:
            seen.add(key);todo.extend(graph[key]-seen)
    if len(seen)!=len(graph):
        raise ValueError('Scans lack a connected graph of mutually consistent cross-scan overlap. Review the supplied transforms or capture overlapping views.')
    return edges


def build(manifest,out,*,voxel=.04,max_depth=8.,surface_detail=False):
    manifest=Path(manifest).absolute()
    document,manifest_sha=_read(manifest,1024**2)
    if (not isinstance(document,dict) or set(document)!={'schema','coordinateFrame','units','scans'} or
        document['schema']!=SCHEMA or document['coordinateFrame']!=WORLD or document['units']!='m'):
        raise ValueError('Use a registered-multi-scan.v1 manifest in declared metre Y-up coordinates.')
    scans=document['scans']
    if not isinstance(scans,list) or not 2<=len(scans)<=8:
        raise ValueError('Choose 2–8 separately captured registered scans.')
    frames,rows,receipts=[],[],[]
    groups={}
    seen_sources=set()
    fixture_flags=[]
    basis_values=set()
    for scan in scans:
        if not isinstance(scan,dict) or set(scan)!={'id','depth','depthSha256','poses','posesSha256','worldFromScan','alignmentBasis'}:
            raise ValueError('Each scan needs exact artifacts, digests, transform and alignment basis.')
        name=scan['id']
        if not isinstance(name,str) or not ID.fullmatch(name) or name in groups:
            raise ValueError('Scan IDs must be distinct bounded ASCII slugs.')
        for key in ('depthSha256','posesSha256'):
            if not isinstance(scan[key],str) or not SHA.fullmatch(scan[key]):
                raise ValueError('Require exact SHA-256 for every scan input.')
        basis=scan['alignmentBasis']
        if not isinstance(basis,str) or not basis.strip() or len(basis)>256:
            raise ValueError('Describe the externally supplied alignment basis.')
        m=transform(scan['worldFromScan'])
        depth_path=camera_frames._path(manifest.parent,scan['depth'])
        pose_path=camera_frames._path(manifest.parent,scan['poses'])
        sequence,depth_sha=_read(depth_path,16*1024**2)
        poses,pose_sha=_read(pose_path,1024**2)
        if (depth_sha,pose_sha)!=(scan['depthSha256'],scan['posesSha256']):
            raise ValueError('A multi-scan source artifact changed.')
        source=_source_pair(sequence,poses,depth_sha)
        if source['sha256'] in seen_sources:
            raise ValueError('Each scan must retain a distinct original capture identity.')
        seen_sources.add(source['sha256'])
        if poses.get('worldFrame')!=WORLD:
            raise ValueError('Each scan must declare its local Y-up world frame.')
        scale=sequence['scale']['basis']
        if sequence['schema']=='brainsnn.depth-sequence.v1' and scale!='model-estimated':
            raise ValueError('Model depth must retain its model-estimated scale basis.')
        basis_values.add(scale)
        fixture=sequence.get('syntheticFixture',False)
        if type(fixture) is not bool:
            raise ValueError('syntheticFixture must be a boolean.')
        fixture_flags.append(fixture)
        validated=_frames(sequence,poses)
        if len(frames)+len(validated)>32:
            raise ValueError('Combined registered scan budget is 32 frames.')
        group=[]
        for record,(idx,z,k,pose) in zip(sequence['frames'],validated,strict=True):
            # Limit cross-scan matching to the same depths admitted to TSDF.
            z=np.where(np.isfinite(z)&(z<=max_depth),z,np.nan)
            f=(f'{name}-{idx}',z,k,m@pose)
            group.append(f);frames.append(f);rows.append(_rgb(record,z.shape))
        groups[name]=group
        receipts.append({'id':name,'sourceSha256':source['sha256'],'depthArtifactSha256':depth_sha,
                         'posesArtifactSha256':pose_sha,'worldFromScan':m.tolist(),'alignmentBasis':basis,
                         'scaleBasis':scale,'frames':len(group),'poseSource':poses['poseSource']})
    if len(set(fixture_flags))!=1:
        raise ValueError('Do not combine authored fixtures with real-source scans.')
    edges=overlap(groups)
    identity={'multiScanManifestSha256':manifest_sha,'scans':receipts,'overlapChecks':edges,
              'registrationBasis':'operator-supplied rigid transforms with cross-scan depth consistency',
              'automaticRegistrationExecuted':False,'independentMetrology':False}
    scale_basis=next(iter(basis_values)) if len(basis_values)==1 else 'mixed-sensor-and-model-estimated'
    return integrate(frames,rows,Path(out),voxel,max_depth,scale_basis,'externally aligned scan poses',identity,
                     {'syntheticFixture':fixture_flags[0]},surface_detail=surface_detail)


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--manifest',type=Path,required=True)
    p.add_argument('--out',type=Path,required=True)
    p.add_argument('--voxel',type=float,default=.04)
    p.add_argument('--max-depth',type=float,default=8.)
    p.add_argument('--surface-detail',action='store_true',help='Use sampling-aware TSDF resolution and export observed points.')
    args=p.parse_args()
    try:
        print(json.dumps(build(args.manifest,args.out,voxel=args.voxel,max_depth=args.max_depth,surface_detail=args.surface_detail),indent=2))
    except (ValueError,OSError,RuntimeError,ImportError) as error:
        p.exit(2,str(error)+'\n')


if __name__=='__main__':
    main()
