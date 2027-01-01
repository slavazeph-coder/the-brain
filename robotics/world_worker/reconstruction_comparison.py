"""Offline, same-frame COLMAP / VGGT comparison, separate from production workers.

Prepare once, mark the physical references before inspecting results, then run
each engine in a fresh bounded process. Camera-landmark checks do not validate
the dense cloud, compiled BIM, collision geometry or physical robot execution.
"""
from __future__ import annotations

import argparse
import datetime as dt
from fractions import Fraction
from functools import lru_cache
import hashlib
import json
import math
import os
from pathlib import Path
import platform
import re
import shutil
import signal
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[2]
FRAME_SCHEMA = 'brainsnn.comparison-frames.v1'
RUN_SCHEMA = 'brainsnn.comparison-run.v1'
CAMERA_SCHEMA = 'brainsnn.comparison-cameras.v1'
ENGINES = ('colmap', 'vggt', 'vggt-ba')
SUPPORTED_ENGINES = (*ENGINES, 'metrictrail', 'depth-anything-3', 'slamer-v2')
MAX_FRAMES = 60
MAX_FRAME_BYTES = 8 * 1024 ** 2
MAX_JSON_BYTES = 4 * 1024 ** 2
MAX_LOG_BYTES = 16 * 1024 ** 2
MAX_SOURCE_BYTES = 2 * 1024 ** 3
MAX_DECODED_FRAMES = 36_000
_SHA = re.compile(r'^[a-f0-9]{64}$')
_FRAME = re.compile(r'^frame_\d{4}\.jpg$')


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False, ensure_ascii=False).encode('utf-8')


def sha(path):
    digest = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for part in iter(lambda: stream.read(1024 ** 2), b''):
            digest.update(part)
    return digest.hexdigest()


def read_json(path, limit=MAX_JSON_BYTES):
    path = Path(path)
    if path.is_symlink() or not path.is_file() or path.stat().st_size > limit:
        raise ValueError('Expected a bounded regular JSON file.')
    def reject(value):
        raise ValueError(f'Non-finite JSON value: {value}')
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                raise ValueError('Duplicate JSON keys are not permitted.')
            result[key] = value
        return result
    return json.loads(path.read_text(encoding='utf-8'), parse_constant=reject, object_pairs_hook=pairs)


def write_json(path, value):
    data = json.dumps(value, indent=2, allow_nan=False, ensure_ascii=False) + '\n'
    if len(data.encode('utf-8')) > MAX_JSON_BYTES:
        raise ValueError('Result exceeds its JSON size budget.')
    Path(path).write_text(data, encoding='utf-8')


def regular_source(path, limit=MAX_SOURCE_BYTES):
    path = Path(path)
    if path.is_symlink() or not path.is_file() or not 1 <= path.stat().st_size <= limit:
        raise ValueError('Use a nonempty regular local source file within its byte budget.')
    return path.resolve()


def source_record(path, kind):
    return {'name': path.name, 'sha256': sha(path), 'bytes': path.stat().st_size, 'kind': kind}


def sample_indices(count, requested):
    if type(count) is not int or type(requested) is not int or not 3 <= requested <= MAX_FRAMES or count < 3:
        raise ValueError('Use 3 to 60 frames and a capture containing at least three frames.')
    chosen = min(count, requested)
    return [round(index * (count - 1) / (chosen - 1)) for index in range(chosen)]


def frame_record(path, **extra):
    from PIL import Image
    with Image.open(path) as image:
        width, height = image.size
    return {'image': path.name, 'sha256': sha(path), 'bytes': path.stat().st_size,
            'width': width, 'height': height, **extra}


def _decode_video(source, wanted=None, target=None):
    """Decode in filming order and orient the raster before resizing."""
    from .raster_orientation import frame_orientation, upright
    import av
    from PIL import Image
    count, records, durations, first_pts = 0, [], [], None
    with av.open(str(source), mode='r', options={'protocol_whitelist': 'file,pipe',
                                               'enable_drefs': '0', 'use_absolute_path': '0'}) as container:
        streams = [stream for stream in container.streams if stream.type == 'video']
        if len(streams) != 1:
            raise ValueError('Use a video containing one video stream.')
        stream = streams[0]
        if container.duration is not None and container.duration / av.time_base > 301:
            raise ValueError('Comparison video must be at most five minutes.')
        stream.thread_type = 'SLICE'
        stream.codec_context.thread_count = 2
        for frame in container.decode(stream):
            if count >= MAX_DECODED_FRAMES or frame.width * frame.height > 24_000_000:
                raise ValueError('Video exceeds the decoded-frame or raster budget.')
            if min(frame.width, frame.height) < 256:
                raise ValueError('Use video rasters at least 256 pixels on each side.')
            stamp = float(frame.pts * frame.time_base) if frame.pts is not None and frame.time_base is not None else None
            if stamp is not None:
                first_pts = stamp if first_pts is None else first_pts
                if abs(stamp - first_pts) > 301:
                    raise ValueError('Comparison video must be at most five minutes.')
                durations.append(stamp)
            if wanted is not None and count in wanted:
                image = Image.fromarray(frame.to_ndarray(format='rgb24'))
                source_width, source_height = image.size
                orientation = frame_orientation(frame)
                image = upright(image, orientation)
                image.thumbnail((1280, 1280))
                name = target / f'frame_{len(records):04d}.jpg'
                image.save(name, 'JPEG', quality=92)
                from .sparse_colmap import photo_pixel_transform
                records.append(frame_record(name, sourceIndex=0, sourceFrameIndex=count,
                    pts=frame.pts, timeBase=([frame.time_base.numerator, frame.time_base.denominator]
                                           if frame.time_base is not None else None),
                    sourceWidth=source_width, sourceHeight=source_height, displayOrientation=orientation,
                    sourceToFramePixelCenter=photo_pixel_transform(source_width, source_height, orientation, image.width, image.height)))
            count += 1
    return count, records, {'decodedFrames': count, 'timestampRangeSeconds':
        [min(durations), max(durations)] if durations else None,
        'displayRotation': 'Applied once before resize using the decoded frame display matrix; absent metadata uses stored orientation.',
        'decoder': f'PyAV {av.__version__}'}


