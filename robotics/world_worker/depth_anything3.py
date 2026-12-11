"""Pinned, offline Depth Anything 3 Small/Base reconstruction.

The returned camera/depth predictions are arbitrary-scale model estimates. The
cross-view screen checks their internal agreement, never measured accuracy.
This is an opt-in worker process: no model download or production default switch.
"""
from __future__ import annotations

import argparse
import copy
import hashlib
import io
import json
import math
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile
import time

if __package__ in (None, ''):
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from robotics.world_worker import camera_frames
from robotics.world_worker.geometry import write_point_cloud, MAX_PREVIEW_COORDINATE
from robotics.world_worker.mapanything_apache import file_hash, verify_source, deny_network

PIPELINE = 'depth-anything-3'
SOURCE_REVISION = '3d835ec1a5802d64a8b8b15f817a1ab54809bfe4'
MODELS = {
    'small': {'id': 'depth-anything/DA3-SMALL', 'revision': 'e08cab65ca0ec38e7826075418411ab90cab4da3',
              'weights_bytes': 137248940, 'weights_sha256': '364492e38a3a06d221ac75da7f6621ada3f2361cd24fde11ba79091e9f40efcf',
              'config_bytes': 1202, 'config_sha256': 'a486e29e82b7ab4a7d4cefc1ea4526cfe2ae438a572c8ca98917cfbcde7447d2'},
    'base': {'id': 'depth-anything/DA3-BASE', 'revision': 'f4a6c9b3c95e41c82048423d3493a81ec3fa810e',
             'weights_bytes': 541518028, 'weights_sha256': 'e01067dc1659613083d9145a9a2547ccdbe6ccbbf83c4fe7b3e8a4e2bdae78b5',
             'config_bytes': 1205, 'config_sha256': '5e34115ebc17bd2d8d43033c5f72e9446ac8833fd61d3fa160b7e67e0bb5b7b5'},
}
MAX_VIEWS, MAX_POINTS, MAX_FRAME_BYTES = 12, 200_000, 8 * 1024 ** 2
MAX_PIXELS, MAX_JSON_BYTES = 24_000_000, 1024 ** 2
_SHA = re.compile(r'^[a-f0-9]{64}$')


def _bounded_bytes(path, maximum):
    path = Path(path)
    if path.is_symlink() or not path.is_file():
        raise ValueError('Use a regular local file, without symlinks.')
    with path.open('rb') as stream:
        raw = stream.read(maximum + 1)
    if not 0 < len(raw) <= maximum:
        raise ValueError('Local input exceeds its byte budget or is empty.')
    return raw


def _json(raw):
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                raise ValueError('Duplicate JSON keys are not allowed.')
            result[key] = value
        return result
    def reject(value):
        raise ValueError('JSON must contain only finite numbers.')
    return json.loads(raw, object_pairs_hook=pairs, parse_constant=reject)


def _write_json(path, value):
    raw = (json.dumps(value, indent=2, allow_nan=False) + '\n').encode()
    if len(raw) > MAX_JSON_BYTES:
        raise ValueError('Evidence JSON exceeds one MiB.')
    with Path(path).open('xb') as stream:
        stream.write(raw)


def _check_model_files(model_dir, specification):
    for name, size, digest in (
        ('config.json', specification['config_bytes'], specification['config_sha256']),
        ('model.safetensors', specification['weights_bytes'], specification['weights_sha256']),
    ):
        path = Path(model_dir) / name
        if path.is_symlink() or not path.is_file() or path.stat().st_size != size or file_hash(path) != digest:
            raise ValueError(f'{name} is not the pinned Apache-2.0 DA3 checkpoint.')


def preflight(source_dir, model_dir, model='small'):
    if model not in MODELS:
        raise ValueError('Choose the pinned Apache-2.0 Small or Base checkpoint.')
    source, snapshot = Path(source_dir).absolute(), Path(model_dir).absolute()
    if source.is_symlink() or snapshot.is_symlink() or not snapshot.is_dir():
        raise ValueError('Source and model locations must be regular local directories.')
    verify_source(source, SOURCE_REVISION)
    specification = MODELS[model]
    _check_model_files(snapshot, specification)
    return {'model': specification['id'], 'model_revision': specification['revision'],
            'model_sha256': specification['weights_sha256'], 'config_sha256': specification['config_sha256'],
            'source_revision': SOURCE_REVISION, 'code_license': 'Apache-2.0', 'checkpoint_license': 'Apache-2.0'}


