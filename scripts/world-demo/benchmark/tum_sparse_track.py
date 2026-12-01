"""Replay the six-frame Freiburg3 sparse camera track against reserved sensor samples."""
import argparse
import hashlib
import json
from pathlib import Path
import sys
import tarfile

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
from robotics.world_worker import reconstruction_comparison as comparison


REFERENCE = Path(__file__).with_name('tum-fr3-track-reference.json')
ARCHIVE_SHA = 'c7dfd479b6bf84d87848882d8dfa93715bfa55f4f45d4adc072a67d2f0363df9'


def extract_frames(archive, output, reference):
    """Read only the twelve named, hash-checked PNGs from the public TUM archive."""
    if comparison.sha(archive) != ARCHIVE_SHA:
        raise ValueError('Unexpected Freiburg3 source archive checksum.')
    selected = {}
    for i, frame in enumerate(reference['frames']):
        for kind in ('rgb', 'depth'):
            member = f"{reference['dataset']}/{frame[kind]}"
            name = f'{kind}-{i}.png'
            dest = output / 'rgb' / name if kind == 'rgb' else output / name
            selected[member] = dest, frame[kind + 'Sha256']
    payloads = {}
    with tarfile.open(archive, mode='r|gz') as tar:
        for member in tar:
            if member.name not in selected:
                continue
            dest, checksum = selected[member.name]
            if not member.isfile() or not 0 < member.size <= 2**20:
                raise ValueError('Unexpected image type or size in Freiburg3 archive.')
            data = tar.extractfile(member).read()
            if hashlib.sha256(data).hexdigest() != checksum:
                raise ValueError(f'Sensor image checksum mismatch for {member.name}.')
            payloads[dest] = data
            if len(payloads) == len(selected):
                break
    if len(payloads) != len(selected):
        raise ValueError('The source archive is missing a referenced frame.')
    output.mkdir(parents=True, exist_ok=False)
    (output / 'rgb').mkdir()
    for dest, data in payloads.items():
        dest.write_bytes(data)


def check_sources(capture, reference, directory):
    frames = capture['frames']
    expected = reference['frames']
    if len(frames) != len(expected):
        raise ValueError('Expected all six reference frames.')
    sources = capture['sources']
    if len(sources) == 1 and sources[0]['kind'] == 'video':
        clip = directory / 'TUM-Freiburg3-RGB.mp4'
        if sources[0]['sha256'] != reference['rgbClipSha256'] or comparison.sha(clip) != reference['rgbClipSha256']:
            raise ValueError('Expected the original RGB clip from the Freiburg3 evidence packet.')
        for f, r in zip(frames, expected):
            n, d = f['timeBase']
            if abs(f['pts'] * n / d * 1e6 - r['pts_us']) > 1:
                raise ValueError('RGB clip timestamps differ from the reference.')
    else:
        if len(sources) != len(expected) or any(source['kind'] != 'image' for source in sources):
            raise ValueError('Expected the reference clip or six original RGB photos.')
        for f, r in zip(frames, expected):
            if sources[f['sourceIndex']]['sha256'] != r['rgbSha256']:
                raise ValueError('Source photo digest differs from the matching TUM exposure.')
    for index, frame in enumerate(frames):
        if (frame['sourceFrameIndex'] != index or (frame['width'], frame['height']) != (640, 480)
                or not np.allclose(frame['sourceToFramePixelCenter'], np.eye(3))):
            raise ValueError('Unexpected source order, resizing or reorientation.')


def point_samples(model, image, matrix, sensor):
    samples = []
    for point in image.points2D:
        if not point.has_point3D():
            continue
        # COLMAP puts the first pixel centre at 0.5. Floor indexes the nearest
        # integer-centred registered sensor pixel in the original 640x480 raster.
        u, v = np.floor(point.xy).astype(int)
        if not (0 <= u < sensor.shape[1] and 0 <= v < sensor.shape[0]):
            continue
        sensor_z = sensor[v, u]
        xyz = model.point3D(point.point3D_id).xyz
        z = matrix[2, :3] @ xyz + matrix[2, 3]
        if sensor_z > 0 and np.isfinite(z) and z > 0:
            samples.append((point.point3D_id, z, sensor_z))
    return samples


def summary(values):
    if not values:
        raise ValueError('No observations survived on this support.')
    return {'count': len(values), 'mean': float(np.mean(values)),
            'median': float(np.median(values)), 'p90': float(np.percentile(values, 90)),
            'max': float(np.max(values))}