def prepare(*, out, frames=32, video=None, photos=None, field_record_sha256=None, photo_inputs=None, video_name=None):
    # The worker stores uploads under opaque IDs. Preserve its explicit order
    # and original display names without copying or renaming source bytes.
    if sum(value is not None for value in (video, photos, photo_inputs)) != 1:
        raise ValueError('Choose exactly one video, photo directory or ordered photo input list.')
    if photo_inputs is not None and not 3 <= len(photo_inputs) <= MAX_FRAMES:
        raise ValueError('Supply 3 to 60 ordered photo inputs.')
    if type(frames) is not int or not 3 <= frames <= MAX_FRAMES:
        raise ValueError('Use 3 to 60 frames.')
    out = Path(out)
    out.mkdir(parents=True, exist_ok=False)
    images = out / 'frames'; images.mkdir()
    started = time.monotonic()
    try:
        if video is not None:
            source = regular_source(video)
            # Only self-contained movie formats; reject playlist/network inputs.
            from .sparse_colmap import video_input_options
            video_input_options(source)
            sources = [source_record(source, 'video')]
            if video_name is not None:
                sources[0]['name'] = video_name
            count, _, _ = _decode_video(source)
            selected = sample_indices(count, frames)
            count_again, rows, detail = _decode_video(source, set(selected), images)
            if count_again != count or len(rows) != len(selected) or sha(source) != sources[0]['sha256']:
                raise ValueError('Video changed or decoded differently during preparation.')
            detail['selection'] = 'Uniform indices over all decoded frames; no engine-dependent selection.'
        else:
            if photo_inputs is None:
                directory = Path(photos)
                if directory.is_symlink() or not directory.is_dir():
                    raise ValueError('Use a regular local photo directory.')
                candidates = sorted(p for p in directory.iterdir() if p.suffix.lower() in ('.jpg', '.jpeg', '.png', '.webp'))
            else:
                candidates = [path for path, _name in photo_inputs]
            if len(candidates) > 10_000:
                raise ValueError('Photo directory exceeds 10,000 candidates.')
            selected = sample_indices(len(candidates), frames)
            sources, rows = [], []
            from .sparse_colmap import prepare_photo
            for index in selected:
                source = regular_source(candidates[index], 64 * 1024 ** 2)
                entry = source_record(source, 'image'); sources.append(entry)
                if photo_inputs is not None:
                    entry['name'] = photo_inputs[index][1]
                target = images / f'frame_{len(rows):04d}.jpg'
                info = prepare_photo(source, target, with_evidence=True)
                if info['sourceSha256'] != entry['sha256'] or sha(source) != entry['sha256']:
                    raise ValueError('Photo changed during preparation.')
                rows.append(frame_record(target, sourceIndex=len(sources)-1, sourceFrameIndex=index,
                    pts=None, timeBase=None, sourceWidth=info['sourceWidth'], sourceHeight=info['sourceHeight'],
                    exifOrientation=info['exifOrientation'], sourceToFramePixelCenter=info['sourceToPreparedPixelCenter']))
            detail = {'selection': ('Uniform indices in lexicographic filename order; no engine-dependent selection.'
                                    if photo_inputs is None else 'Uniform indices in the original upload order.'),
                      'candidatePhotos': len(candidates)}
        receipt = {'schema': FRAME_SCHEMA, 'createdAt': dt.datetime.now(dt.timezone.utc).isoformat(),
            'sources': sources, 'frames': rows,
            'preparation': {'requestedFrames': frames, 'selectedFrames': len(rows),
                            'elapsedSeconds': time.monotonic() - started, **detail},
            'metricVerified': False, 'captureProvenance': 'Local input file hashes; ownership and physical capture are not independently attested.'}
        if field_record_sha256 is not None:
            if video is None or not isinstance(field_record_sha256, str) or not _SHA.fullmatch(field_record_sha256):
                raise ValueError('A field record requires a video and a valid SHA-256.')
            receipt['preparation']['doorwayFieldRecordSha256'] = field_record_sha256
        receipt['captureSha256'] = hashlib.sha256(canonical(receipt)).hexdigest()
        write_json(out / 'capture.json', receipt)
        write_json(out / 'annotations.template.json', {'schema': 'brainsnn.comparison-annotations.v1',
            'captureSha256': receipt['captureSha256'], 'referenceBasis': 'physical-readings',
            'landmarks': [], 'spans': [], 'floorLandmarks': []})
        template = ROOT / 'scripts/world-demo/benchmark/comparison_annotator.html'
        if template.is_file():
            shutil.copyfile(template, out / 'annotate.html')
        return receipt
    except Exception as error:
        write_json(out / 'preparation-failure.json', {'status': 'failed', 'error': str(error)[:2000]})
        raise


def validate_capture(case):
    from PIL import Image
    case = Path(case).resolve()
    receipt = read_json(case / 'capture.json')
    if not isinstance(receipt, dict) or receipt.get('schema') != FRAME_SCHEMA:
        raise ValueError('Unknown shared-frame receipt schema.')
    digest = receipt.get('captureSha256')
    if not isinstance(digest, str) or not _SHA.fullmatch(digest) or digest != hashlib.sha256(
            canonical({k: v for k, v in receipt.items() if k != 'captureSha256'})).hexdigest():
        raise ValueError('Shared-frame receipt hash does not match.')
    rows = receipt.get('frames')
    if not isinstance(rows, list) or not 3 <= len(rows) <= MAX_FRAMES:
        raise ValueError('Shared-frame receipt requires 3 to 60 frames.')
    preparation = receipt.get('preparation')
    sources = receipt.get('sources')
    if receipt.get('metricVerified') is not False or not isinstance(preparation, dict) \
            or isinstance(preparation.get('elapsedSeconds'), bool) \
            or not isinstance(preparation.get('elapsedSeconds'), (int, float)) \
            or not math.isfinite(preparation['elapsedSeconds']) or not 0 <= preparation['elapsedSeconds'] <= 86_400 \
            or type(preparation.get('selectedFrames')) is not int or preparation['selectedFrames'] != len(rows) \
            or type(preparation.get('requestedFrames')) is not int or not len(rows) <= preparation['requestedFrames'] <= MAX_FRAMES:
        raise ValueError('Invalid shared-frame preparation receipt or unverified metric flag.')
    if not isinstance(sources, list) or not 1 <= len(sources) <= MAX_FRAMES:
        raise ValueError('Shared capture needs bounded original-source provenance.')
    for source in sources:
        if not isinstance(source, dict) or source.get('kind') not in ('image', 'video') \
                or not isinstance(source.get('name'), str) or not 1 <= len(source['name']) <= 255 \
                or Path(source['name']).name != source['name'] \
                or not isinstance(source.get('sha256'), str) or not _SHA.fullmatch(source['sha256']) \
                or type(source.get('bytes')) is not int or not 1 <= source['bytes'] <= MAX_SOURCE_BYTES:
            raise ValueError('Invalid original-source provenance.')
    names = set()
    for row in rows:
        name = row.get('image') if isinstance(row, dict) else None
        if not isinstance(name, str) or not _FRAME.fullmatch(name) or name in names:
            raise ValueError('Frame names must be unique canonical basenames.')
        names.add(name)
        if type(row.get('sourceIndex')) is not int or not 0 <= row['sourceIndex'] < len(sources) \
                or type(row.get('sourceFrameIndex')) is not int or row['sourceFrameIndex'] < 0:
            raise ValueError('Shared frame has invalid original-source association.')
        path = case / 'frames' / name
        if path.parent.is_symlink() or path.is_symlink() or not path.is_file() or not 1 <= path.stat().st_size <= MAX_FRAME_BYTES \
                or type(row.get('bytes')) is not int or path.stat().st_size != row['bytes'] or sha(path) != row.get('sha256'):
            raise ValueError('A shared frame is missing, modified or outside its byte budget.')
        with Image.open(path) as image:
            if image.format != 'JPEG' or list(image.size) != [row.get('width'), row.get('height')] \
                    or any(type(row.get(k)) is not int for k in ('width', 'height')) \
                    or min(image.size) < 256 or max(image.size) > 1280:
                raise ValueError('Shared JPEG raster does not match its receipt.')
            image.verify()
    actual = {p.name for p in (case / 'frames').iterdir()}
    if actual != names:
        raise ValueError('Shared frame directory contains unrecorded files.')
    if len(sources) == 1 and sources[0]['kind'] == 'video':
        indices = [row['sourceFrameIndex'] for row in rows]
        if any(first >= second for first, second in zip(indices, indices[1:])):
            raise ValueError('Shared video frames must be in strictly increasing decoded frame order.')
    return receipt


