"""One local operator command for an evidence-bound visual reconstruction bundle.

Accept either a completed native camera job plus its cloud handoff, or a registered
depth sequence plus the exact pose sidecar. No missing poses or scale are inferred.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
from pathlib import Path
import subprocess
import sys
import tempfile

from . import mesh_appearance, mesh_interchange, mesh_floorplan
from robotics.scene_compiler.nav2_export import _publish_directory

ROOT = Path(__file__).resolve().parents[2]


def run_script(relative,*args,timeout=1800):
    subprocess.run([sys.executable,str(ROOT/relative),*map(str,args)],check=True,timeout=timeout)


def digest(path):
    value = hashlib.sha256()
    with path.open('rb') as handle:
        for block in iter(lambda:handle.read(1024**2),b''):
            value.update(block)
    return value.hexdigest()


def quality_report(appearance,target):
    if type(target) not in (int,float) or not math.isfinite(target) or not 0 < target <= 1:
        raise ValueError('Coverage target must be in (0,1].')
    coverage = appearance['surfaceAreaCoverage']
    if not math.isfinite(coverage) or not 0 <= coverage <= 1+1e-9:
        raise ValueError('Invalid measured visual-mesh coverage.')
    coverage = min(1.,coverage)
    return {'schema':'brainsnn.visual-quality.v1','targetAreaFraction':target,
            'measuredMeshAreaFraction':coverage,
            'status':'target-met' if coverage >= target else 'review-and-rescan',
            'candidateAreaFraction':appearance.get('candidateAreaCoverage'),
            'recoveredTriangles':appearance.get('recoveredTriangles',0),
            'untexturedRegions':appearance.get('untexturedRegions',[]),
            'metricAccuracyVerified':False,'physicalRobotValidated':False,
            'roomCompletenessVerified':False,
            'interpretation':'Texture coverage is a fraction of the reconstructed mesh, not of the real room.'}


def build(out, *, job=None, handoff=None, depth=None, poses=None,
          count=32, image_edge=4096, texture_edge=2048, sensor_edge=160,
          voxel=.04, formats=('obj',), coverage_target=.8, blender='blender', depth_model=None, floorplan=False, cut_y=None, multi_scan=None, meshopt=False, surface_detail=False, room_surfaces=False):
    native = job is not None and handoff is not None and depth is None and poses is None and multi_scan is None
    registered = depth is not None and poses is not None and job is None and handoff is None and multi_scan is None
    combined = multi_scan is not None and all(x is None for x in (job,handoff,depth,poses))
    if room_surfaces and (not native or depth_model is not None):
        raise ValueError('--room-surfaces requires the native component mesh without depth fusion.')
    if depth_model is not None and not native:
        raise ValueError('--depth-model is only for native camera-job inputs.')
    if native and surface_detail and depth_model is None:
        raise ValueError('--surface-detail on a retained phone job requires --depth-model for registered depths.')
    if not (native or registered or combined):
        raise ValueError('Supply either --job and --handoff, --depth and --poses, or --multi-scan.')
    if not 0 < coverage_target <= 1 or not math.isfinite(coverage_target):
        raise ValueError('Coverage target must be in (0,1].')
    out = Path(out).absolute()
    if out.exists() or out.is_symlink():
        raise FileExistsError('Choose a fresh output directory.')
    out.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out.parent) as temp:
        stage = Path(temp)/'bundle'
        stage.mkdir()
        capture = stage/'capture'
        detail_args = ['--surface-detail'] if surface_detail else []
        if native:
            run_script('scripts/world-mesh-cameras/from_ledger.py','--job',job,'--handoff',handoff,
                       '--out',capture,'--count',count,'--edge',image_edge,'--blender',blender,
                       *(['--room-surfaces'] if room_surfaces else []))
            mesh,views = capture/'scene.glb',capture/'views.json'
            if depth_model is not None:
                fused = stage/'registered-depth-fusion'
                run_script('scripts/world-mesh-fusion/from_ledger.py','--capture',capture,'--handoff',handoff,
                           '--model',depth_model,'--out',fused,'--voxel',voxel,*detail_args)
                mesh,views = fused/'fused.glb',fused/'camera-views.json'
        elif combined:
            run_script('scripts/world-mesh-fusion/merge_scans.py','--manifest',multi_scan,'--out',capture,'--voxel',voxel,*detail_args)
            mesh,views = capture/'fused.glb',capture/'camera-views.json'
        else:
            run_script('scripts/world-mesh-fusion/fuse_rgbd.py','--depth',depth,'--poses',poses,
                       '--out',capture,'--voxel',voxel,*detail_args)
            mesh,views = capture/'fused.glb',capture/'camera-views.json'
        appearance = stage/'appearance'
        receipt = mesh_appearance.write_bundle(mesh,views,appearance,texture_edge)
        textured = appearance/'textured.glb'
        cameras = appearance/'mesh-camera-views.json'
        if digest(textured) != receipt['texturedGlbSha256']:
            raise ValueError('Baked visual GLB changed.')
        sensors = stage/'mesh-sensors.json'
        run_script('scripts/world-mesh-sensors/render.py','--mesh',textured,'--cameras',cameras,
                   '--out',sensors,'--edge',sensor_edge,'--max-views',16)
        sensor_record = json.loads(sensors.read_bytes())
        if sensor_record['source']['sha256'] != receipt['texturedGlbSha256']:
            raise ValueError('Sensor views do not bind the visual GLB.')
        if meshopt:
            subprocess.run(['node',str(ROOT/'brainsnn-r3f-app/scripts/compress-registered-glb.mjs'),
                            '--mesh',str(textured),'--out',str(stage/'delivery')],check=True,timeout=600)
            delivery=json.loads((stage/'delivery/meshopt-delivery.json').read_text())
            if delivery['sourceGlbSha256']!=receipt['texturedGlbSha256']:
                raise ValueError('Compressed delivery receipt does not bind the canonical mesh.')
            if delivery['status']=='compressed' and digest(stage/'delivery/textured-meshopt.glb')!=delivery['deliveryGlbSha256']:
                raise ValueError('Compressed delivery bytes differ from their receipt.')
        if floorplan:
            plan = mesh_floorplan.export(textured,stage/'floorplan',edge=512,cut_y=cut_y)
            if plan['sourceGlb']['sha256'] != receipt['texturedGlbSha256']:
                raise ValueError('Orthographic preview does not bind the visual GLB.')
        if formats:
            portable = mesh_interchange.convert(textured,stage/'portable',formats,blender)
            if portable['sourceGlbSha256'] != receipt['texturedGlbSha256']:
                raise ValueError('Portable formats do not bind the visual GLB.')
        quality = quality_report(receipt,coverage_target)
        if native:
            capture_receipt = json.loads((capture/'source.json').read_text())
            quality['registeredCameraFrames'] = capture_receipt['availableFrames']
            quality['selectedCameraFrames'] = capture_receipt['selectedFrames']
            if depth_model is not None:
                depth_receipt = json.loads((stage/'registered-depth-fusion/fusion.json').read_text())
                quality['depthAlignedFrames'] = depth_receipt['sampledFrames']
                quality['depthRegistrationBasis'] = depth_receipt['registrationBasis']
        else:
            capture_receipt = json.loads((capture/'fusion.json').read_text())
            quality['registeredCameraFrames'] = capture_receipt['sampledFrames']
            if combined:
                quality['registeredScans']=len(capture_receipt['scans'])
                quality['multiScanOverlapChecks']=capture_receipt['overlapChecks']
        if surface_detail:
            fusion = depth_receipt if native else capture_receipt
            quality['surfaceDetail'] = fusion['surfaceDetail']
            cloud = mesh.parent/'observed-points.ply'
            point_record = quality['surfaceDetail']['pointCloud']
            if (point_record.get('file') != cloud.name or cloud.stat().st_size != point_record['bytes']
                    or digest(cloud) != point_record['sha256']):
                raise ValueError('Observed point cloud differs from the fusion receipt.')
        (stage/'quality.json').write_text(json.dumps(quality,indent=2,allow_nan=False)+'\n')
        artifacts = []
        for path in sorted(stage.rglob('*')):
            if path.is_symlink():
                raise ValueError('Bundle contains a symbolic link.')
            if path.is_file():
                artifacts.append({'path':path.relative_to(stage).as_posix(),'bytes':path.stat().st_size,
                                  'sha256':digest(path)})
        manifest = {'schema':'brainsnn.visual-capture-bundle.v1',
                    'inputKind':'native-camera-job' if native else 'registered-multi-scan' if combined else 'registered-depth',
                    'visualGlb':'appearance/textured.glb','visualGlbSha256':receipt['texturedGlbSha256'],
                    'sensorViews':'mesh-sensors.json','quality':'quality.json',
                    'floorplanPreview':'floorplan/floorplan-preview.json' if floorplan else None,
                    'meshoptDelivery':'delivery/meshopt-delivery.json' if meshopt else None,
                    'portableManifest':'portable/manifest.json' if formats else None,
                    'visualOnly':True,'metricVerified':False,'collisionValidated':False,'artifacts':artifacts}
        if 'ownersSha256' in receipt:
            if digest(appearance/'owners.json') != receipt['ownersSha256']:
                raise ValueError('Triangle ownership changed during export.')
            manifest.update(owners='appearance/owners.json', ownersSha256=receipt['ownersSha256'])
        if native and capture_receipt.get('roomInput', {}).get('written'):
            room_sha = capture_receipt['roomInput']['sha256']
            if digest(capture/'room-input.json') != room_sha:
                raise ValueError('Design room input changed during export.')
            manifest.update(roomInput='capture/room-input.json', roomInputSha256=room_sha)
        if surface_detail:
            manifest['observedPointCloud'] = cloud.relative_to(stage).as_posix()
        (stage/'manifest.json').write_text(json.dumps(manifest,indent=2,allow_nan=False)+'\n')
        _publish_directory(stage,out)
    return manifest


def main():
    p = argparse.ArgumentParser(description=__doc__)
    for key in ('job','handoff','depth','poses'):
        p.add_argument('--'+key,type=Path)
    p.add_argument('--out',type=Path,required=True)
    p.add_argument('--count',type=int,default=32)
    p.add_argument('--image-edge',type=int,default=4096)
    p.add_argument('--texture-edge',type=int,default=2048)
    p.add_argument('--sensor-edge',type=int,default=160)
    p.add_argument('--multi-scan',type=Path,help='Externally aligned registered multi-scan manifest.')
    p.add_argument('--meshopt',action='store_true',help='Optional lossless delivery derivative; requires web app npm dependencies.')
    p.add_argument('--surface-detail',action='store_true',help='Refine TSDF resolution within measured sampling and resource bounds; include a source-indexed visual point cloud.')
    p.add_argument('--voxel',type=float,default=.04)
    p.add_argument('--room-surfaces',action='store_true',help='Project onto native components without display markers.')
    p.add_argument('--floorplan',action='store_true',help='Export a geometric top-down preview with pixel-to-world mapping.')
    p.add_argument('--cut-y',type=float,help='Optional explicit mesh-frame Y cut height for the preview.')
    p.add_argument('--depth-model',type=Path,help='Pinned Depth Anything V2 Small ONNX; infer from exact registered photos.')
    p.add_argument('--formats',nargs='*',choices=mesh_interchange.FORMATS,default=['obj'])
    p.add_argument('--coverage-target',type=float,default=.8)
    p.add_argument('--blender',default='blender')
    p.add_argument('--strict-coverage',action='store_true',
                   help='Publish review evidence, then exit 3 if the visual coverage target is missed.')
    args = p.parse_args()
    strict = args.strict_coverage
    options = vars(args).copy()
    options.pop('strict_coverage')
    try:
        manifest = build(**options)
        print(json.dumps(manifest,indent=2))
    except (ValueError,OSError,RuntimeError,subprocess.SubprocessError) as error:
        p.exit(2,str(error)+'\n')
    if strict and json.loads((args.out/'quality.json').read_text())['status'] != 'target-met':
        p.exit(3,'Published review evidence; coverage target not met.\n')


if __name__ == '__main__':
    main()
