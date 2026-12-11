"""Private World Builder adapter for first-party SLAMer RGB reconstruction."""
import argparse
import hashlib
from pathlib import Path
import shutil
import sys
from zipfile import ZipFile, ZipInfo

import numpy as np

if __package__ in (None, ''):
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from robotics.world_worker import camera_frames, comparison_slamer
from robotics.world_worker import reconstruction_comparison as comparison


def run(manifest, *, intrinsics=None):
    request = comparison.read_json(manifest, limit=65536)
    if not isinstance(request, dict) or request.get('schema') != 'brainsnn.adapter.v1':
        raise ValueError('Expected a BrainSNN adapter request.')
    items = request.get('inputs')
    if not isinstance(items, list) or not 1 <= len(items) <= 12 or not all(isinstance(i, dict) for i in items):
        raise ValueError('Use one walkthrough video or 3 to 12 overlapping photos in capture order.')
    video = len(items) == 1 and items[0].get('kind') == 'video'
    if not video and not (3 <= len(items) <= 12 and all(i.get('kind') == 'image' for i in items)):
        raise ValueError('Use one walkthrough video or 3 to 12 overlapping photos in capture order.')
    inputs = []
    for item in items:
        path, name = Path(item.get('path', '')), item.get('name')
        if (not path.is_absolute() or not isinstance(name, str) or not name.isprintable()
                or not 1 <= len(name) <= 200 or Path(name).name != name or '\\' in name):
            raise ValueError('Expected a local upload with its original display name.')
        inputs.append((comparison.regular_source(path, comparison.MAX_SOURCE_BYTES if video else 64 * 1024**2), name))
    out = Path(request['output_dir'])
    if not out.is_absolute() or out.is_symlink() or out.name != 'output' or not out.is_dir() or any(out.iterdir()):
        raise ValueError('The worker must supply a fresh job output directory.')
    job = out.parent
    case = job / 'slamer-case'
    if video:
        capture = comparison.prepare(out=case, video=inputs[0][0], video_name=inputs[0][1], frames=32)
    else:
        capture = comparison.prepare(out=case, photo_inputs=inputs, frames=len(inputs))
    result = comparison_slamer.run(case, out, capture, intrinsics=intrinsics)
    poses = comparison.read_json(out / 'cameras.json')['frames']
    sources = [{key: source[key] for key in ('name', 'sha256', 'kind')} for source in capture['sources']]
    prepared = {r['image']: r for r in capture['frames']}
    ledger_frames, cameras = [], []
    for pose in poses:
        row = prepared[pose['image']]
        image = camera_frames.file_record(job, case / 'frames' / row['image'], width=row['width'], height=row['height'])
        if image['sha256'] != pose['imageSha256']:
            raise ValueError('Registered camera differs from the retained JPEG.')
        camera, transform = pose['camera'], pose['cam_from_world']
        frame_id = camera_frames.frame_id(sources[row['sourceIndex']]['sha256'], image['sha256'], camera, transform)
        timestamp = {'pts': row['pts'], 'timeBase': row['timeBase']} if None not in (row['pts'], row['timeBase']) else None
        origin = {key: row.get(key) for key in ('sourceIndex', 'sourceWidth', 'sourceHeight', 'exifOrientation',
                                                  'sourceToFramePixelCenter')}
        ledger_frames.append({'frame_id': frame_id, 'image': image, 'origin': origin, 'timestamp': timestamp,
                              'camera': camera, 'cam_from_world': transform})
        extrinsic = np.asarray(transform)
        cameras.append({'image': row['image'], 'frame_id': frame_id, 'model': camera['model'],
                        'parameters': camera['params'], 'pixelConvention': camera['pixelConvention'],
                        'width': row['width'], 'height': row['height'],
                        'world_to_camera': transform, 'camera_center': (-extrinsic[:, :3].T @ extrinsic[:, 3]).tolist()})
    visuals = [result['preview']]
    if result['dense'].get('cloud'):
        visuals.append(result['dense']['cloud'])
    clouds = [camera_frames.file_record(job, out / v['name'], coordinate_frame='colmap') for v in visuals]
    if any(c['sha256'] != v['sha256'] for c, v in zip(clouds, visuals)):
        raise ValueError('Published point cloud differs from the reconstruction run.')
    # The phone upload itself has different bytes and usually a different raster.
    # Publish the exact registered JPEGs so a remote operator can review overlays.
    frame_archive = out / 'registered-frames.zip'
    with ZipFile(frame_archive, 'x') as archive:
        for pose in poses:
            name = pose['image']
            data = (case / 'frames' / name).read_bytes()
            if hashlib.sha256(data).hexdigest() != pose['imageSha256']:
                raise ValueError('Source frame changed while packing the review images.')
            archive.writestr(ZipInfo(name), data)
    shutil.copyfile(case / 'capture.json', out / 'capture.json')
    evidence = {'schema': 'brainsnn.reconstruction.v1', 'pipeline': 'slamer-v2', 'device': 'cpu',
                'sources': sources, 'captureSha256': capture['captureSha256'],
                'capture': {'images': len(prepared), 'registered_images': len(cameras),
                            'registration_fraction': len(cameras) / len(prepared)},
                'camera_intrinsics': result['intrinsics'], 'reconstructed_points': result['points'],
                'preview_points': result['points'], 'point_clouds': clouds, 'cameras': cameras,
                'tracking': result['tracking'], 'implementation': result['implementation'],
                'registered_frame_archive': camera_frames.file_record(job, frame_archive),
                'coordinate_frame': 'colmap', 'units': 'arbitrary', 'model_weights_used': False,
                'metric_verified': False, 'physics_ready': False, 'policy_executed': False}
    comparison.write_json(out / 'reconstruction.json', evidence)
    camera_frames.write(job, {'schema': camera_frames.SCHEMA, 'sources': sources,
        'reconstruction': camera_frames.file_record(job, out / 'reconstruction.json'), 'clouds': clouds,
        'frames': ledger_frames, 'metric_verified': False}, output_path=out / 'camera-frames.json')
    if (comparison.read_json(manifest, limit=65536) != request
            or comparison.validate_capture(case)['captureSha256'] != capture['captureSha256']
            or any(comparison.sha(path) != source['sha256'] for (path, _), source in zip(inputs, sources, strict=True))):
        raise ValueError('Worker request or original input changed before publication.')
    if result.get('appearance'):
        appearance = result['appearance']
        if comparison.sha(out / 'appearance.ply') != appearance['sha256']:
            raise ValueError('Appearance preview differs from the bound Gaussian artifact.')
        visuals.append(appearance)
    records = ['capture.json', 'cameras.json', 'tracking.json', 'reconstruction.json',
               'camera-frames.json', frame_archive.name]
    comparison.write_json(out / 'manifest.json', {'artifacts': [*visuals, *[{'name': n, 'kind': 'evidence'} for n in records]]})
    return evidence


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--input-manifest', type=Path, required=True)
    parser.add_argument('--intrinsics', type=float, nargs=4, metavar=('FX', 'FY', 'CX', 'CY'),
                        help='Fixed operator-supplied pinhole parameters for the prepared JPEG raster.')
    options = parser.parse_args()
    run(options.input_manifest, intrinsics=options.intrinsics)