def validate_settings(count, *, device='cpu', process_res=252, max_points=100000,
                      confidence_percentile=40, consistency_relative=.05, min_consistent_views=1):
    if type(count) is not int or not 2 <= count <= MAX_VIEWS:
        raise ValueError(f'DA3 requires 2 to {MAX_VIEWS} prepared views; it never silently truncates them.')
    if device not in ('cpu', 'cuda'):
        raise ValueError('Choose an explicit cpu or cuda device.')
    if type(process_res) is not int or not 112 <= process_res <= 504 or process_res % 14:
        raise ValueError('process_res must be a multiple of 14 from 112 to 504.')
    if type(max_points) is not int or not count <= max_points <= MAX_POINTS:
        raise ValueError('Invalid point budget.')
    if type(confidence_percentile) not in (int, float) or not math.isfinite(confidence_percentile) or not 0 <= confidence_percentile <= 95:
        raise ValueError('Confidence percentile must be between 0 and 95.')
    if type(consistency_relative) not in (int, float) or not math.isfinite(consistency_relative) or not 0 < consistency_relative <= .2:
        raise ValueError('Relative depth tolerance must be positive and at most 0.2.')
    if type(min_consistent_views) is not int or not 1 <= min_consistent_views < count:
        raise ValueError('Require at least one distinct supporting camera and fewer than the view count.')


