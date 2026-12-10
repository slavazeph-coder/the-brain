#!/usr/bin/env python3
"""Prepare captured RGB-D views for BrainSNN's local appearance repair.

The existing source-bound mesh camera ledger supplies registration. The target
photograph is optional evaluation evidence and never enters the repair input.
"""
from __future__ import annotations

import argparse
import hashlib
from io import BytesIO
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from robotics.world_worker import mesh_views

MAX_PIXELS = 4_194_304
MAX_SOURCE_PIXELS = 1_048_576
MAX_TARGET_PIXELS = 262_144
MAX_INPUT_BYTES = 48 * 1024**2
CONVENTIONS = {
    'cameraAxes': 'camera-x-right-y-down-z-forward',
    'poseConvention': 'camera-to-world', 'depthConvention': 'camera-z',
    'depthUnits': 'source-units', 'colorSpace': 'srgb8',
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def encoded(value):
    return (json.dumps(value, ensure_ascii=True, allow_nan=False, separators=(',', ':')) + '\n').encode('utf-8')


def decode_rgb(raw, frame):
    require(frame['width'] * frame['height'] <= MAX_PIXELS, 'Source image exceeds the four-megapixel bridge budget.')
    with Image.open(BytesIO(raw)) as image:
        require(image.format in ('PNG', 'JPEG', 'WEBP'), 'Use a PNG, JPEG or WEBP raster.')
        require(image.size == (frame['width'], frame['height']), 'Raster dimensions do not match its camera.')
        require('A' not in image.getbands() and 'transparency' not in image.info, 'Apply an explicit opaque background before preparing a render.')
        require(image.getexif().get(274, 1) == 1, 'Apply EXIF orientation and update calibration before preparing views.')
        return image.convert('RGB')


def camera(frame):
    return {key: frame[key] for key in ('id', 'width', 'height', 'fx', 'fy', 'cx', 'cy', 'worldFromCamera')}


def scaled_rgb(image, frame):
    return np.asarray(image.resize((frame['width'], frame['height']), Image.Resampling.BOX), dtype=np.uint8)


def aligned_depth(views_path, original, scaled):
    descriptor = original['depth']
    width, height = descriptor.get('width', original['width']), descriptor.get('height', original['height'])
    require(width * height <= MAX_PIXELS, 'Source depth exceeds the four-megapixel bridge budget.')
    raw = mesh_views.read_asset(views_path, descriptor, width * height * 4 + 4096)
    stream = BytesIO(raw)
    require(np.lib.format.read_magic(stream) == (1, 0), 'Depth must use the bounded NumPy v1 format.')
    shape, fortran, dtype = np.lib.format.read_array_header_1_0(stream, max_header_size=1024)
    require(shape == (height, width) and not fortran and dtype == np.dtype('<f4'),
            'Depth must be a little-endian float32 camera-Z array with the declared shape.')
    values = stream.read()
    require(len(values) == width * height * 4, 'Depth byte length differs from its shape.')
    depth = np.frombuffer(values, dtype='<f4').reshape(height, width)
    # Sample the corresponding depth pixel centre without filling missing depth.
    rows = np.minimum(((np.arange(scaled['height']) + .5) * height / scaled['height']).astype(int), height - 1)
    cols = np.minimum(((np.arange(scaled['width']) + .5) * width / scaled['width']).astype(int), width - 1)
    sampled = depth[np.ix_(rows, cols)]
    valid = np.isfinite(sampled) & (sampled > 0) & (sampled <= 10_000_000)
    output = sampled.astype(object)
    output[~valid] = None
    return output.ravel().tolist(), {'sha256': digest(raw), 'bytes': len(raw), 'invalidPixels': int((~valid).sum())}


def prepare(mesh, views_path, target_id, render_path, reference_ids=None, edge=256, holdout=False):
    mesh, views_path, render_path = map(Path, (mesh, views_path, render_path))
    require(type(edge) is int and 1 <= edge <= 512, 'The longest preview edge must be between 1 and 512 pixels.')
    _, source = mesh_views.load_mesh(mesh)
    source_raw = mesh_views._bytes(mesh, 50 * 1024**2)
    require(digest(source_raw) == source['sha256'], 'Mesh changed while preparing the source binding.')
    views, ledger_sha = mesh_views.load_views(views_path, source['sha256'])
    frames = {frame['id']: frame for frame in views['frames']}
    require(target_id in frames, 'Target camera is missing from the source-bound ledger.')
    target = frames[target_id]
    ids = list(reference_ids) if reference_ids is not None else sorted(
        key for key, value in frames.items() if key != target_id and 'rgb' in value and 'depth' in value)
    require(1 <= len(ids) <= 8 and len(set(ids)) == len(ids), 'Choose one to eight distinct reference cameras.')
    require(target_id not in ids, 'The held-out target camera cannot be a reference.')
    require(all(key in frames and 'rgb' in frames[key] and 'depth' in frames[key] for key in ids),
            'Every reference requires registered RGB and depth in the ledger.')
    poses = []
    target_pose = np.asarray(target['worldFromCamera'])
    for key in ids:
        pose = np.asarray(frames[key]['worldFromCamera'])
        require(not np.allclose(pose, target_pose, rtol=0, atol=1e-9), 'A reference reuses the target camera pose.')
        require(not any(np.allclose(pose, other, rtol=0, atol=1e-9) for other in poses),
                'Duplicate reference camera poses cannot increase evidence coverage.')
        poses.append(pose)
    resized_target = mesh_views.scaled_frame(target, edge)
    require(resized_target['width'] * resized_target['height'] <= MAX_TARGET_PIXELS, 'Target exceeds the repair pixel budget.')
    render_raw = mesh_views._bytes(render_path, 32 * 1024**2)
    render_image = decode_rgb(render_raw, target)
    rendered = scaled_rgb(render_image, resized_target)
    held_rgb, held_original, held_raw = None, None, None
    if holdout:
        require('rgb' in target, 'A held-out target photograph must be present in the camera ledger.')
        held_raw = mesh_views.read_asset(views_path, target['rgb'], 32 * 1024**2)
        photograph = decode_rgb(held_raw, target)
        held_original = np.asarray(photograph, dtype=np.uint8).tobytes()
        held_rgb = scaled_rgb(photograph, resized_target)
        require(held_original != np.asarray(render_image, dtype=np.uint8).tobytes(),
                'The target photograph cannot be passed off as the degraded render.')
    prepared, records, budget = [], [], 0
    for key in sorted(ids):
        original = frames[key]
        scaled = mesh_views.scaled_frame(original, edge)
        budget += scaled['width'] * scaled['height']
        require(budget <= MAX_SOURCE_PIXELS, 'Reference pixels exceed the repair budget; reduce --edge or select fewer views.')
        rgb_raw = mesh_views.read_asset(views_path, original['rgb'], 32 * 1024**2)
        photo = decode_rgb(rgb_raw, original)
        pixels = scaled_rgb(photo, scaled)
        if holdout:
            require(digest(rgb_raw) != digest(held_raw) and np.asarray(photo, dtype=np.uint8).tobytes() != held_original,
                    'A target photograph is duplicated in the reference pool.')
            require(not (pixels.shape == held_rgb.shape and np.array_equal(pixels, held_rgb)),
                    'A resized target raster is duplicated in the reference pool.')
        depth, depth_record = aligned_depth(views_path, original, scaled)
        prepared.append({**camera(scaled), 'rgb': pixels.ravel().tolist(), 'depth': depth})
        records.append({'id': key, 'image': original['rgb'], 'depth': original['depth'],
                        'decodedRgbSha256': digest(np.asarray(photo, dtype=np.uint8).tobytes()),
                        'resizedRgbSha256': digest(pixels.tobytes()), 'depthRead': depth_record,
                        'originalCamera': camera(original), 'preparedCamera': camera(scaled)})
    manifest = {
        'schema': 'brainsnn.appearance-repair.v1', 'source': source,
        'provenance': {'kind': 'authored' if views.get('syntheticFixture') else 'provided',
                       'description': 'Prepared from source-bound mesh camera ledger ' + ledger_sha,
                       'poseSource': views['poseSource'], 'scaleBasis': views['scaleBasis']},
        'conventions': CONVENTIONS,
        'target': {**camera(resized_target), 'rgb': rendered.ravel().tolist()}, 'views': prepared,
        'settings': {'relativeDepthTolerance': .08, 'colorDisagreementThreshold': .12, 'minViews': 1},
    }
    input_raw = encoded(manifest)
    require(len(input_raw) <= MAX_INPUT_BYTES, 'Prepared repair input exceeds 48 MiB; reduce --edge.')
    preparation = {
        'schema': 'brainsnn.appearance-repair-preparation.v1', 'source': source,
        'cameraLedgerSha256': ledger_sha, 'inputSha256': digest(input_raw),
        'targetId': target_id, 'referenceIds': sorted(ids), 'references': records,
        'targetCamera': camera(target), 'render': {'sha256': digest(render_raw), 'bytes': len(render_raw)},
        'resize': {'maximumEdge': edge, 'rgb': 'box-pixel-boundary-resize', 'depth': 'nearest-pixel-centre/no-hole-fill'},
        'heldoutPhotographUsedForRepair': False, 'geometryChanged': False,
        'registrationIndependentlyVerified': False, 'modelExecuted': False,
    }
    held = None
    if holdout:
        held = {'schema': 'brainsnn.appearance-repair-holdout.v1', 'targetId': target_id,
                'width': resized_target['width'], 'height': resized_target['height'],
                'rgb': held_rgb.ravel().tolist(), 'inputSha256': digest(input_raw),
                'sourceSha256': source['sha256'], 'referenceIds': sorted(ids),
                'origin': 'authored' if views.get('syntheticFixture') else 'provided',
                'originalImageSha256': digest(held_raw)}
        preparation['holdoutSha256'] = digest(encoded(held))
    # Every consumed asset was decoded from checked snapshots. Refuse to publish
    # an output if a source file or ledger changed during the preparation.
    require(digest(mesh_views._bytes(mesh, 50 * 1024**2)) == source['sha256'], 'Source mesh changed during preparation.')
    require(digest(mesh_views._bytes(views_path, 1024**2)) == ledger_sha, 'Camera ledger changed during preparation.')
    require(digest(mesh_views._bytes(render_path, 32 * 1024**2)) == digest(render_raw), 'Target render changed during preparation.')
    for key in sorted(ids) + ([target_id] if holdout else []):
        mesh_views.read_asset(views_path, frames[key]['rgb'], 32 * 1024**2)
        if key != target_id:
            descriptor = frames[key]['depth']
            width, height = descriptor.get('width', frames[key]['width']), descriptor.get('height', frames[key]['height'])
            mesh_views.read_asset(views_path, descriptor, width * height * 4 + 4096)
    return source_raw, input_raw, preparation, held


def publish(out, source_raw, input_raw, preparation, holdout):
    out = Path(out).absolute()
    require(not out.exists() and not out.is_symlink(), 'Choose a new output directory.')
    out.parent.mkdir(parents=True, exist_ok=True)
    staging = Path(tempfile.mkdtemp(prefix='.appearance-prepare-', dir=out.parent))
    try:
        (staging / 'source.glb').write_bytes(source_raw)
        (staging / 'input.json').write_bytes(input_raw)
        (staging / 'preparation.json').write_bytes(encoded(preparation))
        if holdout:
            (staging / 'holdout.json').write_bytes(encoded(holdout))
        require(not out.exists(), 'Output directory appeared during preparation.')
        os.rename(staging, out)
    finally:
        if staging.exists():
            shutil.rmtree(staging)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('mesh', 'views', 'render', 'out'):
        parser.add_argument('--' + name, type=Path, required=True)
    parser.add_argument('--target-id', required=True)
    parser.add_argument('--reference-ids', nargs='+')
    parser.add_argument('--edge', type=int, default=256)
    parser.add_argument('--holdout', action='store_true', help='Keep the target photograph in a separate evaluation file.')
    args = parser.parse_args()
    try:
        artifacts = prepare(args.mesh, args.views, args.target_id, args.render, args.reference_ids, args.edge, args.holdout)
        publish(args.out, *artifacts)
        print(json.dumps({'output': str(args.out), 'inputSha256': artifacts[2]['inputSha256'],
                          'referenceIds': artifacts[2]['referenceIds'], 'holdoutPrepared': bool(artifacts[3])}))
    except (ValueError, OSError, KeyError, TypeError) as error:
        print(f'Appearance preparation refused: {error}', file=sys.stderr)
        return 2
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