def run_colmap(images, out):
    """The existing pinned CPU/SIFT baseline, on the already prepared shared JPEGs."""
    import numpy as np
    import pycolmap
    from . import sparse_colmap
    from .geometry import write_point_cloud
    if pycolmap.__version__ != sparse_colmap.PYCOLMAP_VERSION:
        raise RuntimeError(f'Install pycolmap=={sparse_colmap.PYCOLMAP_VERSION}.')
    started = time.monotonic()
    workspace = out / 'native'; workspace.mkdir()
    database = workspace / 'database.db'
    extraction = pycolmap.FeatureExtractionOptions({'num_threads': 2, 'max_image_size': 1280,
                                                    'sift': {'max_num_features': 4096}})
    pycolmap.extract_features(database, images, camera_mode=pycolmap.CameraMode.AUTO,
        reader_options={'camera_model': 'SIMPLE_RADIAL'}, extraction_options=extraction, device=pycolmap.Device.cpu)
    extracted = time.monotonic()
    matching = pycolmap.FeatureMatchingOptions({'num_threads': 2})
    pycolmap.match_exhaustive(database, matching_options=matching, device=pycolmap.Device.cpu)
    matched = time.monotonic()
    count = len(list(images.glob('*.jpg')))
    models, index, model, attempts = sparse_colmap.map_frames(database, images, workspace, count)
    mapped = time.monotonic()
    if model.num_reg_images() < 3 or model.num_points3D() < 30:
        raise ValueError('COLMAP reconstructed fewer than three cameras or 30 points.')
    # Prepared video frames retain filming order. Unordered photos cannot support
    # the consecutive-turn check. Keep the current production fold detector.
    capture = read_json(images.parent / 'capture.json')
    consistency = {'status': 'not-checked', 'reason': 'Unordered photographs have no filming order.'}
    if len(capture['sources']) == 1 and capture['sources'][0]['kind'] == 'video':
        opened = pycolmap.Database.open(str(database))
        try:
            consistency = sparse_colmap.fold_check(*sparse_colmap.consecutive_turns(
                opened, model, [row['image'] for row in capture['frames']]))
        finally:
            opened.close()
    model.extract_colors_for_all_images(images, num_threads=2)
    rows = []
    for image_id in sorted(model.reg_image_ids()):
        image = model.image(image_id); camera = model.camera(image.camera_id)
        rows.append({'image': image.name, 'width': camera.width, 'height': camera.height,
            'camera': {'model': camera.model_name, 'params': camera.params.tolist(), 'pixelConvention': 'colmap-half-pixel'},
            'cam_from_world': image.cam_from_world().matrix().tolist()})
    points = sorted(model.points3D.items())
    stride = max(1, math.ceil(len(points) / 100_000))
    selected = [point for _, point in points[::stride]]
    visual = write_point_cloud(out / 'points.ply', np.asarray([p.xyz for p in selected]),
                               np.asarray([p.color for p in selected]), coordinate_frame='colmap')
    write_json(out / 'cameras.json', {'schema': CAMERA_SCHEMA, 'coordinateFrame': 'colmap-arbitrary',
        'metricVerified': False, 'frames': rows})
    visual['sha256'] = sha(out / 'points.ply')
    return {'engine': 'colmap', 'method': 'Pinned existing CPU SIFT / exhaustive matching / incremental mapping baseline',
        'device': {'type': 'cpu', 'threads': 2, 'processor': platform.processor()},
        'dependencies': {'pycolmap': pycolmap.__version__, 'numpy': np.__version__},
        'stagesSeconds': {'featureExtraction': extracted-started, 'matching': matched-extracted,
                         'mapping': mapped-matched, 'artifactExport': time.monotonic()-mapped},
        'registeredFrames': len(rows), 'inputFrames': count, 'registrationFraction': len(rows)/count,
        'modelsFound': len(models), 'selectedModel': index, 'mappingAttempts': attempts,
        'captureConsistency': consistency,
        'points': model.num_points3D(), 'preview': visual,
        'internalMeanReprojectionErrorPixels': model.compute_mean_reprojection_error(),
        'gpuMemory': None, 'metricVerified': False}


def _deny_network(event, _args):
    if event in ('socket.connect', 'socket.getaddrinfo'):
        raise RuntimeError('Comparison engine execution is offline; prepare dependencies separately.')


def hardware_record():
    cpu = platform.processor()
    if not cpu and sys.platform.startswith('linux'):
        try:
            cpu = next((line.split(':', 1)[1].strip() for line in Path('/proc/cpuinfo').read_text().splitlines()
                        if line.startswith('model name')), '')
        except OSError:
            pass
    gpu = None
    executable = shutil.which('nvidia-smi')
    if executable:
        try:
            result = subprocess.run([executable, '--query-gpu=name,memory.total,driver_version',
                                     '--format=csv,noheader,nounits'], capture_output=True, text=True, timeout=10, check=True)
            gpu = result.stdout[:4096].strip()
        except (OSError, subprocess.SubprocessError):
            pass
    return {'platform': platform.platform(), 'machine': platform.machine(), 'python': platform.python_version(),
            'cpu': cpu, 'logicalCpuCount': os.cpu_count(), 'nvidiaNameMemoryMiBDriver': gpu,
            'gpuMemoryMeasurement': 'Per-engine CUDA allocator peaks are in the actual engine result; nvidia-smi lists host devices only.'}


