#!/usr/bin/env python3
"""Local AgentReconArena input staging, published-log review and geometry diagnostics.

This tool does not fetch data, accept terms, invoke models, submit scenes or
implement the unreleased official evaluator. See docs/world-agent-recon-arena.md.
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
from io import BytesIO
import json
import math
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import struct
import sys
import tempfile
import time
import zipfile

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from robotics.world_worker import reconstruction_comparison as comparison
from robotics.world_worker.benchmark_eth3d import nearest_distances

SOURCE_SCHEMA = 'brainsnn.agent-recon-source.v1'
INPUT_SCHEMA = 'brainsnn.agent-recon-input.v1'
GEOMETRY_SCHEMA = 'brainsnn.agent-recon-geometry.v1'
BUNDLE_SCHEMA = 'brainsnn.agent-recon-bundle.v1'
MAX_IMAGE_BYTES = 64 * 1024**2
MAX_ARRAY_BYTES = 16 * 1024**2
MAX_LOG_BYTES = 64 * 1024**2
MAX_LOG_LINE_BYTES = 2 * 1024**2
MAX_VIEWS = 256
MAX_POINTS = 200_000
TOKEN_KINDS = ('input_uncached', 'cache_read', 'cache_write', 'output', 'reasoning')
_IDENTIFIER = re.compile(r'^[A-Za-z0-9][A-Za-z0-9_-]{0,159}$')
_SHA256 = re.compile(r'^[a-f0-9]{64}$')
_UTC = re.compile(r'^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}(?:Z|\+00:00)$')


def protocol():
    return comparison.read_json(Path(__file__).with_name('protocol.json'))


def _text(value, label, limit=200):
    if not isinstance(value, str) or not value.strip() or not value.isprintable() or len(value) > limit:
        raise ValueError(f'{label} must be nonempty printable text within {limit} characters.')
    return value


def _identifier(value, label):
    if not isinstance(value, str) or not _IDENTIFIER.fullmatch(value):
        raise ValueError(f'{label} must be a short identifier using letters, digits, underscores or hyphens.')
    return value


def _number(value, label, *, minimum=None):
    if type(value) not in (int, float) or not math.isfinite(value) or (minimum is not None and value < minimum):
        raise ValueError(f'{label} must be a finite number' + (f' >= {minimum}.' if minimum is not None else '.'))
    return value


def _sha256(value, label):
    if not isinstance(value, str) or not _SHA256.fullmatch(value):
        raise ValueError(f'{label} must be a lowercase SHA-256 digest.')
    return value


def _file(root, relative, limit):
    if not isinstance(relative, str) or len(relative) > 300 or '\\' in relative or ':' in relative:
        raise ValueError('Use a bounded relative POSIX file path.')
    parts = PurePosixPath(relative)
    if not parts.parts or parts.is_absolute() or any(p in ('.', '..') for p in relative.split('/')):
        raise ValueError('File paths must stay inside their declared source directory.')
    root = Path(root).resolve()
    path = root
    for part in parts.parts:
        path = path / part
        if path.is_symlink():
            raise ValueError('Symlinked source files or directories are not permitted.')
    path = comparison.regular_source(path, limit=limit)
    if not path.is_relative_to(root):
        raise ValueError('File paths must stay inside their declared source directory.')
    return path


def _record(path, relative=None):
    digest, count = hashlib.sha256(), 0
    with Path(path).open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024**2), b''):
            count += len(chunk)
            if count > 256 * 1024**2:
                raise ValueError('File exceeds the bounded local-record budget.')
            digest.update(chunk)
    return {'path': relative or Path(path).name, 'sha256': digest.hexdigest(), 'bytes': count}


def _snapshot_file(path, limit, relative=None):
    """Hash exactly the bounded immutable bytes used by each decoder or parser."""
    path = comparison.regular_source(path, limit=limit)
    with path.open('rb') as stream:
        raw = stream.read(limit + 1)
    if not 1 <= len(raw) <= limit:
        raise ValueError('A local file is empty or exceeded its byte budget while being read.')
    return raw, {'path': relative or path.name, 'sha256': hashlib.sha256(raw).hexdigest(), 'bytes': len(raw)}


def _json_snapshot(path, limit=comparison.MAX_JSON_BYTES):
    raw, record = _snapshot_file(path, limit)
    return _json_line(raw.decode('utf-8')), record


def _unchanged(path, record):
    current = _record(path)
    if current['sha256'] != record['sha256'] or current['bytes'] != record['bytes']:
        raise ValueError('A source file changed before publication.')


def _new_json(path, value, before_publish=None):
    data = json.dumps(value, indent=2, allow_nan=False, ensure_ascii=False) + '\n'
    if len(data.encode('utf-8')) > comparison.MAX_JSON_BYTES:
        raise ValueError('Report exceeds the JSON size limit.')
    path = Path(path)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=path.parent,
                                         prefix='.arena-', delete=False) as stream:
            temporary = Path(stream.name)
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        if before_publish is not None:
            before_publish()
        os.link(temporary, path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def _array(value, shape, label):
    import numpy as np
    raw = np.asarray(value)
    if raw.shape != shape or raw.dtype.kind not in 'iuf' or not np.isfinite(raw).all():
        raise ValueError(f'{label} must contain finite numeric values with shape {shape}.')
    return raw.astype(float)


def _c2w(view, convention):
    import numpy as np
    if convention == 'camera-to-world':
        if 'R' in view or 't' in view:
            raise ValueError('Do not mix camera-to-world and world-to-camera fields.')
        matrix = _array(view.get('c2w'), (4, 4), 'c2w')
        if not np.allclose(matrix[3], [0, 0, 0, 1], atol=1e-8, rtol=0):
            raise ValueError('c2w must have a homogeneous final row.')
        rotation = matrix[:3, :3]
    else:
        if 'c2w' in view:
            raise ValueError('Do not mix camera-to-world and world-to-camera fields.')
        rotation = _array(view.get('R'), (3, 3), 'R')
        translation = _array(view.get('t'), (3,), 't')
        matrix = np.eye(4)
        matrix[:3, :3] = rotation.T
        matrix[:3, 3] = -rotation.T @ translation
    if (not np.allclose(rotation.T @ rotation, np.eye(3), atol=1e-6, rtol=0)
            or not np.isclose(np.linalg.det(rotation), 1., atol=1e-6, rtol=0)):
        raise ValueError('Camera rotations must be proper orthonormal rotations, without scale or reflection.')
    return matrix.tolist()


def _camera(value):
    if not isinstance(value, dict) or value.get('model') not in ('PINHOLE', 'OPENCV_FISHEYE'):
        raise ValueError('Camera model must explicitly be PINHOLE or OPENCV_FISHEYE.')
    keys = {'model', 'width', 'height', 'fx', 'fy', 'cx', 'cy'}
    if value['model'] == 'OPENCV_FISHEYE':
        keys.update(('k1', 'k2', 'k3', 'k4'))
    if set(value) != keys:
        raise ValueError('Provide exactly the intrinsics for the declared camera model.')
    for key in ('width', 'height'):
        if type(value[key]) is not int or not 1 <= value[key] <= 20_000:
            raise ValueError('Camera raster dimensions must be bounded positive integers.')
    if value['width'] * value['height'] > 64_000_000:
        raise ValueError('Camera raster exceeds the pixel budget.')
    for key in keys - {'model', 'width', 'height'}:
        _number(value[key], f'camera.{key}')
    if min(value['fx'], value['fy']) <= 0:
        raise ValueError('Focal lengths must be positive.')
    return dict(value)


def stage_inputs(*, manifest, out, audit):
    """Copy only explicitly selected inputs; leave holdouts outside the agent directory."""
    from PIL import Image
    manifest = comparison.regular_source(manifest, limit=comparison.MAX_JSON_BYTES)
    source, source_record = _json_snapshot(manifest)
    if not isinstance(source, dict) or source.get('schema') != SOURCE_SCHEMA:
        raise ValueError(f'Use an explicit normalized {SOURCE_SCHEMA} manifest.')
    scene = _identifier(source.get('sceneId'), 'sceneId')
    frame = source.get('coordinateFrame')
    if (not isinstance(frame, dict) or set(frame) != {'units', 'worldUp', 'cameraAxes', 'poseConvention'}
            or frame.get('units') != 'm' or frame.get('worldUp') != '+z' or frame.get('cameraAxes') != 'opencv'
            or frame.get('poseConvention') not in ('camera-to-world', 'world-to-camera')):
        raise ValueError('Declare metres, +z up, OpenCV camera axes and one explicit pose convention.')
    dataset = source.get('dataset')
    if not isinstance(dataset, dict) or set(dataset) != {'name', 'revision', 'license', 'provenance'}:
        raise ValueError('Dataset needs name, revision, license and provenance; rights are operator supplied.')
    for key in dataset:
        _text(dataset[key], f'dataset.{key}', 400)
    views = source.get('views')
    if not isinstance(views, list) or not 1 <= len(views) <= MAX_VIEWS:
        raise ValueError('Provide 1 to 256 explicitly split views.')
    records, identifiers, paths, digest_splits = [], set(), set(), {}
    for view in views:
        if not isinstance(view, dict):
            raise ValueError('Every view must be an object.')
        identifier = _identifier(view.get('id'), 'view id')
        split = view.get('split')
        if split not in ('input', 'evaluation'):
            raise ValueError('Every view needs an explicit input or evaluation split.')
        camera = _camera(view.get('camera'))
        pose = _c2w(view, frame['poseConvention'])
        image_path = _file(manifest.parent, view.get('image'), MAX_IMAGE_BYTES)
        if identifier in identifiers or image_path in paths:
            raise ValueError('Duplicate view identifiers or image paths are not permitted.')
        identifiers.add(identifier)
        paths.add(image_path)
        image_bytes, record = _snapshot_file(image_path, MAX_IMAGE_BYTES, view['image'])
        with Image.open(BytesIO(image_bytes)) as raster:
            if raster.format not in ('PNG', 'JPEG') or raster.size != (camera['width'], camera['height']):
                raise ValueError('Use PNG/JPEG bytes with intrinsics for exactly their stored raster.')
            suffix = '.png' if raster.format == 'PNG' else '.jpg'
            raster.verify()
        if record['sha256'] in digest_splits and digest_splits[record['sha256']] != split:
            raise ValueError('Identical image bytes cannot appear in input and evaluation splits.')
        digest_splits[record['sha256']] = split
        records.append({'id': identifier, 'split': split, 'source': record, 'camera': camera,
                        'c2w': pose, '_path': image_path, '_suffix': suffix})
    inputs = [r for r in records if r['split'] == 'input']
    heldout = [r for r in records if r['split'] == 'evaluation']
    if not inputs:
        raise ValueError('At least one input view is required.')
    out, audit = Path(out), Path(audit)
    if out.exists() or out.is_symlink() or audit.exists() or audit.is_symlink():
        raise ValueError('Use new output and audit paths.')
    if audit.resolve().is_relative_to(out.resolve()):
        raise ValueError('The split audit must stay outside the agent input directory.')
    out.mkdir(parents=True, exist_ok=False)
    try:
        (out / 'images').mkdir()
        staged, cameras = [], []
        for index, row in enumerate(inputs):
            relative = f'images/input_{index:04d}{row["_suffix"]}'
            target = out / relative
            image_bytes, copied = _snapshot_file(row['_path'], MAX_IMAGE_BYTES, relative)
            if copied['sha256'] != row['source']['sha256']:
                raise ValueError('An input changed during staging.')
            with target.open('xb') as stream:
                stream.write(image_bytes)
            staged.append({'id': row['id'], **copied})
            cameras.append({'id': row['id'], 'file': relative, 'imageSha256': copied['sha256'],
                            'camera': row['camera'], 'c2w': row['c2w']})
        _new_json(out / 'cameras.json', {
            'schema': 'brainsnn.agent-recon-cameras.v1', 'sceneId': scene,
            'coordinateFrame': {**frame, 'poseConvention': 'camera-to-world'}, 'images': cameras})
        result = {'schema': INPUT_SCHEMA, 'sceneId': scene, 'dataset': dataset,
                  'sourceManifestSha256': source_record['sha256'], 'images': staged,
                  'cameras': _record(out / 'cameras.json'), 'dataRightsVerified': False,
                  'officialEvaluationExecuted': False, 'inputUseAttested': False}
        result['inputSha256'] = hashlib.sha256(comparison.canonical(result)).hexdigest()
        _new_json(out / 'input-manifest.json', result)
        for row in records:
            if comparison.sha(row['_path']) != row['source']['sha256']:
                raise ValueError('A source image changed during staging.')
        if comparison.sha(manifest) != source_record['sha256']:
            raise ValueError('The source manifest changed during staging.')
        _validate_input_manifest(out / 'input-manifest.json', scene, result['inputSha256'])
        audit_report = {
            'schema': 'brainsnn.agent-recon-split-audit.v1', 'sceneId': scene,
            'sourceManifest': source_record, 'inputSha256': result['inputSha256'],
            'inputCount': len(inputs), 'evaluationCount': len(heldout),
            'heldout': [{'id': row['id'], **row['source']} for row in heldout],
            'sameImageBytesAcrossSplits': False,
            'isolation': 'Only selected input files copied. Mount only this input directory in the reconstruction sandbox.',
            'inputUseAttested': False, 'dataRightsVerified': False,
            'officialEvaluationExecuted': False, 'leaderboardEligible': False}
        _new_json(audit, audit_report)
    except Exception:
        shutil.rmtree(out)
        raise
    return audit_report


def _json_line(line):
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                raise ValueError('Duplicate JSON keys are not permitted in logs.')
            result[key] = value
        return result
    def reject(value):
        raise ValueError(f'Non-finite JSON value: {value}')
    value = json.loads(line, object_pairs_hook=pairs, parse_constant=reject)
    if not isinstance(value, dict):
        raise ValueError('Every log line must be a JSON object.')
    return value


def _timestamp(value):
    if not isinstance(value, str) or not _UTC.fullmatch(value):
        raise ValueError('Log timestamps require UTC ISO 8601 with millisecond precision.')
    return dt.datetime.fromisoformat(value.replace('Z', '+00:00'))


def _union_seconds(intervals):
    total = 0.
    end = None
    for start, finish in sorted(intervals):
        if end is None or start > end:
            total += (finish - start).total_seconds()
            end = finish
        elif finish > end:
            total += (finish - end).total_seconds()
            end = finish
    return total


def inspect_log(*, log, scene=None):
    """Validate the public cost-only log subset and reproduce its token/time rules."""
    log = comparison.regular_source(log, limit=MAX_LOG_BYTES)
    log_bytes, original = _snapshot_file(log, MAX_LOG_BYTES)
    rows = []
    with BytesIO(log_bytes) as stream:
        while True:
            line = stream.readline(MAX_LOG_LINE_BYTES + 1)
            if not line:
                break
            if len(line) > MAX_LOG_LINE_BYTES or len(rows) >= 100_000:
                raise ValueError('Log exceeds the line or record budget.')
            if not line.strip():
                raise ValueError('Blank log records are not permitted.')
            rows.append(_json_line(line.decode('utf-8')))
    if len(rows) < 2 or rows[0].get('type') != 'run' or rows[0].get('schema') != 'arena_vlm_log/v1':
        raise ValueError('Use an arena_vlm_log/v1 run header followed by recorded activity.')
    scene_id = _identifier(rows[0].get('scene'), 'run scene')
    if scene is not None and scene_id != scene:
        raise ValueError('The log belongs to a different scene.')
    report = {'schema': 'brainsnn.agent-recon-log-review.v1', 'sceneId': scene_id, 'log': original,
              'validationScope': 'Published cost-accounting fields; trace completeness and method execution are not attested.',
              'fullTraceVerified': False, 'usageProvenance': 'operator-supplied-log',
              'priceUsd': None, 'priceReason': 'No dated provider price evidence was supplied; no API price is inferred.',
              'officialEvaluationExecuted': False, 'leaderboardEligible': False}
    if rows[1].get('type') == 'non-agentic':
        if len(rows) != 2:
            raise ValueError('A non-agentic log must contain exactly one run record after the header.')
        seconds = _number(rows[1].get('seconds'), 'non-agentic seconds', minimum=0)
        hardware = _text(rows[1].get('hardware'), 'non-agentic hardware', 400)
        report.update({'mode': 'non-agentic', 'wallTimeSeconds': seconds, 'hardware': hardware,
                       'tokens': None, 'totalTokens': None, 'records': {'non-agentic': 1}})
    else:
        counts = {'callOk': 0, 'callError': 0, 'callAborted': 0, 'tool': 0, 'harness': 0, 'limitWait': 0}
        sums = dict.fromkeys(TOKEN_KINDS, 0)
        missing = dict.fromkeys(TOKEN_KINDS, 0)
        counted, observed, limited = [], [], []
        ids, calls, previous = set(), set(), None
        for row in rows[1:]:
            kind = row.get('type')
            if kind not in ('call', 'tool', 'harness'):
                raise ValueError('Agent logs may contain only call, tool and harness records after the header.')
            start, end = _timestamp(row.get('started_at')), _timestamp(row.get('ended_at'))
            if end < start or (previous is not None and start < previous):
                raise ValueError('Log intervals must be nonnegative and records ordered by start time.')
            previous = start
            observed.append((start, end))
            if 'id' in row:
                identifier = _text(row['id'], 'record id', 200)
                if identifier in ids:
                    raise ValueError('Log record ids must be unique.')
                ids.add(identifier)
            if kind == 'call':
                for key in ('provider', 'model'):
                    _text(row.get(key), f'call {key}', 200)
                if 'reasoning' not in row or not (row['reasoning'] is None or
                        isinstance(row['reasoning'], str) or type(row['reasoning']) is int and row['reasoning'] >= 0):
                    raise ValueError('Preserve the sent reasoning setting, or null when none was sent.')
                status = row.get('status')
                if status not in ('ok', 'error', 'aborted'):
                    raise ValueError('Call status must be ok, error or aborted.')
                usage = row.get('usage')
                if not isinstance(usage, dict) or set(usage) != set(TOKEN_KINDS):
                    raise ValueError('Keep all five token categories, using null for unreported counts.')
                for key, value in usage.items():
                    if value is not None and (type(value) is not int or not 0 <= value <= 10**12):
                        raise ValueError('Token counts must be bounded nonnegative integers or null.')
                if usage['reasoning'] is not None and usage['output'] is not None and usage['reasoning'] > usage['output']:
                    raise ValueError('Output token count already includes reasoning tokens.')
                counts['call' + status.title()] += 1
                if 'id' in row:
                    calls.add(row['id'])
                if status == 'ok':
                    counted.append((start, end))
                    for key in TOKEN_KINDS:
                        if usage[key] is None:
                            missing[key] += 1
                        else:
                            sums[key] += usage[key]
            elif kind == 'tool':
                if 'call' in row and row['call'] not in calls:
                    raise ValueError('A tool call reference must identify an earlier model request.')
                counts['tool'] += 1
                counted.append((start, end))
            else:
                if type(row.get('usage_limit')) is not bool:
                    raise ValueError('Harness records need an explicit boolean usage_limit.')
                counts['harness'] += 1
                if row['usage_limit']:
                    limited.append((start, end))
                    counts['limitWait'] += 1
                else:
                    counted.append((start, end))
        tokens = {key: None if missing[key] else sums[key] for key in TOKEN_KINDS}
        total_keys = ('input_uncached', 'cache_read', 'cache_write', 'output')
        total = None if any(tokens[k] is None for k in total_keys) else sum(tokens[k] for k in total_keys)
        report.update({'mode': 'agentic', 'records': counts, 'tokens': tokens, 'totalTokens': total,
                       'reportedTokenSubtotals': sums, 'requestsMissingTokenCounts': missing,
                       'wallTimeSeconds': _union_seconds(counted),
                       'observedElapsedSeconds': (max(e for _, e in observed) - min(s for s, _ in observed)).total_seconds(),
                       'limitWaitUnionSeconds': _union_seconds(limited),
                       'timeRule': 'Union of successful call, all tool, and non-limit harness intervals; overlaps counted once.',
                       'hardware': None})
    if comparison.sha(log) != original['sha256']:
        raise ValueError('Log changed during review.')
    return report


def _point_samples(root, value, label):
    import numpy as np
    if not isinstance(value, dict) or set(value) != {'points', 'observableMask'}:
        raise ValueError(f'{label} needs point and observableMask NPY files.')
    paths = {key: _file(root, value[key], MAX_ARRAY_BYTES) for key in value}
    if any(path.suffix.lower() != '.npy' for path in paths.values()):
        raise ValueError('Geometry arrays must use uncompressed NPY files, with pickle disabled.')
    arrays, records = {}, {}
    for key, path in paths.items():
        raw, records[key] = _snapshot_file(path, MAX_ARRAY_BYTES, value[key])
        stream = BytesIO(raw)
        version = np.lib.format.read_magic(stream)
        if version not in ((1, 0), (2, 0)):
            raise ValueError('Only bounded numeric NPY version 1 or 2 arrays are supported.')
        header_reader = np.lib.format.read_array_header_1_0 if version == (1, 0) else np.lib.format.read_array_header_2_0
        shape, _fortran, dtype = header_reader(stream)
        if (dtype.hasobject or len(shape) not in (1, 2) or any(size < 0 for size in shape)
                or math.prod(shape) > MAX_POINTS * 3
                or stream.tell() + math.prod(shape) * dtype.itemsize != len(raw)):
            raise ValueError('NPY header exceeds the numeric array budget or differs from its actual bytes.')
        arrays[key] = np.load(BytesIO(raw), allow_pickle=False)
    points, mask = arrays['points'], arrays['observableMask']
    if (not isinstance(points, np.ndarray) or points.ndim != 2 or points.shape[1] != 3
            or len(points) > MAX_POINTS or points.dtype.kind not in 'iuf' or not np.isfinite(points).all()):
        raise ValueError(f'{label} must be a bounded finite numeric N by 3 array.')
    if not isinstance(mask, np.ndarray) or mask.dtype != np.dtype(bool) or mask.shape != (len(points),):
        raise ValueError(f'{label} observableMask must be one boolean per point.')
    selected = points[mask].astype(float)
    for key, path in paths.items():
        if comparison.sha(path) != records[key]['sha256']:
            raise ValueError('A geometry input changed during loading.')
    return selected, records, len(points)


def _validate_input_manifest(path, scene, digest):
    value, record = _json_snapshot(path)
    if (not isinstance(value, dict) or value.get('schema') != INPUT_SCHEMA
            or value.get('sceneId') != scene or value.get('inputSha256') != digest
            or hashlib.sha256(comparison.canonical({k: v for k, v in value.items() if k != 'inputSha256'})).hexdigest() != digest):
        raise ValueError('Geometry must reference an unchanged staged input manifest for this scene.')
    images = value.get('images')
    if not isinstance(images, list) or not 1 <= len(images) <= MAX_VIEWS:
        raise ValueError('Staged input image records are missing or unbounded.')
    for entry in [*images, value.get('cameras')]:
        if not isinstance(entry, dict):
            raise ValueError('Invalid staged input file record.')
        source = _file(path.parent, entry.get('path'), MAX_IMAGE_BYTES)
        if comparison.sha(source) != entry.get('sha256') or source.stat().st_size != entry.get('bytes'):
            raise ValueError('A staged input file no longer matches its receipt.')
    _unchanged(path, record)
    return record


def _geometry_inputs_unchanged(manifest, report):
    source, record = _json_snapshot(manifest)
    if record != report['sourceManifest']:
        raise ValueError('The geometry manifest changed before publication.')
    input_path = _file(manifest.parent, source.get('inputManifest'), comparison.MAX_JSON_BYTES)
    current = _validate_input_manifest(input_path, report['sceneId'], report['inputSha256'])
    if current != report['inputManifest']:
        raise ValueError('The staged input manifest changed before publication.')
    _unchanged(_file(manifest.parent, report['observableRegion']['path'], comparison.MAX_JSON_BYTES),
               report['observableRegion'])
    for label in ('reference', 'candidate'):
        for record in report[label]['files'].values():
            _unchanged(_file(manifest.parent, record['path'], MAX_ARRAY_BYTES), record)


def geometry_diagnostic(*, manifest):
    """F-score on provided metric point samples and provided observable-region masks.

    No fit, ICP, scale adjustment, official surface sampling or visibility inference.
    The output deliberately cannot be presented as an official aspect score.
    """
    import numpy as np
    started = time.monotonic()
    manifest = comparison.regular_source(manifest, limit=comparison.MAX_JSON_BYTES)
    source, original = _json_snapshot(manifest)
    if not isinstance(source, dict) or source.get('schema') != GEOMETRY_SCHEMA:
        raise ValueError(f'Use {GEOMETRY_SCHEMA}.')
    scene = _identifier(source.get('sceneId'), 'sceneId')
    if source.get('units') != 'm' or source.get('alignment') != 'none':
        raise ValueError('Geometry must already share a metric frame; automatic alignment is not allowed.')
    coordinate_frame = _text(source.get('coordinateFrame'), 'coordinateFrame')
    input_sha = _sha256(source.get('inputSha256'), 'inputSha256')
    input_path = _file(manifest.parent, source.get('inputManifest'), comparison.MAX_JSON_BYTES)
    input_record = _validate_input_manifest(input_path, scene, input_sha)
    region = source.get('observableRegion')
    if not isinstance(region, dict) or set(region) != {'path', 'sha256'}:
        raise ValueError('Supply the independent shared observable-region record and its digest.')
    region_path = _file(manifest.parent, region['path'], comparison.MAX_JSON_BYTES)
    region_sha = _sha256(region['sha256'], 'observableRegion sha256')
    region_record, region_file_record = _json_snapshot(region_path)
    if region_file_record['sha256'] != region_sha:
        raise ValueError('Observable-region record does not match its declared SHA-256.')
    if (not isinstance(region_record, dict) or region_record.get('inputSha256') != input_sha
            or region_record.get('sceneId') != scene or region_record.get('coordinateFrame') != coordinate_frame):
        raise ValueError('Observable region must be bound to the same input manifest, scene and coordinate frame.')
    reference, ref_files, ref_total = _point_samples(manifest.parent, source.get('reference'), 'reference')
    candidate, pred_files, pred_total = _point_samples(manifest.parent, source.get('candidate'), 'candidate')
    if not len(reference):
        raise ValueError('No observed reference surface: geometry is unavailable, not a zero-error result.')
    if len(candidate):
        try:
            import scipy.spatial  # noqa: F401
        except ImportError:
            if len(reference) * len(candidate) > 5_000_000:
                raise ValueError('Install SciPy for this point count; bounded NumPy fallback would be too large.')
        accuracy = nearest_distances(candidate, reference)
        coverage = nearest_distances(reference, candidate)
        precision = float((accuracy < .05).mean())
        recall = float((coverage < .05).mean())
        distance = {'medianMetres': float(np.median(accuracy)), 'p95Metres': float(np.percentile(accuracy, 95))}
    else:
        precision = recall = 0.
        distance = {'medianMetres': None, 'p95Metres': None}
    f_score = 2 * precision * recall / (precision + recall) if precision + recall else 0.
    if comparison.sha(manifest) != original['sha256'] or comparison.sha(region_path) != region_sha:
        raise ValueError('Geometry protocol inputs changed during scoring.')
    report = {
        'schema': 'brainsnn.agent-recon-geometry-diagnostic.v1', 'sceneId': scene,
        'inputSha256': input_sha, 'inputManifest': input_record, 'sourceManifest': original,
        'coordinateFrame': coordinate_frame, 'units': 'm', 'alignment': 'none',
        'observableRegion': {**region_file_record, 'path': region['path']},
        'reference': {'files': ref_files, 'pointsBeforeCrop': ref_total, 'observedPoints': len(reference)},
        'candidate': {'files': pred_files, 'pointsBeforeCrop': pred_total, 'observedPoints': len(candidate)},
        'localGeometry': {'thresholdMetres': .05, 'comparison': 'strictly-less-than',
                          'precision': precision, 'recall': recall, 'fScore': f_score,
                          'candidateToReferenceDistance': distance},
        'samplingAndVisibilityVerified': False,
        'scope': 'Diagnostic on operator-supplied point samples and masks; no official sampling or visibility implementation.',
        'officialScores': {key: None for key in ('geometry', 'objectMatching', 'layout', 'visualFidelity', 'physicalStability', 'overall')},
        'unavailableReason': 'Official evaluator and reference assets were not run. Missing aspects are not zero scores.',
        'diagnosticWallSeconds': time.monotonic() - started,
        'reconstructionWallSeconds': None, 'apiCostUsd': None,
        'officialEvaluationExecuted': False, 'leaderboardEligible': False,
        'surveyAccuracyValidated': False, 'physicalRobotValidated': False}
    _geometry_inputs_unchanged(manifest, report)
    return report


def _glb_structure(path, objects):
    """Reuse the native triangle validator, then check explicit disjoint object groups."""
    from robotics.world_worker.mesh_views import load_mesh
    raw = path.read_bytes()
    if len(raw) < 20 or len(raw) > 50 * 1024**2:
        raise ValueError('Use a nonempty, bounded GLB 2.0 file.')
    magic, version, length, size, chunk = struct.unpack_from('<4sIIII', raw)
    if ((magic, version, length, chunk) != (b'glTF', 2, len(raw), 0x4e4f534a)
            or size > len(raw) - 20):
        raise ValueError('Invalid GLB 2.0 container.')
    document = _json_line(raw[20:20 + size].decode('utf-8'))
    nodes, scenes = document.get('nodes'), document.get('scenes')
    if (not isinstance(document.get('asset'), dict) or document['asset'].get('version') != '2.0'
            or not isinstance(nodes, list) or not 1 <= len(nodes) <= 10_000
            or not isinstance(scenes, list) or len(scenes) != 1 or not isinstance(scenes[0], dict)
            or document.get('scene', 0) != 0):
        raise ValueError('This local packager requires one explicit static GLB scene and bounded nodes.')
    children, parent = {}, {}
    for index, node in enumerate(nodes):
        if not isinstance(node, dict):
            raise ValueError('GLB nodes must be objects.')
        entries = node.get('children', [])
        if (not isinstance(entries, list) or any(type(child) is not int for child in entries)
                or len(set(entries)) != len(entries)):
            raise ValueError('GLB node children must be a unique list.')
        for child in entries:
            if type(child) is not int or not 0 <= child < len(nodes) or child in parent:
                raise ValueError('GLB nodes must have at most one parent and valid child indices.')
            parent[child] = index
        children[index] = entries
    roots = scenes[0].get('nodes')
    if (not isinstance(roots, list) or not roots or any(type(i) is not int for i in roots) or len(set(roots)) != len(roots)
            or any(type(i) is not int or not 0 <= i < len(nodes) or i in parent for i in roots)):
        raise ValueError('GLB scene roots must be distinct, valid and parentless.')
    active, stack = set(), list(roots)
    while stack:
        index = stack.pop()
        if index in active:
            raise ValueError('GLB node graph must be acyclic and unambiguous.')
        active.add(index)
        stack.extend(children[index])
    if active != set(range(len(nodes))):
        raise ValueError('Inactive, cyclic or unreachable GLB nodes are not accepted by this packager.')
    mesh_nodes = {i for i, node in enumerate(nodes) if 'mesh' in node}
    if not isinstance(objects, list) or not 1 <= len(objects) <= len(nodes):
        raise ValueError('Explicit physical-object roots are required; geometry does not infer object identities.')
    covered, identifiers, object_roots, groups = set(), set(), set(), []
    for item in objects:
        if not isinstance(item, dict) or set(item) != {'id', 'rootNode'}:
            raise ValueError('Each physical object needs id and rootNode.')
        identifier = _identifier(item['id'], 'physical-object id')
        root = item['rootNode']
        if (identifier in identifiers or type(root) is not int or root not in active or root in object_roots):
            raise ValueError('Physical-object identifiers and roots must be distinct and in the active scene.')
        identifiers.add(identifier)
        object_roots.add(root)
        _text(nodes[root].get('name'), 'physical-object root name')
        parts, pending = set(), [root]
        while pending:
            index = pending.pop()
            if index in mesh_nodes:
                parts.add(index)
            pending.extend(children[index])
        if not parts or covered & parts:
            raise ValueError('Physical-object mesh groups must be nonempty and disjoint.')
        if len(parts) > 1 and root in mesh_nodes:
            raise ValueError('Several physical-object parts must be grouped under an empty parent node.')
        if root not in mesh_nodes and 'camera' in nodes[root]:
            raise ValueError('A physical-object group must use an empty node, not a camera.')
        covered.update(parts)
        groups.append({'id': identifier, 'rootNode': root, 'name': nodes[root]['name'], 'meshParts': sorted(parts)})
    if covered != mesh_nodes:
        raise ValueError('Every active mesh node must belong to exactly one declared physical-object group.')
    materials = document.get('materials', [])
    meshes = document.get('meshes')
    if (not isinstance(materials, list) or not materials or any(not isinstance(m, dict) for m in materials)
            or not isinstance(meshes, list) or not meshes):
        raise ValueError('GLB meshes and materials must be nonempty arrays of objects.')
    for mesh in meshes:
        if not isinstance(mesh, dict) or not isinstance(mesh.get('primitives'), list) or not mesh['primitives']:
            raise ValueError('Each GLB mesh needs explicit primitives.')
        for part in mesh.get('primitives', []):
            if not isinstance(part, dict):
                raise ValueError('Each GLB primitive must be an object.')
            material = part.get('material')
            if type(material) is not int or not 0 <= material < len(materials):
                raise ValueError('Every mesh primitive needs an explicit valid material.')
    triangles, source = load_mesh(path)
    if hashlib.sha256(raw).hexdigest() != source['sha256']:
        raise ValueError('GLB changed during structural validation.')
    return {'source': source, 'triangles': len(triangles), 'objectGroups': groups,
            'structuralGroupingValidated': True, 'physicalObjectIdentityVerified': False,
            'blender52ImportVerified': False, 'cyclesRenderingVerified': False,
            'coordinateFrameVerified': False}


def _log_blobs(path, expected_log=None):
    """Collect only explicitly referenced, content-addressed image blobs; never walk a folder."""
    paths = set()
    def add(value):
        if not isinstance(value, str) or not re.fullmatch(r'blobs/[a-f0-9]{64}\.(png|jpg|jpeg|webp)', value):
            raise ValueError('Log blob paths must be relative, content-addressed images inside blobs/.')
        paths.add(value)
    log_bytes, log_record = _snapshot_file(path, MAX_LOG_BYTES)
    if expected_log is not None and log_record != expected_log:
        raise ValueError('The image-blob list must come from the exact reviewed run log bytes.')
    read_bytes = 0
    with BytesIO(log_bytes) as stream:
        while True:
            line = stream.readline(MAX_LOG_LINE_BYTES + 1)
            if not line:
                break
            read_bytes += len(line)
            if len(line) > MAX_LOG_LINE_BYTES or read_bytes > MAX_LOG_BYTES:
                raise ValueError('The submission log exceeds its byte budget.')
            row = _json_line(line)
            pending = [row]
            while pending:
                value = pending.pop()
                if isinstance(value, dict):
                    if value.get('type') in ('image_url', 'input_image') or 'image_url' in value:
                        raise ValueError('Convert log image references to the published blobs/<sha256> format.')
                    if value.get('type') == 'image':
                        if set(value) != {'type', 'path'}:
                            raise ValueError('Log images need only type and their content-addressed blob path.')
                        add(value['path'])
                    if value.get('type') in ('tool', 'harness') and 'images' in value:
                        if not isinstance(value['images'], list):
                            raise ValueError('Log output images must be a list of content-addressed blob paths.')
                        for relative in value['images']:
                            add(relative)
                    pending.extend(value.values())
                elif isinstance(value, list):
                    pending.extend(value)
    if len(paths) > 4096:
        raise ValueError('The submission log references too many image blobs.')
    result = []
    for relative in sorted(paths):
        source = _file(path.parent, relative, MAX_IMAGE_BYTES)
        raw, record = _snapshot_file(source, MAX_IMAGE_BYTES, relative)
        if source.stem != record['sha256']:
            raise ValueError('Log image blob filename does not match its file-byte SHA-256.')
        from PIL import Image
        expected = {'.png': 'PNG', '.jpg': 'JPEG', '.jpeg': 'JPEG', '.webp': 'WEBP'}[source.suffix.lower()]
        with Image.open(BytesIO(raw)) as raster:
            if raster.format != expected or raster.width * raster.height > 64_000_000:
                raise ValueError('A log image blob has a wrong format or exceeds the raster budget.')
            raster.verify()
        result.append((source, record))
    _unchanged(path, log_record)
    return result


def package_bundle(*, manifest, out):
    """Create a local GLB submission ZIP from individually validated, allowlisted files."""
    manifest = comparison.regular_source(manifest, limit=comparison.MAX_JSON_BYTES)
    source, source_record = _json_snapshot(manifest)
    if not isinstance(source, dict) or source.get('schema') != BUNDLE_SCHEMA:
        raise ValueError(f'Use {BUNDLE_SCHEMA}.')
    scene = _identifier(source.get('sceneId'), 'sceneId')
    digest = _sha256(source.get('inputSha256'), 'inputSha256')
    input_path = _file(manifest.parent, source.get('inputManifest'), comparison.MAX_JSON_BYTES)
    input_record = _validate_input_manifest(input_path, scene, digest)
    alignment = _text(source.get('frameProvenance'), 'frameProvenance', 400)
    method = source.get('method')
    if not isinstance(method, dict) or set(method) != {'name', 'revision'}:
        raise ValueError('Declare the method name and immutable source revision.')
    _text(method['name'], 'method name')
    if not isinstance(method['revision'], str) or not re.fullmatch(r'[a-f0-9]{40}|[a-f0-9]{64}', method['revision']):
        raise ValueError('Method revision must be a complete lowercase Git commit or source SHA-256.')
    scene_path = _file(manifest.parent, source.get('scene'), 50 * 1024**2)
    if scene_path.suffix.lower() != '.glb':
        raise ValueError('This packager validates self-contained static GLB only; .blend requires a separate Blender 5.2 audit.')
    structure = _glb_structure(scene_path, source.get('objects'))
    log_path = _file(manifest.parent, source.get('log'), MAX_LOG_BYTES)
    log_review = inspect_log(log=log_path, scene=scene)
    blobs = _log_blobs(log_path, expected_log=log_review['log'])
    files = [(scene_path, {'path': 'scene.glb', 'sha256': structure['source']['sha256'], 'bytes': structure['source']['bytes']}),
             (log_path, {**log_review['log'], 'path': 'log.jsonl'}), *blobs]
    if sum(record['bytes'] for _, record in files) > 256 * 1024**2:
        raise ValueError('The local submission exceeds its 256 MiB byte budget.')
    out = Path(out)
    if out.is_symlink() or out.exists() or out.resolve().is_relative_to(input_path.parent.resolve()):
        raise ValueError('Use a new archive path outside the agent input directory.')
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(prefix='.arena-', dir=out.parent, delete=False) as stream:
            temporary = Path(stream.name)
        with zipfile.ZipFile(temporary, mode='w', compression=zipfile.ZIP_DEFLATED) as archive:
            for path, record in files:
                raw = path.read_bytes()
                if len(raw) != record['bytes'] or hashlib.sha256(raw).hexdigest() != record['sha256']:
                    raise ValueError('A submission file changed during packaging.')
                archive.writestr(f'{scene}/{record["path"]}', raw)
        if comparison.sha(manifest) != source_record['sha256']:
            raise ValueError('The submission manifest changed during packaging.')
        if _validate_input_manifest(input_path, scene, digest) != input_record:
            raise ValueError('The staged input manifest changed during packaging.')
        for path, record in files:
            _unchanged(path, record)
        os.link(temporary, out)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
    return {'schema': 'brainsnn.agent-recon-bundle-review.v1', 'sceneId': scene,
            'inputSha256': digest, 'inputManifest': input_record, 'sourceManifest': source_record,
            'archive': _record(out), 'files': [record for _, record in files],
            'method': method, 'frameProvenance': alignment, 'structure': structure, 'runLog': log_review,
            'sourceDirectoriesCopied': False, 'unlistedFilesIncluded': False,
            'inputUseAttested': False,
            'scope': 'Local static GLB and public log-protocol validation. Physical object identity, imported frame and rendering need native review.',
            'submissionPerformed': False, 'officialEvaluationExecuted': False, 'leaderboardEligible': False}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    commands.add_parser('status', help='Print the dated source and release audit.')
    stage = commands.add_parser('stage', help='Stage only normalized, explicitly selected local inputs.')
    stage.add_argument('--manifest', type=Path, required=True)
    stage.add_argument('--out', type=Path, required=True)
    stage.add_argument('--audit', type=Path, required=True)
    logs = commands.add_parser('log', help='Review the public arena_vlm_log/v1 cost fields.')
    logs.add_argument('--log', type=Path, required=True)
    logs.add_argument('--scene')
    logs.add_argument('--out', type=Path, required=True)
    geometry = commands.add_parser('geometry', help='Compute a separate local geometry diagnostic.')
    geometry.add_argument('--manifest', type=Path, required=True)
    geometry.add_argument('--out', type=Path, required=True)
    bundle = commands.add_parser('bundle', help='Validate named GLB groups and package a local submission ZIP.')
    bundle.add_argument('--manifest', type=Path, required=True)
    bundle.add_argument('--out', type=Path, required=True)
    bundle.add_argument('--report', type=Path, required=True)
    args = parser.parse_args(argv)
    try:
        if args.command == 'status':
            print(json.dumps(protocol(), indent=2, allow_nan=False))
        elif args.command == 'stage':
            stage_inputs(manifest=args.manifest, out=args.out, audit=args.audit)
            print(str(args.audit.resolve()))
        elif args.command == 'bundle':
            if args.report.exists() or args.report.is_symlink():
                raise ValueError('Use a new bundle report path.')
            if args.report.resolve() == args.out.resolve():
                raise ValueError('The bundle report and ZIP must have different output paths.')
            report = package_bundle(manifest=args.manifest, out=args.out)
            _new_json(args.report, report)
            print(str(args.report.resolve()))
        else:
            report = (inspect_log(log=args.log, scene=args.scene) if args.command == 'log'
                      else geometry_diagnostic(manifest=args.manifest))
            check = (lambda: _unchanged(args.log, report['log'])) if args.command == 'log' else (
                lambda: _geometry_inputs_unchanged(args.manifest.resolve(), report))
            _new_json(args.out, report, before_publish=check)
            print(str(args.out.resolve()))
    except (ValueError, OSError, RuntimeError, ImportError, OverflowError, TypeError, RecursionError, struct.error) as error:
        print(f'AgentReconArena bridge error: {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