def preprocessing_plan(sizes, process_res):
    """Exact pinned upper_bound_resize geometry, in integer pixel centres.

    OpenCV resizes by pixel centres; each dimension then rounds to the nearest
    multiple of 14 (ties upward). The final batch is centre-cropped to min H/W.
    No supplied camera calibration is being transformed by the upstream API.
    """
    plans = []
    for width, height in sizes:
        if any(type(x) is not int or x < 14 for x in (width, height)) or width * height > MAX_PIXELS:
            raise ValueError('Prepared raster exceeds the dimension budget.')
        ratio = process_res / max(width, height)
        bw, bh = max(1, round(width * ratio)), max(1, round(height * ratio))
        def divisible(value):
            return max(1, ((value + 7) // 14) * 14)
        rw, rh = divisible(bw), divisible(bh)
        if min(rw, rh) < 14:
            raise ValueError('Raster aspect ratio is too extreme for the DA3 patch grid.')
        plans.append({'input_size': [width, height], 'boundary_size': [bw, bh], 'resized_size': [rw, rh]})
    mw, mh = min(x['resized_size'][0] for x in plans), min(x['resized_size'][1] for x in plans)
    for plan in plans:
        width, height = plan['input_size']; rw, rh = plan['resized_size']
        left, top = (rw - mw) // 2, (rh - mh) // 2
        sx, sy = rw / width, rh / height
        plan.update({'model_size': [mw, mh], 'crop_left_top': [left, top],
                     'preparedToModelPixelCenter': [[sx, 0., (sx - 1) / 2 - left],
                         [0., sy, (sy - 1) / 2 - top], [0., 0., 1.]]})
    return plans


def _expected_rasters(rasters, plans):
    import cv2
    import numpy as np
    result = []
    for raster, plan in zip(rasters, plans):
        rw, rh = plan['resized_size']; bw, bh = plan['boundary_size']
        width, height = plan['input_size']
        value = raster
        if (width, height) != (bw, bh):
            method = cv2.INTER_CUBIC if max(bw, bh) > max(width, height) else cv2.INTER_AREA
            value = cv2.resize(value, (bw, bh), interpolation=method)
        if (bw, bh) != (rw, rh):
            method = cv2.INTER_CUBIC if rw > bw or rh > bh else cv2.INTER_AREA
            value = cv2.resize(value, (rw, rh), interpolation=method)
        left, top = plan['crop_left_top']; mw, mh = plan['model_size']
        result.append(value[top:top+mh, left:left+mw])
    return np.stack(result)


def _predict(rasters, *, source_dir, model_dir, model, device, process_res):
    """Only pinned local code and safetensors; the checkpoint copy is immutable to its source path."""
    metadata = preflight(source_dir, model_dir, model)
    os.environ.update({'HF_HUB_OFFLINE': '1', 'TRANSFORMERS_OFFLINE': '1', 'HF_HUB_DISABLE_TELEMETRY': '1'})
    sys.addaudithook(deny_network)
    sys.path.insert(0, str(Path(source_dir).resolve() / 'src'))
    import torch
    import depth_anything_3.api as api
    if not Path(api.__file__).resolve().is_relative_to(Path(source_dir).resolve()):
        raise RuntimeError('Imported DA3 source does not match the verified checkout.')
    if device == 'cuda' and not torch.cuda.is_available():
        raise RuntimeError('CUDA was requested but is unavailable; no CPU substitution is made.')
    torch.set_num_threads(4)
    torch.manual_seed(0)
    if device == 'cuda':
        torch.cuda.reset_peak_memory_stats()
    started = time.monotonic()
    precision = {}
    with tempfile.TemporaryDirectory(prefix='brainsnn-da3-weights-') as temporary:
        snapshot = Path(temporary)
        for name in ('config.json', 'model.safetensors'):
            shutil.copyfile(Path(model_dir) / name, snapshot / name)
        _check_model_files(snapshot, MODELS[model])
        network = api.DepthAnything3.from_pretrained(str(snapshot), local_files_only=True, strict=True).to(device).eval()
        def observe_precision(_module, _inputs):
            precision.update({'autocast_enabled': torch.is_autocast_enabled(device),
                              'autocast_dtype': str(torch.get_autocast_dtype(device))})
        observer = network.model.register_forward_pre_hook(observe_precision)
        try:
            prediction = network.inference(rasters, process_res=process_res, process_res_method='upper_bound_resize',
                                           ref_view_strategy='first', infer_gs=False, use_ray_pose=False, export_dir=None)
        finally:
            observer.remove()
    if device == 'cuda':
        torch.cuda.synchronize()
    metadata.update({'device': device, 'torch_version': torch.__version__,
        'elapsed_seconds': time.monotonic() - started,
        'peak_cuda_allocated_bytes': torch.cuda.max_memory_allocated() if device == 'cuda' else None,
        'torch_num_threads': torch.get_num_threads(),
        'precision': precision, 'time_scope': 'Checkpoint snapshot, strict model load, upstream preprocessing and inference; excludes imports, filtering and export.',
        'inference_executed': True, 'inferenceExecuted': True, 'metricVerified': False})
    preflight(source_dir, model_dir, model)
    return prediction, metadata


def validate_prediction(prediction, expected_rasters):
    import numpy as np
    depth, conf, rgb, extrinsics, intrinsics = [np.asarray(getattr(prediction, name))
        for name in ('depth', 'conf', 'processed_images', 'extrinsics', 'intrinsics')]
    n, h, w, _ = expected_rasters.shape
    if depth.shape != (n, h, w) or conf.shape != depth.shape or rgb.shape != (n, h, w, 3) or rgb.dtype != np.uint8:
        raise ValueError('DA3 depth, confidence and processed-raster shapes do not match every input view.')
    if np.abs(rgb.astype(np.int16) - expected_rasters.astype(np.int16)).max() > 1:
        raise ValueError('DA3 processed raster order or preprocessing differs from the pinned API.')
    if extrinsics.shape == (n, 4, 4):
        if not np.allclose(extrinsics[:, 3], [0, 0, 0, 1], atol=1e-6, rtol=0):
            raise ValueError('Invalid homogeneous camera poses.')
        extrinsics = extrinsics[:, :3]
    if extrinsics.shape != (n, 3, 4) or intrinsics.shape != (n, 3, 3) or not np.isfinite(extrinsics).all() or not np.isfinite(intrinsics).all() \
            or np.abs(extrinsics).max() > MAX_PREVIEW_COORDINATE or np.abs(intrinsics).max() > MAX_PREVIEW_COORDINATE:
        raise ValueError('Invalid predicted camera shapes or nonfinite calibration.')
    for pose, k in zip(extrinsics, intrinsics):
        r = pose[:, :3]
        if not np.allclose(r.T @ r, np.eye(3), atol=1e-4, rtol=0) or not np.isclose(np.linalg.det(r), 1, atol=1e-4, rtol=0):
            raise ValueError('Predicted cameras must have right-handed rigid rotations.')
        if k[0, 0] <= 0 or k[1, 1] <= 0 or not np.allclose(k[2], [0, 0, 1], atol=1e-6, rtol=0) or not np.allclose([k[0, 1], k[1, 0]], 0, atol=1e-6, rtol=0):
            raise ValueError('Predicted calibration must be a nonskewed pinhole matrix.')
    # The pinned OutputProcessor uses getattr on an AddictDict. An absent
    # Small/Base flag therefore becomes {}, rather than its written default 0.
    metric_flag = getattr(prediction, 'is_metric', None)
    if metric_flag not in (None, 0, False, {}):
        raise ValueError('Small/Base must not be promoted to independently metric geometry.')
    sky = getattr(prediction, 'sky', None)
    if sky is not None:
        sky = np.asarray(sky)
        if sky.shape != depth.shape or not np.isfinite(sky).all():
            raise ValueError('Invalid sky mask.')
        sky = sky > .5
    else:
        sky = np.zeros(depth.shape, dtype=bool)
    return depth.astype(np.float32), conf.astype(np.float32), rgb, extrinsics.astype(float), intrinsics.astype(float), sky


def consistent_preview(depth, confidence, rgb, extrinsics, intrinsics, sky, *, max_points=100000,
                       confidence_percentile=40, consistency_relative=.05, min_consistent_views=1):
    """Screen by other displaced views; preserve exact per-view denominators.

    The second view must agree in optical-axis depth and round-trip pixel
    location. Nearest integer pixels are used without interpolation across holes.
    Occluded/outside/invalid/low-confidence points gain no support. This is an
    internal agreement filter, not independent evidence of correct geometry.
    """
    import numpy as np
    n, h, w = depth.shape
    validate_settings(n, max_points=max_points, confidence_percentile=confidence_percentile,
                      consistency_relative=consistency_relative, min_consistent_views=min_consistent_views)
    u, v = np.meshgrid(np.arange(w), np.arange(h))
    pixels = np.stack([u, v, np.ones_like(u)], -1).reshape(-1, 3).astype(float)
    points, masks, counts = [], [], []
    centres = np.stack([-pose[:, :3].T @ pose[:, 3] for pose in extrinsics])
    for i in range(n):
        d, c = depth[i].reshape(-1), confidence[i].reshape(-1)
        local = (pixels @ np.linalg.inv(intrinsics[i]).T) * d[:, None]
        world = (local - extrinsics[i][:, 3]) @ extrinsics[i][:, :3]
        eligible = np.isfinite(world).all(1) & np.isfinite(c) & (d > 1e-8) & ~sky[i].reshape(-1)
        eligible &= (np.abs(world) <= MAX_PREVIEW_COORDINATE).all(1)
        cutoff = float(np.percentile(c[eligible], confidence_percentile)) if eligible.any() else None
        mask = eligible & (c >= cutoff) if cutoff is not None else eligible
        points.append(world); masks.append(mask)
        counts.append({'view': i, 'predicted_pixels': h*w, 'eligible_points': int(eligible.sum()),
                       'confidence_kept_points': int(mask.sum()), 'confidence_cut': cutoff})
    support = np.zeros((n, h*w), np.uint8)
    pairs = 0
    for i in range(n):
        checked = 0
        source_indices = np.flatnonzero(masks[i])
        for j in range(n):
            if i == j or np.linalg.norm(centres[i] - centres[j]) <= 1e-6:
                continue
            pairs += 1; checked += 1
            world = points[i][source_indices]
            target = world @ extrinsics[j][:, :3].T + extrinsics[j][:, 3]
            positive = np.isfinite(target).all(1) & (target[:, 2] > 1e-8)
            projected = target @ intrinsics[j].T
            xy = np.full((len(world), 2), -1e9)
            xy[positive] = projected[positive, :2] / projected[positive, 2:3]
            inside = positive & (xy[:, 0] >= -.5) & (xy[:, 0] < w-.5) & (xy[:, 1] >= -.5) & (xy[:, 1] < h-.5)
            selected = np.flatnonzero(inside)
            if not len(selected):
                continue
            ij = np.floor(xy[selected] + .5).astype(int)
            flat = ij[:, 1]*w + ij[:, 0]
            observed = depth[j].reshape(-1)[flat]
            agree = masks[j][flat] & (np.abs(observed - target[selected, 2]) <= consistency_relative * np.maximum(observed, target[selected, 2]))
            back_world = points[j][flat]
            back_camera = back_world @ extrinsics[i][:, :3].T + extrinsics[i][:, 3]
            back_projection = back_camera @ intrinsics[i].T
            front = np.isfinite(back_camera).all(1) & (back_camera[:, 2] > 1e-8)
            xy_back = np.full((len(selected), 2), -1e9)
            xy_back[front] = back_projection[front, :2] / back_projection[front, 2:3]
            roundtrip = np.linalg.norm(xy_back - pixels[source_indices[selected], :2], axis=1) <= 1.0
            support[i, source_indices[selected[agree & front & roundtrip]]] += 1
        counts[i]['checked_other_views'] = checked
    kept, colours = [], []
    for i in range(n):
        indices = np.flatnonzero(masks[i] & (support[i] >= min_consistent_views))
        budget = max_points // n
        chosen = indices[::max(1, math.ceil(len(indices) / budget))]
        kept.append(points[i][chosen] * [1., -1., -1.]); colours.append(rgb[i].reshape(-1, 3)[chosen])
        counts[i].update({'consistent_points': len(indices), 'preview_points': len(chosen)})
    cloud, colour = np.concatenate(kept), np.concatenate(colours)
    if len(cloud) < 30:
        raise ValueError('Fewer than 30 internally consistent points; no substitute geometry was published.')
    consistency = {'method': 'cross-view-camera-z-and-roundtrip', 'checked_pairs': pairs//2,
        'directed_pairs': pairs, 'relative_depth_tolerance': consistency_relative,
        'pixel_roundtrip_tolerance': 1.0, 'required_supporting_views': min_consistent_views,
        'qualified_accuracy': False, 'confidence_is_probability': False}
    return cloud, colour, counts, support.reshape(n, h, w), consistency


def _prepare_inputs(paths, preparations, sources, process_res):
    import numpy as np
    from PIL import Image
    if len({str(Path(p).resolve()) for p in paths}) != len(paths):
        raise ValueError('Prepared frame paths must be unique and ordered.')
    if len({Path(p).name for p in paths}) != len(paths):
        raise ValueError('Prepared frame filenames must be unique.')
    raws, rasters, identities, sizes = [], [], [], []
    total_pixels = 0
    for path in paths:
        raw = _bounded_bytes(path, MAX_FRAME_BYTES)
        with Image.open(io.BytesIO(raw)) as image:
            if image.format not in ('JPEG', 'PNG', 'WEBP') or image.width*image.height > MAX_PIXELS or min(image.size) < 14:
                raise ValueError('Prepared input must be a bounded JPEG, PNG or WebP raster.')
            total_pixels += image.width * image.height
            if total_pixels > MAX_PIXELS:
                raise ValueError('Prepared batch exceeds the combined 24-megapixel raster budget.')
            sizes.append(image.size); rasters.append(np.array(image.convert('RGB')))
        raws.append(raw); identities.append(hashlib.sha256(raw).hexdigest())
    if len(set(identities)) != len(identities):
        raise ValueError('Identical prepared image bytes cannot establish distinct-view support.')
    if sources is None:
        sources = [{'name': Path(p).name, 'kind': 'image', 'sha256': digest} for p, digest in zip(paths, identities)]
    sources = [{k: entry[k] for k in ('name', 'kind', 'sha256')} for entry in sources]
    if not 1 <= len(sources) <= MAX_VIEWS:
        raise ValueError('Source records exceed the view budget.')
    for entry in sources:
        if not isinstance(entry['name'], str) or not 1 <= len(entry['name']) <= 200 or '/' in entry['name'] or '\\' in entry['name'] or entry['kind'] not in ('image', 'video') or not _SHA.fullmatch(entry['sha256']):
            raise ValueError('Invalid original source identity.')
    if preparations is None:
        preparations = [{'image': Path(p).name, 'sourceIndex': i, 'sourceWidth': size[0], 'sourceHeight': size[1],
            'sourceToFramePixelCenter': [[1,0,0],[0,1,0],[0,0,1]], 'exifOrientation': None}
            for i, (p, size) in enumerate(zip(paths, sizes))]
    if len(preparations) != len(paths):
        raise ValueError('A preparation record is required for every ordered frame.')
    preparations = copy.deepcopy(preparations)
    for path, digest, prep in zip(paths, identities, preparations):
        source_index = prep.get('sourceIndex')
        if type(source_index) is not int or not 0 <= source_index < len(sources) or prep.get('image') != Path(path).name:
            raise ValueError('Prepared frame/source association is invalid.')
        for claimed in (prep.get('sha256'), prep.get('preparation', {}).get('preparedSha256')):
            if claimed is not None and claimed != digest:
                raise ValueError('Prepared frame hash changed.')
        if prep.get('sourceSha256', sources[source_index]['sha256']) != sources[source_index]['sha256']:
            raise ValueError('Original source hash differs from its preparation record.')
    return raws, rasters, identities, preparations, sources, preprocessing_plan(sizes, process_res)


def run_prepared(paths, out, *, source_dir, model_dir, model='small', device='cpu', process_res=252,
                 max_points=100000, confidence_percentile=40, consistency_relative=.05,
                 min_consistent_views=1, preparations=None, sources=None, capture_sha256=None):
    import numpy as np
    from PIL import Image
    paths = [Path(path) for path in paths]
    settings = dict(device=device, process_res=process_res, max_points=max_points,
        confidence_percentile=confidence_percentile, consistency_relative=consistency_relative,
        min_consistent_views=min_consistent_views)
    validate_settings(len(paths), **settings)
    if capture_sha256 is not None and (not isinstance(capture_sha256, str) or not _SHA.fullmatch(capture_sha256)):
        raise ValueError('Invalid shared capture digest.')
    out = Path(out).absolute()
    if out.is_symlink() or (out.exists() and any(out.iterdir())):
        raise ValueError('Use a new or empty output directory.')
    raw, rasters, digests, preparations, sources, plans = _prepare_inputs(paths, preparations, sources, process_res)
    expected = _expected_rasters(rasters, plans)
    prediction, metadata = _predict(rasters, source_dir=source_dir, model_dir=model_dir, model=model,
                                    device=device, process_res=process_res)
    depth, conf, rgb, poses, intrinsics, sky = validate_prediction(prediction, expected)
    cloud, colours, counts, support, consistency = consistent_preview(depth, conf, rgb, poses, intrinsics, sky,
        max_points=max_points, confidence_percentile=confidence_percentile,
        consistency_relative=consistency_relative, min_consistent_views=min_consistent_views)
    def unchanged():
        for path, digest in zip(paths, digests):
            if hashlib.sha256(_bounded_bytes(path, MAX_FRAME_BYTES)).hexdigest() != digest:
                raise ValueError('Prepared input changed during inference or output publication.')
        preflight(source_dir, model_dir, model)
    unchanged()
    out.mkdir(parents=True, exist_ok=True)
    inputs = out / 'da3-inputs'; inputs.mkdir(exist_ok=False)
    frames_dir = out / 'da3-frames'; frames_dir.mkdir(exist_ok=False)
    flip = np.diag([1., -1., -1., 1.])
    cameras, ledger_frames, evidence_cameras = [], [], []
    for i, (path, image_bytes, digest, prep, plan, pose, k) in enumerate(zip(paths, raw, digests, preparations, plans, poses, intrinsics)):
        prepared = inputs / path.name
        with prepared.open('xb') as stream: stream.write(image_bytes)
        target = frames_dir / f'view_{i:04d}.png'; Image.fromarray(rgb[i]).save(target)
        width, height = plan['model_size']; pw, ph = plan['input_size']
        camera = {'model': 'PINHOLE', 'params': [float(k[0,0]), float(k[1,1]), float(k[0,2]), float(k[1,2])], 'pixelConvention': 'integer-centres'}
        cameras.append({'image': path.name, 'imageSha256': digest, 'width': width, 'height': height,
                        'preparedWidth': pw, 'preparedHeight': ph, 'preparedToCameraPixelCenter': plan['preparedToModelPixelCenter'],
                        'camera': camera, 'cam_from_world': pose.tolist()})
        homogeneous = np.eye(4); homogeneous[:3] = pose
        ledger_pose = (homogeneous @ flip)[:3].tolist()
        evidence_cameras.append({'view': i, 'image': path.name, 'camera_to_world_y_up': (flip @ np.linalg.inv(homogeneous) @ flip).tolist(),
                                 'intrinsics_opencv': k.tolist()})
        image = camera_frames.file_record(out.parent, target, width=width, height=height)
        source_transform = prep.get('sourceToFramePixelCenter', prep.get('preparation', {}).get('sourceToPreparedPixelCenter'))
        full_transform = (np.asarray(plan['preparedToModelPixelCenter']) @ np.asarray(source_transform)).tolist() if source_transform is not None else None
        timestamp = prep.get('timestamp')
        if timestamp is None and prep.get('pts') is not None and prep.get('timeBase') is not None:
            timestamp = {'pts': prep['pts'], 'timeBase': prep['timeBase']}
        source_index = prep['sourceIndex']
        ledger_frames.append({'frame_id': camera_frames.frame_id(sources[source_index]['sha256'], image['sha256'], camera, ledger_pose),
            'image': image, 'preparedImage': camera_frames.file_record(out.parent, prepared, width=pw, height=ph),
            'origin': {'sourceIndex': source_index, 'sourceWidth': prep.get('sourceWidth'), 'sourceHeight': prep.get('sourceHeight'),
                       'exifOrientation': prep.get('exifOrientation'), 'sourceToFramePixelCenter': full_transform},
            'timestamp': timestamp, 'camera': camera, 'cam_from_world': ledger_pose,
            'preprocessing': {'sourceToModelPixelCenter': full_transform, 'preparedToModelPixelCenter': plan['preparedToModelPixelCenter'],
                'reason': 'Pinned OpenCV pixel-centre resize and batch centre crop; actual returned RGB checked against ordered inputs.',
                'raster': 'Model-input RGB recovered by upstream normalization inverse; at most one intensity rounding step.'}})
        evidence_cameras[-1]['frame_id'] = ledger_frames[-1]['frame_id']
    visual = write_point_cloud(out/'reconstruction.ply', cloud, colours, coordinate_frame='right-handed-y-up', max_points=max_points)
    with (out/'depth-predictions.npz').open('xb') as stream:
        np.savez_compressed(stream, depth=depth, confidence=conf, rgb=rgb, extrinsics=poses, intrinsics=intrinsics,
                            sky=sky, supporting_views=support)
    arrays = camera_frames.file_record(out.parent, out/'depth-predictions.npz')
    evidence = {'schema': 'brainsnn.reconstruction.v1', 'pipeline': PIPELINE, **metadata,
        'sources': sources, 'capture': {'images': len(paths), 'registered_images': len(paths), 'frames': preparations},
        'preview_points': len(cloud), 'view_counts': counts, 'consistency': consistency,
        'coordinate_frame': 'right-handed-y-up', 'source_coordinate_frame': 'OpenCV; x right, y down, z forward',
        'scale_basis': 'arbitrary model gauge; no independent metric calibration', 'metric_verified': False,
        'physics_ready': False, 'policy_executed': False, 'cameras': evidence_cameras,
        'depth_predictions': arrays, 'cloud': {**camera_frames.file_record(out.parent, out/'reconstruction.ply'),
            'point_count': len(cloud)}, 'preprocessing': plans, 'settings': settings,
        'warnings': ['Learned depth and cameras remain estimates; internal agreement is not measured accuracy.',
                     'Dense coverage does not establish hidden surfaces, collision clearance or survey precision.']}
    _write_json(out/'reconstruction.json', evidence)
    comparison = {'schema': 'brainsnn.comparison-cameras.v1', 'coordinateFrame': 'da3-opencv-arbitrary',
                  'metricVerified': False, 'frames': cameras}
    if capture_sha256 is not None: comparison['captureSha256'] = capture_sha256
    _write_json(out/'cameras.json', comparison)
    camera_frames.write(out.parent, {'schema': camera_frames.SCHEMA, 'sources': sources,
        'reconstruction': camera_frames.file_record(out.parent, out/'reconstruction.json'),
        'clouds': [camera_frames.file_record(out.parent, out/'reconstruction.ply', coordinate_frame='right-handed-y-up')],
        'frames': ledger_frames, 'metric_verified': False}, output_path=out/'camera-frames.json')
    unchanged()
    _write_json(out/'manifest.json', {'artifacts': [visual, *[{'name': name, 'kind': 'evidence'}
        for name in ('reconstruction.json', 'camera-frames.json', 'cameras.json', 'depth-predictions.npz')]]})
    return evidence


def run(request, *, source_dir=None, model_dir=None, model='small', device='cpu', process_res=252):
    from robotics.world_worker.sparse_colmap import prepare_photo, extract_video
    items = request.get('inputs', [])
    photos = 2 <= len(items) <= MAX_VIEWS and all(item.get('kind') == 'image' for item in items)
    video = len(items) == 1 and items[0].get('kind') == 'video'
    if request.get('schema') != 'brainsnn.adapter.v1' or not (photos or video):
        raise ValueError('Use 2–12 overlapping photographs or one walkthrough video.')
    source_dir = source_dir or os.environ.get('WORLD_DA3_SOURCE_DIR')
    model_dir = model_dir or os.environ.get('WORLD_DA3_MODEL_DIR')
    if not source_dir or not model_dir:
        raise RuntimeError('Install and configure the pinned local DA3 source and checkpoint before enabling this adapter.')
    preflight(source_dir, model_dir, model)
    out = Path(request['output_dir']).absolute()
    images = out.parent/'da3-prepared'; images.mkdir(parents=True, exist_ok=False)
    sources, preparations, source_paths = [], [], []
    for item in items:
        path = Path(item['path'])
        byte_limit = 64*1024**2 if item['kind'] == 'image' else 2*1024**3
        if not path.is_absolute() or path.is_symlink() or not path.is_file() or not 0 < path.stat().st_size <= byte_limit:
            raise ValueError('Use bounded regular local input files.')
        sources.append({'name': item['name'], 'kind': item['kind'], 'sha256': file_hash(path)}); source_paths.append(path)
    if video:
        preparations = extract_video(source_paths[0], images, max_images=MAX_VIEWS)['frames']
    else:
        for i, path in enumerate(source_paths):
            target = images/f'image_{i:04d}.jpg'
            prep = prepare_photo(path, target, with_evidence=True)
            preparations.append({'image': target.name, 'sourceIndex': i, 'sourceSha256': prep['sourceSha256'],
                'sourceWidth': prep['sourceWidth'], 'sourceHeight': prep['sourceHeight'], 'exifOrientation': prep['exifOrientation'],
                'sourceToFramePixelCenter': prep['sourceToPreparedPixelCenter'], 'timestamp': None, 'preparation': prep})
    result = run_prepared([images/row['image'] for row in preparations], out, source_dir=source_dir, model_dir=model_dir,
        model=model, device=device, process_res=process_res, preparations=preparations, sources=sources)
    try:
        if any(file_hash(path) != source['sha256'] for path, source in zip(source_paths, sources)):
            raise ValueError('Original source changed while reconstructing; output was not published.')
    except Exception:
        (out/'manifest.json').unlink(missing_ok=True)
        raise
    return result


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--input-manifest', required=True, type=Path)
    parser.add_argument('--source-dir', type=Path); parser.add_argument('--model-dir', type=Path)
    parser.add_argument('--model', choices=MODELS, default='small')
    parser.add_argument('--device', choices=('cpu', 'cuda'), default='cpu')
    parser.add_argument('--process-res', type=int, default=252)
    args = parser.parse_args(argv)
    raw = _bounded_bytes(args.input_manifest, 65536)
    result = run(_json(raw), source_dir=args.source_dir, model_dir=args.model_dir,
                 model=args.model, device=args.device, process_res=args.process_res)
    try:
        if _bounded_bytes(args.input_manifest, 65536) != raw:
            raise ValueError('Adapter request changed during execution.')
    except Exception:
        (Path(_json(raw)['output_dir'])/'manifest.json').unlink(missing_ok=True)
        raise
    print(json.dumps({'pipeline': PIPELINE, 'inferenceExecuted': result['inference_executed'], 'preview_points': result['preview_points']}))


if __name__ == '__main__':
    main()
