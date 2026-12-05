"""Opt-in tenant-scoped hosted visual mesh adapter (no public processing default)."""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import shutil
import sys
import tempfile
import zipfile

if __package__ in (None,''):
    sys.path.insert(0,str(Path(__file__).resolve().parents[2]))

from robotics.world_worker import mesh_pipeline, mesh_views

ENGINE = 'registered-visual-mesh'


def inputs(request):
    items = request.get('inputs',[])
    source = request.get('source',{})
    if request.get('schema')!='brainsnn.adapter.v1' or len(items)!=1 or items[0].get('kind')!='cloud':
        raise ValueError('Send one measured camera cloud.')
    if source.get('missing') or source.get('engine') not in ('colmap-sparse','colmap-dense-cpu','mapanything-apache','lingbot-map-stream'):
        raise ValueError('Bind the original completed camera reconstruction job on this worker.')
    handoff = Path(items[0]['path'])
    job = Path(source['path'])
    out = Path(request['output_dir'])
    if not all(p.is_absolute() for p in (handoff,job,out)) or handoff.is_symlink() or job.is_symlink() or out.is_symlink():
        raise ValueError('Expected regular worker-owned absolute paths.')
    if not handoff.is_file() or not (job/'output/camera-frames.json').is_file():
        raise ValueError('The retained camera ledger or cloud has expired.')
    if not out.is_dir() or any(out.iterdir()):
        raise ValueError('Expected an empty, fresh worker output directory.')
    return job,handoff,out


def run(request,*,blender,depth_model=None):
    job,handoff,out = inputs(request)
    with tempfile.TemporaryDirectory(dir=out.parent,prefix='visual-mesh-') as temp:
        bundle = Path(temp)/'bundle'
        # Bounded defaults suitable for a private operator. Original source pixels
        # are never enlarged. More expensive 4K bakes remain available locally.
        manifest = mesh_pipeline.build(bundle,job=job,handoff=handoff,count=16,image_edge=2048,
                                      texture_edge=1024,sensor_edge=128,formats=('obj',),
                                      blender=blender,depth_model=depth_model,floorplan=True,
                                      surface_detail=depth_model is not None)
        mesh = bundle/'appearance/textured.glb'
        source_sha = manifest['visualGlbSha256']
        if mesh_pipeline.digest(mesh)!=source_sha:
            raise ValueError('Visual mesh changed before publication.')
        sensors = bundle/'mesh-sensors.json'
        if json.loads(sensors.read_bytes())['source']['sha256']!=source_sha:
            raise ValueError('Synthetic sensor file does not match the visual mesh.')
        copies = {'textured.glb':mesh,'mesh-sensors.json':sensors,
                  'appearance.json':bundle/'appearance/appearance.json',
                  'mesh-camera-views.json':bundle/'appearance/mesh-camera-views.json',
                  'mesh-quality.json':bundle/'quality.json',
                  'floorplan-preview.json':bundle/'floorplan/floorplan-preview.json',
                  'floorplan-preview.png':bundle/'floorplan/floorplan-preview.png'}
        if depth_model is not None:
            directory = bundle/'registered-depth-fusion'
            points = directory/'observed-points.ply'
            if (manifest.get('observedPointCloud') != 'registered-depth-fusion/observed-points.ply'
                    or directory.is_symlink() or points.is_symlink() or not points.is_file()):
                raise ValueError('Expected the registered depth point cloud.')
            detail = json.loads(copies['mesh-quality.json'].read_bytes())['surfaceDetail']['pointCloud']
            views = json.loads((directory/'camera-views.json').read_bytes())['frames']
            original = json.loads((job/'output/camera-frames.json').read_bytes())['frames']
            frame_ids = [view['id'] for view in views]
            if (detail.get('file') != points.name or detail.get('sha256') != mesh_pipeline.digest(points)
                    or detail.get('bytes') != points.stat().st_size or detail.get('coordinateFrame') != 'right-handed-y-up'
                    or detail.get('units') != 'm' or detail.get('depthBasis') != 'model-estimated'
                    or detail.get('scaleBasis') != 'reconstruction-anchored-model-estimated'
                    or type(detail.get('points')) is not int or not 1 <= detail['points'] <= 100_000
                    or detail.get('sourceFrameIds') != frame_ids or len(set(frame_ids)) != len(frame_ids)
                    or len(frame_ids) < 2 or not set(frame_ids) <= {frame['frame_id'] for frame in original}):
                raise ValueError('Observed point cloud differs from its source frames or fusion receipt.')
            copies[points.name] = points
        plan = json.loads(copies['floorplan-preview.json'].read_bytes())
        if (plan['sourceGlb']['sha256'] != source_sha or
            plan['image']['sha256'] != mesh_pipeline.digest(copies['floorplan-preview.png'])):
            raise ValueError('Floorplan preview identity differs from the visual GLB.')
        if 'orthophoto' in plan:
            image=bundle/'floorplan/orthophoto-preview.png'
            if mesh_pipeline.digest(image)!=plan['orthophoto']['sha256'] or image.stat().st_size!=plan['orthophoto']['bytes']:
                raise ValueError('Texture projection differs from its receipt.')
            copies['orthophoto-preview.png']=image
        for name,path in copies.items():
            shutil.copyfile(path,out/name)
        portable = bundle/'portable'
        with zipfile.ZipFile(out/'textured-obj.zip','w',compression=zipfile.ZIP_DEFLATED,compresslevel=3) as archive:
            for path in sorted(portable.iterdir()):
                if not path.is_file() or path.is_symlink():
                    raise ValueError('Unexpected portable asset.')
                archive.write(path,path.name)
        receipt = {'schema':'brainsnn.hosted-visual-mesh.v1','sourceJob':request['source']['job'],
                   'visualGlbSha256':source_sha,'depthInferenceExecuted':depth_model is not None,
                   'visualOnly':True,'metricVerified':False,'collisionValidated':False,
                   'artifacts':[{'name':p.name,'sha256':mesh_pipeline.digest(p),'bytes':p.stat().st_size}
                                for p in sorted(out.iterdir())]}
        (out/'visual-mesh.json').write_text(json.dumps(receipt,indent=2,allow_nan=False)+'\n')
        entries = [{'name':'textured.glb','kind':'visual','representation':'triangle-mesh',
                    'coordinate_frame':'right-handed-y-up','units':'m'},
                   *({'name':name,'kind':'evidence'} for name in copies if name not in ('textured.glb','observed-points.ply')),
                   {'name':'textured-obj.zip','kind':'visual-export'},
                   {'name':'visual-mesh.json','kind':'evidence'}]
        if 'observed-points.ply' in copies:
            entries.append({'name':'observed-points.ply','kind':'visual','representation':'point-cloud',
                            'coordinate_frame':'right-handed-y-up','units':'m','point_count':detail['points']})
        (out/'manifest.json').write_text(json.dumps({'artifacts':entries},allow_nan=False))
    return receipt


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--input-manifest',type=Path,required=True)
    p.add_argument('--blender',required=True)
    p.add_argument('--depth-model',type=Path)
    args=p.parse_args()
    request=json.loads(mesh_views._bytes(args.input_manifest,65536))
    print(json.dumps(run(request,blender=args.blender,depth_model=args.depth_model),indent=2))


if __name__=='__main__':
    main()