def learned_turn_check(case, receipt, cameras):
    """Screen rotation disagreements on original prepared images, with the COLMAP decision policy."""
    from . import comparison_measurements as measures, lingbot_map_stream as stream, sparse_colmap
    import numpy as np
    from PIL import Image
    if len(receipt['sources']) != 1 or receipt['sources'][0]['kind'] != 'video':
        return {'status': 'not-checked', 'reason': 'Film order requires an original video.'}
    try:
        import cv2
    except ImportError:
        return {'status': 'not-checked', 'reason': 'OpenCV is unavailable.'}
    frames = {row['image']: row for row in receipt['frames']}
    views = measures._cameras(cameras, frames)
    names = [name for name in frames if name in views]
    records = []
    for name in names:
        view = views[name]
        camera = view['calibration']
        if camera['model'] != 'PINHOLE':
            return {'status': 'not-checked', 'reason': 'Learned turn check requires pinhole cameras.'}
        fx, fy, cx, cy = camera['params']
        offset = .5 if camera['pixelConvention'] == 'colmap-half-pixel' else 0.
        k = view['inverseTransform'] @ [[fx, 0, cx-offset], [0, fy, cy-offset], [0, 0, 1]]
        if abs(k[0, 1]) > 1e-7 or abs(k[1, 0]) > 1e-7 or min(k[0, 0], k[1, 1]) <= 0:
            return {'status': 'not-checked', 'reason': 'Unsupported prepared-image calibration.'}
        records.append({'K': k, 'camera_to_world': view['pose'][:, :3].T})

    @lru_cache(maxsize=4)
    def raster(index):
        with Image.open(Path(case) / 'frames' / names[index]) as image:
            return np.asarray(image.convert('RGB'))

    skipped = {}

    def check_pair(first, second):
        a, b = stream.matches(raster(first), raster(second))
        observed, detail = stream.two_view_turn(a, b, records[first]['K'], records[second]['K'])
        if observed is None:
            if second == first + 1:  # Bridge checks are additional evidence, outside the main denominator.
                skipped[detail] = skipped.get(detail, 0) + 1
            return None
        expected = stream.relative_turn(records[first], records[second])
        return {'from': names[first], 'to': names[second], 'matches': detail,
                'disagreementDegrees': round(stream.angle_between(observed, expected), 2)}

    try:
        turns, unchecked = sparse_colmap.neighboring_turn_evidence(len(names), check_pair)
    except cv2.error as exc:
        return {'status': 'not-checked', 'reason': 'OpenCV turn estimation failed: ' + str(exc)[:240]}
    outcome = sparse_colmap.fold_check(turns, unchecked)
    # Keep the comparison report's existing summary field and its distinct observation method.
    ordered = sorted(turn['disagreementDegrees'] for turn in turns)
    return {**outcome, 'method': 'model turn against two-view turn from SIFT matches, consecutive registered frames',
            'skippedReasons': skipped, 'medianDisagreementDegrees': ordered[len(ordered) // 2] if ordered else None}


def pose_coverage(receipt, cameras):
    frames = receipt['frames']
    registered = {row['image'] for row in cameras['frames']}
    missing = [row['image'] for row in frames if row['image'] not in registered]
    coverage = {'selected': len(frames), 'withPose': len(registered), 'fraction': len(registered) / len(frames),
                'missing': missing, 'longestMissingIntervalSeconds': None, 'longestPoseGapSeconds': None}
    # Directory-stream FPS is nominal. Measure gaps only on the original video's decoded PTS.
    if len(receipt['sources']) != 1 or receipt['sources'][0]['kind'] != 'video':
        return coverage
    times = []
    for row in frames:
        pts, base = row.get('pts'), row.get('timeBase')
        if (type(pts) is not int or abs(pts) >= 2**63 or not isinstance(base, list) or len(base) != 2
                or any(type(v) is not int or not 0 < v < 2**31 for v in base)):
            return coverage
        stamp = pts * Fraction(*base)
        if times and stamp <= times[-1]:
            return coverage
        times.append(stamp)
    # Bracket a run of missing selected frames by the nearest available poses,
    # clipping to the first/last selected timestamp at either end of the clip.
    longest, left = 0, 0
    for i, row in enumerate(frames):
        if row['image'] in registered:
            if i and frames[i - 1]['image'] not in registered:
                longest = max(longest, times[i] - times[left])
            left = i
    if frames[-1]['image'] not in registered:
        longest = max(longest, times[-1] - times[left])
    coverage['longestMissingIntervalSeconds'] = float(longest)
    # Sparse selection itself can leave a long gap, even if every selected frame has a pose.
    boundaries = [times[0], *(t for t, row in zip(times, frames) if row['image'] in registered), times[-1]]
    coverage['longestPoseGapSeconds'] = float(max(b - a for a, b in zip(boundaries, boundaries[1:])))
    return coverage


def engine_main(args):
    receipt = validate_capture(args.case)
    out = Path(args.out).resolve()
    sys.addaudithook(_deny_network)
    started = time.monotonic()
    if args.engine == 'colmap':
        detail = run_colmap(Path(args.case).resolve() / 'frames', out)
    elif args.engine == 'slamer-v2':
        from . import comparison_slamer
        detail = comparison_slamer.run(args.case, out, receipt, intrinsics=args.slamer_intrinsics,
                                       estimate_focal=args.slamer_estimate_focal,
                                       holdout=getattr(args, 'checked_view', None))
    elif args.engine == 'metrictrail':
        from . import comparison_metrictrail
        detail = comparison_metrictrail.run(Path(args.case).resolve(), out, receipt,
                                            args.metrictrail_install, args.evaluation_only)
    elif args.engine == 'depth-anything-3':
        from . import comparison_da3
        detail = comparison_da3.run(Path(args.case).resolve(), out, receipt,
            source_dir=args.da3_source, model_dir=args.da3_model_dir, model=args.da3_model,
            device=args.da3_device, process_res=args.da3_process_res)
    else:
        from . import comparison_vggt
        if args.vggt_source is None or args.vggt_checkpoint is None:
            raise RuntimeError('VGGT needs --vggt-source and --vggt-checkpoint; no downloads are performed.')
        detail = comparison_vggt.run(Path(args.case).resolve() / 'frames', out,
            Path(args.vggt_source).resolve(), Path(args.vggt_checkpoint).resolve(), use_ba=args.engine == 'vggt-ba')
    if validate_capture(args.case)['captureSha256'] != receipt['captureSha256']:
        raise ValueError('Shared capture changed during inference.')
    cameras = read_json(out / 'cameras.json')
    if cameras.get('schema') != CAMERA_SCHEMA:
        raise ValueError('Engine did not produce comparison camera evidence.')
    valid_names = {row['image'] for row in receipt['frames']}
    rows = cameras.get('frames', [])
    if not rows or len(rows) != len({r['image'] for r in rows}) or any(r['image'] not in valid_names for r in rows):
        raise ValueError('Engine camera identities do not match shared frames.')
    if args.engine != 'colmap':
        detail['captureConsistency'] = learned_turn_check(args.case, receipt, cameras)
    detail['poseCoverage'] = pose_coverage(receipt, cameras)
    try:
        import resource
        peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        peak_rss = int(peak if sys.platform == 'darwin' else peak*1024)
    except ImportError:
        peak_rss = None
    write_json(out / 'engine-result.json', {'schema': 'brainsnn.comparison-engine.v1',
        'captureSha256': receipt['captureSha256'], 'engine': args.engine, 'status': 'completed',
        'elapsedSecondsInsideEngine': time.monotonic()-started, 'peakProcessRssBytes': peak_rss,
        'peakProcessRssScope': 'Process high-water RSS including native allocations; excludes other processes.',
        'cameras': {'name': 'cameras.json', 'sha256': sha(out / 'cameras.json')}, 'detail': detail})


def bounded_process(command, log_path, *, timeout, env=None):
    """Timeout/log caps include child processes. Completed logs remain local evidence."""
    started, status, code = time.monotonic(), None, None
    with Path(log_path).open('wb') as log:
        process = subprocess.Popen(command, cwd=ROOT, env=env, stdout=log, stderr=subprocess.STDOUT,
                                   start_new_session=(os.name == 'posix'))
        try:
            while True:
                code = process.poll()
                if time.monotonic()-started >= timeout:
                    status = 'timeout'; break
                if Path(log_path).stat().st_size > MAX_LOG_BYTES:
                    status = 'log-limit'; break
                if code is not None:
                    status = 'completed' if code == 0 else 'failed'; break
                time.sleep(.1)
        finally:
            if os.name == 'posix':
                # A parent can exit while a descendant continues in the dedicated
                # session. Reap the whole group even after a zero parent exit.
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
            elif process.poll() is None:
                process.kill()
            code = process.wait()
    if Path(log_path).stat().st_size > MAX_LOG_BYTES:
        with Path(log_path).open('r+b') as stream:
            stream.truncate(MAX_LOG_BYTES)
    return {'status': status, 'exitCode': code, 'coldWallSeconds': time.monotonic()-started,
            'timeoutSeconds': timeout, 'log': {'name': Path(log_path).name, 'sha256': sha(log_path)}}


def execute(*, case, out, engines=ENGINES, vggt_source=None, vggt_checkpoint=None, timeout=1800,
            python=sys.executable, annotations=None, metrictrail_install=None, evaluation_only=False,
            da3_source=None, da3_model_dir=None, da3_model='small', da3_device='cpu', da3_process_res=252,
            slamer_intrinsics=None, slamer_estimate_focal=False, checked_views=None):
    from . import comparison_measurements as measurements
    case = Path(case).resolve(); out = Path(out)
    receipt = validate_capture(case)
    engines = list(engines)
    if checked_views is not None and (engines != ['slamer-v2'] or slamer_estimate_focal
                                      or not isinstance(checked_views, list) or len(checked_views) != 3
                                      or len(set(checked_views)) != 3
                                      or not set(checked_views) <= {r['image'] for r in receipt['frames']}):
        raise ValueError('A checked run requires SLAMer alone and three distinct reserved frames.')
    if not engines or len(set(engines)) != len(engines) or any(e not in SUPPORTED_ENGINES for e in engines):
        raise ValueError('Choose unique engine names from ' + ', '.join(SUPPORTED_ENGINES) + '.')
    if isinstance(timeout, bool) or not isinstance(timeout, (int, float)) or not 1 <= timeout <= 7200:
        raise ValueError('Engine timeout must be 1 to 7200 seconds.')
    if 'slamer-v2' in engines and slamer_intrinsics is not None:
        from . import comparison_slamer
        if slamer_estimate_focal:
            raise ValueError('Choose estimated or operator-supplied focal length.')
        slamer_intrinsics, _ = comparison_slamer.camera_parameters(receipt['frames'][:1], slamer_intrinsics)
    if 'depth-anything-3' in engines:
        if da3_model not in ('small', 'base') or da3_device not in ('cpu', 'cuda'):
            raise ValueError('Choose a reviewed DA3 small/base model and an explicit cpu/cuda device.')
        if type(da3_process_res) is not int or not 112 <= da3_process_res <= 504 or da3_process_res % 14:
            raise ValueError('DA3 processing resolution must be a multiple of 14 between 112 and 504.')
    frozen = None
    if annotations is not None:
        frozen = read_json(annotations)
        measurements.validate_annotations(frozen, receipt)
    out.mkdir(parents=True, exist_ok=False)
    out = out.resolve()
    write_json(out / 'capture.json', receipt)
    if frozen is not None:
        write_json(out / 'annotations.json', frozen)
    report = {'schema': RUN_SCHEMA, 'captureSha256': receipt['captureSha256'],
        'createdAt': dt.datetime.now(dt.timezone.utc).isoformat(), 'requestedEngines': engines,
        'annotationsPredeclared': frozen is not None,
        'annotationSha256': hashlib.sha256(canonical(frozen)).hexdigest() if frozen is not None else None,
        'timingScope': 'Sequential fresh processes, one process-cold run per engine; includes process startup, checkpoint verification/load and export. OS file caches are not flushed. Preparation measured separately.',
        'hardware': hardware_record(),
        'preparationSeconds': receipt['preparation']['elapsedSeconds'], 'runs': [],
        'metricVerified': False, 'physicalRobotValidated': False, 'bimDimensionsValidated': False}
    if 'depth-anything-3' in engines:
        report['engineSettings'] = {'depth-anything-3': {
            'model': da3_model, 'device': da3_device, 'processRes': da3_process_res,
            'referenceCamerasUsed': False, 'heldOutReferencesUsedForInference': False}}
    if 'slamer-v2' in engines:
        report.setdefault('engineSettings', {})['slamer-v2'] = {
            'preparedPixelIntrinsics': slamer_intrinsics,
            'intrinsicsBasis': ('checked-training-split' if checked_views else
                                'multi-view-estimated' if slamer_estimate_focal else
                                'heuristic-long-side' if slamer_intrinsics is None else 'operator-supplied'),
            'scaleBasis': 'arbitrary-units', 'referenceCamerasUsed': False, 'heldOutReferencesUsedForInference': False}
        if checked_views:
            report['engineSettings']['slamer-v2']['reservedImages'] = checked_views
    write_json(out / 'run.json', report)
    env = {**os.environ, 'HF_HUB_OFFLINE': '1', 'TRANSFORMERS_OFFLINE': '1',
           'HF_DATASETS_OFFLINE': '1', 'PYTHONHASHSEED': '0', 'PYTHONUNBUFFERED': '1',
           'OMP_NUM_THREADS': '2', 'OPENBLAS_NUM_THREADS': '2', 'MKL_NUM_THREADS': '2'}
    for engine in engines:
        target = out / engine; target.mkdir()
        log_path = out / f'{engine}.log'
        command = [str(python), '-m', 'robotics.world_worker.reconstruction_comparison', '_engine',
                   '--case', str(case), '--out', str(target), '--engine', engine]
        if vggt_source is not None:
            command += ['--vggt-source', str(Path(vggt_source).resolve())]
        if vggt_checkpoint is not None:
            command += ['--vggt-checkpoint', str(Path(vggt_checkpoint).resolve())]
        if engine == 'metrictrail' and metrictrail_install is not None:
            command += ['--metrictrail-install', str(Path(metrictrail_install).resolve())]
        if engine == 'metrictrail' and evaluation_only:
            command.append('--evaluation-only')
        if engine == 'slamer-v2' and slamer_intrinsics is not None:
            command += ['--slamer-intrinsics', *(str(value) for value in slamer_intrinsics)]
        if engine == 'slamer-v2' and slamer_estimate_focal:
            command.append('--slamer-estimate-focal')
        for image in checked_views or []:
            command += ['--checked-view', image]
        if engine == 'depth-anything-3':
            if da3_source is not None:
                command += ['--da3-source', str(Path(da3_source).resolve())]
            if da3_model_dir is not None:
                command += ['--da3-model-dir', str(Path(da3_model_dir).resolve())]
            command += ['--da3-model', da3_model, '--da3-device', da3_device,
                        '--da3-process-res', str(da3_process_res)]
        print(f'Running {engine} on {len(receipt["frames"])} identical prepared frames...', flush=True)
        try:
            row = {'engine': engine, **bounded_process(command, log_path, timeout=timeout, env=env)}
        except OSError as error:
            row = {'engine': engine, 'status': 'failed-to-start', 'error': str(error)[:1000],
                   'coldWallSeconds': 0., 'exitCode': None, 'timeoutSeconds': timeout}
        # VGGT requires an empty output directory at entry. Keep its live log
        # outside the arm directory, then retain it beside the completed output.
        if log_path.is_file():
            log_path.rename(target / 'engine.log')
            row['log'] = {'name': 'engine.log', 'sha256': sha(target / 'engine.log')}
        if engine == 'slamer-v2' and row['status'] != 'completed' and (target / 'tracking.json').is_file():
            row['tracking'] = {'name': 'tracking.json', 'sha256': sha(target / 'tracking.json')}
        row['endToEndSeconds'] = receipt['preparation']['elapsedSeconds'] + row['coldWallSeconds']
        if row['status'] == 'completed':
            try:
                result = read_json(target / 'engine-result.json')
                if result.get('captureSha256') != receipt['captureSha256'] or result.get('engine') != engine \
                        or result.get('cameras', {}).get('sha256') != sha(target / 'cameras.json'):
                    raise ValueError('Engine result is not bound to this capture and camera output.')
                row['result'] = result
                row['engineResultSha256'] = sha(target / 'engine-result.json')
            except (OSError, ValueError, TypeError, KeyError) as error:
                row.update(status='invalid-output', error=str(error)[:1000])
        report['runs'].append(row)
        write_json(out / 'run.json', report)
        print(f'{engine}: {row["status"]} ({row["coldWallSeconds"]:.2f}s)', flush=True)
    if validate_capture(case)['captureSha256'] != receipt['captureSha256']:
        raise ValueError('Shared capture changed during the comparison.')
    if frozen is not None:
        score_run(case=case, run=out, annotations=out / 'annotations.json')
    else:
        comparison = {'schema': 'brainsnn.reconstruction-comparison.v1', 'captureSha256': receipt['captureSha256'],
            'runReceiptSha256': sha(out / 'run.json'), 'referenceBasis': 'not-provided',
            'annotationsPredeclared': False, 'scope': 'Execution and timing only; no reference measurements provided.',
            'runs': [{'engine': row['engine'], 'status': row['status'], 'endToEndSeconds': row['endToEndSeconds'],
                      'poseCoverage': row.get('result', {}).get('detail', {}).get('poseCoverage'),
                      'captureConsistency': row.get('result', {}).get('detail', {}).get('captureConsistency')}
                     for row in report['runs']],
            'promotion': {'eligible': False, 'reason': 'No predeclared independent reference measurements.'},
            'metricVerified': False, 'surveyAccuracyValidated': False, 'physicalRobotValidated': False}
        write_json(out / 'comparison.json', comparison)
        write_markdown(out / 'comparison.md', comparison)
    return report


def completed_cameras(run, row, receipt):
    engine = row['engine']
    if engine not in SUPPORTED_ENGINES:
        raise ValueError('Unknown engine in run receipt.')
    target = run / engine
    if sha(target / 'engine-result.json') != row.get('engineResultSha256'):
        raise ValueError('Engine receipt changed after completion.')
    result = read_json(target / 'engine-result.json')
    if result.get('engine') != engine or result.get('captureSha256') != receipt['captureSha256']:
        raise ValueError('Engine receipt belongs to a different engine or capture.')
    if sha(target / 'cameras.json') != result['cameras']['sha256']:
        raise ValueError('Camera output changed after completion.')
    return result, read_json(target / 'cameras.json')


def score_run(*, case, run, annotations, write_outputs=True):
    from . import comparison_measurements as measurements
    case, run = Path(case).resolve(), Path(run).resolve()
    receipt, runs, marked = validate_capture(case), read_json(run / 'run.json'), read_json(annotations)
    measurements.validate_annotations(marked, receipt)
    marked_hash = hashlib.sha256(canonical(marked)).hexdigest()
    if runs.get('schema') != RUN_SCHEMA or runs.get('captureSha256') != receipt['captureSha256']:
        raise ValueError('Run does not belong to this shared capture.')
    if runs.get('annotationsPredeclared') is True and marked_hash != runs.get('annotationSha256'):
        raise ValueError('Annotations changed after the run was started. Use a fresh declared run.')
    rows = []
    for row in runs['runs']:
        engine = row.get('engine')
        if engine not in SUPPORTED_ENGINES:
            raise ValueError('Unknown engine in run receipt.')
        scored = {'engine': engine, 'status': row['status'], 'endToEndSeconds': row.get('endToEndSeconds')}
        if row['status'] == 'completed':
            result, cameras = completed_cameras(run, row, receipt)
            if result.get('syntheticFixture') is True or result.get('inferenceExecuted') is False:
                scored['syntheticFixture'] = True
            scored['measurementReport'] = measurements.score(cameras, marked, receipt, model_estimated_metres=engine == 'metrictrail')
            scored['poseCoverage'] = pose_coverage(receipt, cameras)
            scored['captureConsistency'] = result.get('detail', {}).get('captureConsistency', {'status': 'not-checked'})
        rows.append(scored)
    dimension_timing_gate(rows, predeclared=runs.get('annotationsPredeclared') is True,
                          physical=marked['referenceBasis'] == 'physical-readings')
    if any(row['engine'] == 'metrictrail' for row in rows):
        from .comparison_metrictrail import comparison_screen
        rows_by_engine = {row['engine']: row for row in rows}
        rows_by_engine['metrictrail']['metrictrailScreen'] = comparison_screen(
            rows_by_engine, runs.get('annotationsPredeclared') is True and marked['referenceBasis'] == 'physical-readings')
    comparison = {'schema': 'brainsnn.reconstruction-comparison.v1', 'captureSha256': receipt['captureSha256'],
        'runReceiptSha256': sha(run / 'run.json'), 'annotationSha256': marked_hash,
        'referenceBasis': marked['referenceBasis'], 'annotationsPredeclared': runs.get('annotationsPredeclared') is True,
        'scope': 'Same-image triangulated camera landmarks after one scalar calibration. Dense geometry, BIM and opening completeness remain unvalidated.',
        'runs': rows, 'promotion': {'eligible': False,
            'reason': 'Camera checks alone cannot approve engine promotion; independent opening/BIM coverage review and multi-capture repeated timing are required.'},
        'metricVerified': False, 'surveyAccuracyValidated': False, 'physicalRobotValidated': False}
    if runs.get('syntheticFixture') is True and runs.get('inferenceExecuted') is False:
        comparison.update(syntheticFixture=True, inferenceExecuted=False)
    if write_outputs:
        write_json(run / 'comparison.json', comparison)
        write_markdown(run / 'comparison.md', comparison)
    return comparison


def dimension_timing_gate(rows, *, predeclared, physical):
    """A narrow per-capture candidate gate, never an automatic release approval."""
    baseline = next((row for row in rows if row['engine'] == 'colmap'), None)
    for row in rows:
        gate = {'status': 'unavailable', 'passed': False, 'medianErrorReductionRequired': .20,
                'endToEndSpeedupRequired': 2., 'maximumErrorMustNotIncrease': True,
                'minimumHeldOutSpans': 7, 'openingCompletenessReviewed': False}
        row['dimensionAndTimingGate'] = gate
        if row['engine'] == 'colmap':
            gate['reason'] = 'Baseline, not a promotion candidate.'; continue
        if row['engine'] == 'metrictrail':
            gate['reason'] = 'Evaluation-only arm. See its separate held-out geometry screen.'; continue
        a = (baseline or {}).get('measurementReport', {}).get('summary', {})
        b = row.get('measurementReport', {}).get('summary', {})
        times = [(baseline or {}).get('endToEndSeconds'), row.get('endToEndSeconds')]
        if not predeclared or not physical:
            gate['reason'] = 'Requires predeclared physical readings; synthetic or post-run annotations cannot qualify.'
        elif baseline is None or baseline.get('status') != 'completed' or row.get('status') != 'completed':
            gate['reason'] = 'Both baseline and candidate must complete.'
        elif any(r.get('captureConsistency', {}).get('status') == 'folded' for r in (baseline, row)):
            gate['reason'] = 'A reconstruction contradicts its own video frames; folded geometry cannot qualify.'
        elif any(r.get('captureConsistency', {}).get('status') == 'unconfirmed' for r in (baseline, row)):
            gate['reason'] = 'An unconfirmed rotation disagreement requires review before qualification.'
        elif not a.get('eligibleForPhysicalDimensionComparison') or not b.get('eligibleForPhysicalDimensionComparison'):
            gate['reason'] = 'Both arms need every requested withheld span available, with at least seven.'
        elif any(isinstance(t, bool) or not isinstance(t, (int, float)) or not math.isfinite(t) or t <= 0 for t in times):
            gate['reason'] = 'Valid measured end-to-end timings are unavailable.'
        elif a['heldOutMedianAbsoluteErrorMeters'] <= 1e-9:
            gate['reason'] = 'Baseline median is effectively zero; a percentage improvement is not meaningful.'
        else:
            reduction = 1-b['heldOutMedianAbsoluteErrorMeters']/a['heldOutMedianAbsoluteErrorMeters']
            speedup = times[0]/times[1]
            maximum_ok = b['heldOutMaxAbsoluteErrorMeters'] <= a['heldOutMaxAbsoluteErrorMeters']
            passed = reduction >= .20 and speedup >= 2. and maximum_ok
            gate.update(status='passed' if passed else 'failed', passed=passed,
                        measuredMedianErrorReduction=reduction, measuredEndToEndSpeedup=speedup,
                        maximumErrorDidNotIncrease=maximum_ok,
                        reason='Per-capture dimension/timing screen only. Repeated multi-capture trials and separate geometry/coverage review remain required.')


def write_markdown(path, report):
    lines = ['# Reconstruction comparison', '', f'Scope: {report["scope"]}', '',
             f'Capture SHA-256: `{report["captureSha256"]}`', '',
             '| Engine | Execution | Cold total seconds | Withheld spans available | Median error (cm) | Max error (cm) | Dimension/timing screen |',
             '|---|---|---:|---:|---:|---:|---|']
    if report.get('syntheticFixture') and report.get('inferenceExecuted') is False:
        lines[2:2] = ['**Synthetic cameras and references. No model inference or physical measurements.**', '']
    elif report.get('referenceBasis') == 'synthetic-fixture':
        lines[2:2] = ['**Synthetic reference measurements.**', '']
    def number(value, multiplier=1.):
        return 'unavailable' if value is None else f'{value*multiplier:.3f}'
    for row in report['runs']:
        summary = row.get('measurementReport', {}).get('summary', {})
        available = (f'{summary["validHeldOutCount"]}/{summary["requestedHeldOutCount"]}' if summary else 'unscored')
        lines.append(f'| {row["engine"]} | {row["status"]} | {number(row.get("endToEndSeconds"))} | {available} | '
            f'{number(summary.get("heldOutMedianAbsoluteErrorMeters"), 100)} | '
            f'{number(summary.get("heldOutMaxAbsoluteErrorMeters"), 100)} | '
            f'{row.get("dimensionAndTimingGate", {}).get("status", "unavailable")} |')
    for row in report['runs']:
        coverage = row.get('poseCoverage')
        if coverage:
            gap = number(coverage['longestMissingIntervalSeconds'])
            pose_gap = number(coverage.get('longestPoseGapSeconds'))
            consistency = (row.get('captureConsistency') or {}).get('status', 'not-checked')
            lines.append(f'\n{row["engine"]} poses: {coverage["withPose"]}/{coverage["selected"]} selected frames. '
                         f'Longest missing interval (s): {gap}. Maximum pose gap (s): {pose_gap}. Film-order check: {consistency}.')
        native = row.get('measurementReport', {}).get('nativeScale', {})
        if native.get('basis') == 'model-estimated':
            lines.append(f'\nRaw MetricTrail scale: median held-out error (cm) {number(native["heldOutMedianAbsoluteErrorMeters"], 100)} '
                         f'on {native["validHeldOutCount"]}/{native["requestedHeldOutCount"]} spans. '
                         'The table above uses one calibration span.')
        if row.get('metrictrailScreen'):
            lines.append(f'\nMetricTrail geometry screen: {row["metrictrailScreen"]["status"]}. {row["metrictrailScreen"]["reason"]}')
    lines += ['', 'Engine promotion: **not approved**. '+report['promotion']['reason'], '',
        'Physical readings and their instrument metadata are self-reported. One calibration span sets scale; '
        'withheld spans never fit cameras or scale. Missing spans stay in the denominator.', '',
        'Cold total includes shared frame preparation plus each fresh engine process, checkpoint verification/loading '
        'and export. COLMAP uses CPU. VGGT and MetricTrail require CUDA. DA3 records its explicitly selected '
        'CPU or CUDA device; these are configured implementation timings. Repeat runs to assess timing variation.', '',
        'Pixel-landmark distances do not validate dense surfaces, compiled BIM, opening completeness, survey accuracy '
        'or physical robot execution. Inspect each arm\'s local engine.log and JSON evidence for details.', '']
    Path(path).write_text('\n'.join(lines), encoding='utf-8')


def self_test(out):
    """Exercise real scoring/receipts with authored cameras; never a model benchmark."""
    import numpy as np
    from PIL import Image, ImageDraw
    out = Path(out); out.mkdir(parents=True, exist_ok=False)
    photos = out / 'authored-input'; photos.mkdir()
    for index in range(3):
        image = Image.new('RGB', (640, 480), (30+index*30, 40, 60))
        draw = ImageDraw.Draw(image)
        for x in range(0, 640, 40):
            draw.line((x, 0, x, 479), fill=(180, 160, 120))
        for y in range(0, 480, 40):
            draw.line((0, y, 639, y), fill=(120, 160, 180))
        draw.text((20, 20), 'AUTHORED FIXTURE. NO MODEL INFERENCE.', fill='white')
        image.save(photos / f'{index:02d}.jpg')
    receipt = prepare(out=out / 'case', photos=photos, frames=3)
    points = [[-.8, -.5, 5], [.8, -.5, 5], [-.7, .4, 5.2], [.7, .4, 5.2], [0, -.7, 6], [0, .6, 6]]
    cameras = []
    landmarks = [{'id': f'p{i}', 'observations': []} for i in range(len(points))]
    for index, x in enumerate((-1., 0., 1.)):
        pose = [[1, 0, 0, -x], [0, 1, 0, 0], [0, 0, 1, 0]]
        name = receipt['frames'][index]['image']
        cameras.append({'image': name, 'width': 640, 'height': 480,
            'camera': {'model': 'PINHOLE', 'params': [500, 500, 319.5, 239.5], 'pixelConvention': 'integer-centres'},
            'cam_from_world': pose})
        for point, landmark in zip(points, landmarks):
            px, py, pz = point
            landmark['observations'].append({'image': name, 'xy': [500*(px-x)/pz+319.5, 500*py/pz+239.5]})
    pairs = [(0, 1), (0, 2), (0, 3), (0, 4), (1, 2), (1, 3), (2, 3), (4, 5)]
    marks = {'schema': 'brainsnn.comparison-annotations.v1', 'captureSha256': receipt['captureSha256'],
        'referenceBasis': 'synthetic-fixture', 'landmarks': landmarks,
        'spans': [{'id': f's{i}', 'label': f'Authored span {i}', 'role': 'calibration' if i == 0 else 'held-out',
            'landmarks': [f'p{a}', f'p{b}'], 'distanceMeters': float(np.linalg.norm(np.asarray(points[a])-points[b])),
            'uncertaintyMeters': 0., 'method': 'synthetic', 'instrument': 'Authored exact coordinates, no physical reading',
            'measuredOn': '2026-10-25'} for i, (a, b) in enumerate(pairs)], 'floorLandmarks': []}
    write_json(out / 'annotations.json', marks)
    run = out / 'run'; run.mkdir()
    rows = []
    for engine in ENGINES:
        target = run / engine; target.mkdir()
        write_json(target / 'cameras.json', {'schema': CAMERA_SCHEMA, 'coordinateFrame': 'synthetic-arbitrary',
            'metricVerified': False, 'frames': cameras})
        result = {'schema': 'brainsnn.comparison-engine.v1', 'captureSha256': receipt['captureSha256'],
            'engine': engine, 'status': 'completed', 'syntheticFixture': True, 'inferenceExecuted': False,
            'cameras': {'name': 'cameras.json', 'sha256': sha(target / 'cameras.json')}}
        write_json(target / 'engine-result.json', result)
        rows.append({'engine': engine, 'status': 'completed', 'endToEndSeconds': None,
                     'engineResultSha256': sha(target / 'engine-result.json')})
    write_json(run / 'run.json', {'schema': RUN_SCHEMA, 'captureSha256': receipt['captureSha256'],
        'annotationsPredeclared': True, 'annotationSha256': hashlib.sha256(canonical(marks)).hexdigest(),
        'syntheticFixture': True, 'inferenceExecuted': False, 'runs': rows})
    result = score_run(case=out / 'case', run=run, annotations=out / 'annotations.json')
    result['syntheticFixture'] = True; result['inferenceExecuted'] = False
    write_json(run / 'comparison.json', result)
    return result


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    sub = parser.add_subparsers(dest='command', required=True)
    prep = sub.add_parser('prepare', help='Freeze one shared frame set from a local video or photo directory')
    source = prep.add_mutually_exclusive_group(required=True)
    source.add_argument('--video', type=Path); source.add_argument('--photos', type=Path)
    prep.add_argument('--out', type=Path, required=True); prep.add_argument('--frames', type=int, default=32)
    run = sub.add_parser('run', help='Run fresh sequential engine processes; failures remain in run.json')
    run.add_argument('--case', type=Path, required=True); run.add_argument('--out', type=Path, required=True)
    run.add_argument('--engines', choices=SUPPORTED_ENGINES, nargs='+', default=list(ENGINES))
    run.add_argument('--vggt-source', type=Path); run.add_argument('--vggt-checkpoint', type=Path)
    run.add_argument('--timeout', type=int, default=1800); run.add_argument('--python', default=sys.executable)
    run.add_argument('--annotations', type=Path, help='Freeze predeclared independent references and score after running')
    score = sub.add_parser('score', help='Score bound camera evidence; never refit on withheld measurements')
    score.add_argument('--case', required=True, type=Path); score.add_argument('--run', required=True, type=Path)
    score.add_argument('--annotations', required=True, type=Path)
    check = sub.add_parser('self-test', help='Authored geometry only; no model inference or physical accuracy claim')
    check.add_argument('--out', required=True, type=Path)
    preflight = sub.add_parser('preflight', help='Verify local approved commercial checkpoint and clean pinned source')
    preflight.add_argument('--vggt-source', required=True, type=Path)
    preflight.add_argument('--vggt-checkpoint', required=True, type=Path)
    worker = sub.add_parser('_engine', help=argparse.SUPPRESS)
    worker.add_argument('--case', required=True, type=Path); worker.add_argument('--out', required=True, type=Path)
    worker.add_argument('--engine', required=True, choices=SUPPORTED_ENGINES)
    worker.add_argument('--checked-view', action='append', help=argparse.SUPPRESS)
    worker.add_argument('--vggt-source', type=Path); worker.add_argument('--vggt-checkpoint', type=Path)
    for command in (run, worker):
        focal = command.add_mutually_exclusive_group()
        focal.add_argument('--slamer-estimate-focal', action='store_true',
                           help='Estimate a shared focal length from multi-view RGB geometry; '
                                'refuse the arm if informative frame pairs disagree or are unavailable.')
        focal.add_argument('--slamer-intrinsics', type=float, nargs=4, metavar=('FX', 'FY', 'CX', 'CY'),
                             help='Pinhole intrinsics at prepared image size, integer pixel centres. '
                                  'Default estimates focal length from the long side and centres the principal point.')
        command.add_argument('--metrictrail-install', type=Path, help='Local JSON with pinned ViPE interpreter, source and weights')
        command.add_argument('--evaluation-only', action='store_true', help='Enable the research-only MetricTrail arm')
        command.add_argument('--da3-source', type=Path, help='Clean pinned official DA3 source checkout')
        command.add_argument('--da3-model-dir', type=Path, help='Local pinned DA3 safetensors/config directory')
        command.add_argument('--da3-model', choices=('small', 'base'), default='small')
        command.add_argument('--da3-device', choices=('cpu', 'cuda'), default='cpu')
        command.add_argument('--da3-process-res', type=int, default=252,
                             help='DA3 longest-side budget, multiple of 14 from 112 to 504; default 252')
    args = parser.parse_args(argv)
    try:
        if args.command == 'prepare':
            result = prepare(out=args.out, frames=args.frames, video=args.video, photos=args.photos)
        elif args.command == 'run':
            result = execute(case=args.case, out=args.out, engines=args.engines, vggt_source=args.vggt_source,
                vggt_checkpoint=args.vggt_checkpoint, timeout=args.timeout, python=args.python, annotations=args.annotations,
                metrictrail_install=args.metrictrail_install, evaluation_only=args.evaluation_only,
                da3_source=args.da3_source, da3_model_dir=args.da3_model_dir, da3_model=args.da3_model,
                da3_device=args.da3_device, da3_process_res=args.da3_process_res,
                slamer_intrinsics=args.slamer_intrinsics, slamer_estimate_focal=args.slamer_estimate_focal)
        elif args.command == 'score':
            result = score_run(case=args.case, run=args.run, annotations=args.annotations)
        elif args.command == 'self-test':
            result = self_test(args.out)
        elif args.command == 'preflight':
            from . import comparison_vggt
            result = comparison_vggt.preflight(args.vggt_source.resolve(), args.vggt_checkpoint.resolve())
        else:
            engine_main(args); return 0
        if args.command == 'prepare':
            visible = {'case': str(args.out.resolve()), 'captureSha256': result['captureSha256'],
                       'frames': len(result['frames']), 'annotations': 'Use annotate.html through a local HTTP server.'}
        elif args.command == 'run':
            visible = {'report': str((args.out / 'comparison.md').resolve()),
                       'runs': [{k: row[k] for k in ('engine', 'status', 'coldWallSeconds')} for row in result['runs']]}
        elif args.command in ('score', 'self-test'):
            directory = args.run if args.command == 'score' else args.out / 'run'
            visible = {'report': str((directory / 'comparison.md').resolve()),
                'syntheticFixture': result.get('syntheticFixture', False),
                'runs': [{'engine': row['engine'], 'status': row['status'],
                          'summary': row.get('measurementReport', {}).get('summary')} for row in result['runs']],
                'promotion': result['promotion']}
        else:
            visible = result
        print(json.dumps(visible, allow_nan=False, indent=2))
        if args.command == 'run' and any(row['status'] != 'completed' for row in result['runs']):
            return 2
        return 0
    except (ValueError, RuntimeError, OSError, ImportError, subprocess.SubprocessError) as error:
        print(f'Comparison error: {error}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