def evaluate(case, run, directory, reference):
    import pycolmap
    capture = comparison.validate_capture(case)
    check_sources(capture, reference, directory)
    rows = comparison.read_json(run / 'run.json')['runs']
    colmap = next((r for r in rows if r['engine'] == 'colmap' and r['status'] == 'completed'), None)
    if colmap is None:
        raise ValueError('A completed CPU COLMAP benchmark run is required.')
    result, cameras = comparison.completed_cameras(run, colmap, capture)
    sparse = run / 'colmap' / 'native' / 'sparse'
    index = result['detail']['selectedModel']
    if type(index) is not int or index < 0:
        raise ValueError('Invalid sparse model index.')
    model = pycolmap.Reconstruction(sparse / str(index))
    images = {i.name: i for i in model.images.values()}
    ledger = {row['image']: row for row in cameras['frames']}
    if set(images) != set(ledger) or set(images) != {f['image'] for f in capture['frames']}:
        raise ValueError('Six matching registered cameras are required.')
    estimated, reference_poses, samples = [], [], []
    for i, (f, r) in enumerate(zip(capture['frames'], reference['frames'])):
        path = directory / f'depth-{i}.png'
        if comparison.sha(path) != r['depthSha256']:
            raise ValueError(f'Unexpected sensor depth for frame {i}.')
        with Image.open(path) as depth:
            if depth.size != (640, 480):
                raise ValueError('Depth image has an unexpected raster size.')
            sensor = np.asarray(depth, dtype=float) / 5000
        img = images[f['image']]
        matrix = np.vstack([img.cam_from_world().matrix(), [0., 0., 0., 1.]])
        if not np.allclose(ledger[f['image']]['cam_from_world'], matrix[:3]):
            raise ValueError('Sparse model cameras do not match the run receipt.')
        estimated.append(np.linalg.inv(matrix))
        reference_poses.append(np.asarray(r['worldFromCamera']))
        samples.append(point_samples(model, img, matrix, sensor))
    if not samples[0]:
        raise ValueError('The first frame has no valid depths to calibrate scale.')
    scale = float(np.median([z / pred for _, pred, z in samples[0]]))
    calibration_ids = {k for k, _, _ in samples[0]}
    held = [point for frame in samples[1:] for point in frame]
    disjoint = [p for p in held if p[0] not in calibration_ids]

    def errors(observations):
        return {**summary([abs(pred * scale - z) for _, pred, z in observations]),
                'distinctTrackIds': len({p[0] for p in observations})}

    def relative_rotations(poses):
        return [a[:3, :3].T @ b[:3, :3] for a, b in zip(poses[:-1], poses[1:])]

    angles = []
    for est, ref in zip(relative_rotations(estimated), relative_rotations(reference_poses)):
        cos_angle = (np.trace(ref.T @ est) - 1) / 2
        angles.append(float(np.degrees(np.arccos(np.clip(cos_angle, -1, 1)))))
    return {
        'dataset': reference['dataset'], 'inputKind': capture['sources'][0]['kind'],
        'captureSha256': capture['captureSha256'], 'cameraLedgerSha256': result['cameras']['sha256'],
        'registeredFrames': len(images), 'sparsePoints': model.num_points3D(),
        'internalMeanReprojectionErrorPixels': model.compute_mean_reprojection_error(),
        'scaleCalibrationValidObservationsInFirstFrame': len(samples[0]),
        'scaleMetresPerArbitraryUnit': scale, 'relativeRotationErrorDegrees': summary(angles),
        'referenceEndToEndCameraDisplacementM': float(np.linalg.norm(reference_poses[-1][:3,3] - reference_poses[0][:3,3])),
        'scaledEstimatedEndToEndCameraDisplacementM': scale * float(np.linalg.norm(estimated[-1][:3,3] - estimated[0][:3,3])),
        'heldOutSparseOpticalDepthAbsoluteErrorsM': errors(held),
        'heldOutSparseOpticalDepthForNonCalibrationTrackIdsM': errors(disjoint),
        'physicalDoorwayValidated': False,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='action', required=True)
    extract = commands.add_parser('extract', help='Extract the six RGB and six reserved depth PNGs')
    extract.add_argument('archive', type=Path)
    extract.add_argument('new_directory', type=Path)
    score = commands.add_parser('score', help='Check one completed native comparison')
    score.add_argument('capture_directory', type=Path, help='Public extraction directory or the evidence packet capture/')
    score.add_argument('case', type=Path)
    score.add_argument('run', type=Path)
    args = parser.parse_args()
    reference = comparison.read_json(REFERENCE)
    if args.action == 'extract':
        extract_frames(args.archive, args.new_directory, reference)
    else:
        print(json.dumps(evaluate(args.case, args.run, args.capture_directory, reference), indent=2, allow_nan=False))


if __name__ == '__main__':
    main()
