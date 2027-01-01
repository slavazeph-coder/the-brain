"""Build a one-anchor calibrated IFC/USD and Nav2 bundle from a camera comparison arm."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import subprocess
import tempfile

from robotics.scene_compiler import nav2_export
from . import bim_review, comparison_measurements, reconstruction_comparison as rc, scene_usd
from .measurement_check import points_sha256

PLY_FILES = {'colmap': 'points.ply', 'vggt': 'vggt-depth-preview.ply', 'vggt-ba': 'vggt-ba-sparse-preview.ply',
             'slamer-v2': 'points.ply'}


def point_cloud_descriptor(engine, detail, *, prefer_sparse=False):
    """Select the supported geometry recorded by this arm at inference time."""
    name = PLY_FILES[engine]
    if engine in ('colmap', 'slamer-v2'):
        outputs = [detail.get('preview', {})]
        if engine == 'slamer-v2' and not prefer_sparse and detail['dense']['status'] == 'available':
            name, outputs = 'dense.ply', [detail['dense'].get('cloud', {})]
    else:
        outputs = detail.get('artifacts', [])
    matches = [a for a in outputs if a.get('name') == name and a.get('coordinate_frame') == 'colmap'
               and a.get('units') == 'arbitrary']
    if len(matches) != 1:
        raise ValueError('Missing camera point cloud descriptor.')
    return matches[0]


def calibrated_cloud(case, run, engine, *, prefer_sparse=False):
    """Bind a native PLY to the exact capture, cameras and worksheet before using its calibration span."""
    receipt = rc.validate_capture(case)
    record = rc.read_json(run / 'run.json')
    if (record.get('schema') != rc.RUN_SCHEMA or record.get('captureSha256') != receipt['captureSha256']
            or record.get('annotationsPredeclared') is not True):
        raise ValueError('Use a completed camera comparison with a worksheet frozen before inference.')
    marks = rc.read_json(run / 'annotations.json')
    if hashlib.sha256(rc.canonical(marks)).hexdigest() != record.get('annotationSha256'):
        raise ValueError('Frozen annotations have changed.')
    arms = [r for r in record['runs'] if r['engine'] == engine]
    if len(arms) != 1 or arms[0].get('status') != 'completed':
        raise ValueError('Selected camera arm did not complete.')
    result, cameras = rc.completed_cameras(run, arms[0], receipt)
    descriptor = point_cloud_descriptor(engine, result['detail'], prefer_sparse=prefer_sparse)
    name = descriptor['name']
    ply = rc.regular_source(run / engine / name, 64 * 1024**2)
    digest = rc.sha(ply)
    if digest != descriptor.get('sha256'):
        raise ValueError('Missing or mismatched PLY checksum. Rerun this arm to bind geometry at inference.')
    if engine == 'slamer-v2':
        camera_hash = 'densePointCloudSha256' if name == 'dense.ply' else 'pointCloudSha256'
        if cameras.get(camera_hash) != digest:
            raise ValueError('SLAMer camera ledger refers to a different point cloud.')
    points = scene_usd.read_ply(ply)
    if len(points) != descriptor.get('point_count') or not 30 <= len(points) <= 200_000 or rc.sha(ply) != digest:
        raise ValueError('Unexpected point cloud contents.')
    measured = comparison_measurements.score(cameras, marks, receipt)
    scale = measured['scale']
    factor = scale['metresPerReconstructionUnit']
    if not factor or not math.isfinite(factor):
        raise ValueError('The sole calibration span did not triangulate.')
    cloud = scene_usd.to_arena_cloud(points, source=f'{engine}/{name}', coordinate_frame='colmap',
            metres_per_unit=factor, measurement={'distance': scale['calibrationDistanceMeters'],
                                                 'span': scale['calibrationDistanceReconstructionUnits']})
    synthetic = marks['referenceBasis'] == 'synthetic-fixture'
    if synthetic:
        cloud['scale'].update(source='synthetic-fixture', selfReported=False)
    video = None
    if len(receipt['sources']) == 1 and receipt['sources'][0]['kind'] == 'video':
        video = receipt['sources'][0]['sha256']
        cloud['provenance']['comparisonEvidence'] = {'captureReceiptSha256': receipt['captureSha256'],
                'sourceVideoSha256': video, 'fusionPlySha256': digest}
    identity = {'schema': 'brainsnn.camera-scene.v1', 'engine': engine, 'captureSha256': receipt['captureSha256'],
                'sourceVideoSha256': video, 'sourcePlySha256': digest, 'sourcePlyName': name,
                'sourceUnits': 'arbitrary', 'scale': cloud['scale'], 'calibrationSpan': scale['calibrationSpan'],
                'annotationSha256': record['annotationSha256'], 'pointsSha256': points_sha256(cloud),
                'engineResultSha256': arms[0]['engineResultSha256'], 'syntheticFixture': synthetic or record.get('syntheticFixture') is True,
                'metricVerified': False, 'physicalRobotValidated': False}
    return cloud, identity


def build(case, run, engine, out, review=None, *, blender='blender', floor_support=None,
          checked_geometry=None):
    out, case, run = Path(out).absolute(), Path(case), Path(run)
    if engine not in PLY_FILES:
        raise ValueError('Choose a supported native camera arm.')
    if out.exists():
        raise FileExistsError('Choose a fresh camera scene directory.')
    run_digest = rc.sha(run / 'run.json')
    if checked_geometry is None:
        cloud, manifest = calibrated_cloud(case, run, engine)
    else:
        cloud, manifest = calibrated_cloud(case, run, engine,
                                           prefer_sparse=checked_geometry['sourcePlyName'] == 'points.ply')
        if any(manifest[k] != checked_geometry[k] for k in ('sourcePlyName', 'sourcePlySha256', 'pointsSha256')):
            raise ValueError('Compiled model differs from the checked point cloud.')
    if review is not None:
        cloud['bimReview'] = bim_review.validate_review(rc.read_json(review, bim_review.MAX_BYTES), cloud)
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out.parent) as temporary:
        stage = Path(temporary) / 'bundle'
        stage.mkdir()
        handoff = stage / 'arena-cloud.json'
        rc.write_json(handoff, cloud)
        scene_dir = stage / 'scene'
        scene = scene_usd.compile_scene(handoff, scene_dir, blender=blender)
        source = scene_dir / 'scene.json'
        if scene.get('cloudPointsSha256') != manifest['pointsSha256']:
            raise ValueError('Compiled scene refers to different points.')
        navigation = nav2_export.export(
            scene, stage / 'nav2', cloud=cloud, scene_bytes=source.read_bytes(),
            cloud_bytes=handoff.read_bytes(), floor_support=floor_support or 'four-quadrants')
        manifest.update(runSha256=run_digest, cloudSha256=rc.sha(handoff), sceneSha256=rc.sha(source),
                        ifcSha256=rc.sha(scene_dir / 'scene.ifc'), usdSha256=rc.sha(scene_dir / 'scene.usda'),
                        glbSha256=rc.sha(scene_dir / 'scene.glb'), reviewSupplied=review is not None,
                        mapSha256=rc.sha(stage / 'nav2/nav2-map.json'),
                        floorSupport=navigation['floorEvidence']['mode'])
        if rc.sha(run / 'run.json') != run_digest:
            raise ValueError('Comparison changed during compilation.')
        rc.write_json(stage / 'build.json', manifest)
        nav2_export._publish_directory(stage, out)
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ('case', 'run', 'out', 'review'):
        parser.add_argument('--'+key, type=Path, required=key != 'review')
    parser.add_argument('--engine', choices=PLY_FILES, required=True)
    parser.add_argument('--blender', default='blender')
    parser.add_argument('--floor-support', choices=sorted(nav2_export.FLOOR_MODES))
    try:
        print(json.dumps(build(**vars(parser.parse_args())), indent=2))
    except (ValueError, KeyError, OSError, RuntimeError, subprocess.SubprocessError) as error:
        parser.exit(2, str(error)+'\n')


if __name__ == '__main__':
    main()
