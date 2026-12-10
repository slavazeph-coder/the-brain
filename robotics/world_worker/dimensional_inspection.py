"""Source-bound local dimensional inspection of full-resolution registered point-cloud regions.

  python robotics/world_worker/dimensional_inspection.py --manifest inspection.json --out report.json
  python robotics/world_worker/dimensional_inspection.py --replay report.json --out replay.json

PLY/LAS/LAZ/E57 use survey_cloud's native readers, never its thinning or scene hand-off. Only the
operator-declared scale and up-axis conversion are applied. Metric JSON already holds Y-up metres.
Every finite source row in each closed ROI participates in its fit. A region above the memory budget
is refused, not sampled. Fit residuals describe this data; uncertainty is a separate operator input.
Neither numerical conformance nor a reproducible report establishes physical validation/certification.
"""
from __future__ import annotations

import argparse
import copy
import hashlib
import json
import math
import os
from pathlib import Path
import re
import struct
import sys
import tempfile

import numpy as np
import scipy
from scipy.optimize import least_squares

try:
    from . import survey_cloud
except ImportError:
    import survey_cloud


ENGINE = 'brainsnn-dimensional-inspection-1'
MANIFEST_SCHEMA = 'brainsnn.dimensional-inspection-manifest.v1'
REPORT_SCHEMA = 'brainsnn.dimensional-inspection.v1'
REPLAY_SCHEMA = 'brainsnn.dimensional-inspection-replay.v1'
MAX_MANIFEST_BYTES = 256 * 1024
MAX_REPORT_BYTES = 16 * 1024 * 1024
MAX_JSON_SOURCE_BYTES = 128 * 1024 * 1024
MAX_SOURCE_BYTES = 16 * 1024 ** 3
MAX_FEATURES = 32
MAX_MEASUREMENTS = 64
MAX_FEATURE_POINTS = 100_000
MAX_TOTAL_SELECTED_POINTS = 250_000
PREVIEW_POINTS = 64
ANGULAR_BINS = 24
MAX_CONDITION = 1_000_000.0
MAX_NORMAL_CONDITION = 10.0
MIN_POINTS = {'plane': 12, 'circle': 16, 'cylinder': 32}
SHA = re.compile(r'^[0-9a-f]{64}$')
IDENTIFIER = re.compile(r'^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$')
KEY = re.compile(r'^[A-Za-z][A-Za-z0-9_-]*$')


def _strict_json(text):
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                raise ValueError(f'Duplicate JSON key: {key}.')
            result[key] = value
        return result

    return json.loads(text, object_pairs_hook=pairs,
                      parse_constant=lambda value: (_ for _ in ()).throw(ValueError(f'Non-finite JSON number: {value}.')))


def _bounded_bytes(path, limit, label):
    """Read one bounded byte snapshot; a racing stat/read cannot bypass its byte limit."""
    with Path(path).open('rb') as stream:
        snapshot = stream.read(limit + 1)
    if len(snapshot) > limit:
        raise ValueError(f'The {label} exceeds its size limit.')
    return snapshot


def _verify_manifest_snapshot(path, expected_sha256):
    snapshot = _bounded_bytes(path, MAX_MANIFEST_BYTES, 'manifest')
    if hashlib.sha256(snapshot).hexdigest() != expected_sha256:
        raise ValueError('The original manifest changed before report publication.')


def canonical_inspection_json(value):
    """Cross-language digest encoding: numbers are big-endian IEEE754 hex, sorted ASCII object keys.

    Encoding affects hashing only. The reserved $f64 key cannot occur in input objects, so a user
    object cannot impersonate an encoded number. Integer values must be exactly representable.
    """
    def encode(item):
        if item is None or isinstance(item, (str, bool)):
            return item
        if type(item) in (float, int):
            if not math.isfinite(item) or (type(item) is int and abs(item) > 2 ** 53 - 1):
                raise ValueError('Digest numbers must be finite, exactly representable JSON numbers.')
            # Ordinary JSON writers normalize negative zero inconsistently; its numeric value is zero.
            number = float(item) if item != 0 else 0.0
            return {'$f64': struct.pack('>d', number).hex()}
        if isinstance(item, list):
            return [encode(child) for child in item]
        if isinstance(item, dict):
            if any(not isinstance(key, str) or not KEY.fullmatch(key) for key in item):
                raise ValueError('Inspection object keys must be ASCII schema keys; $f64 is reserved.')
            return {key: encode(item[key]) for key in sorted(item)}
        raise ValueError('Inspection data must contain only JSON values.')

    return json.dumps(encode(value), ensure_ascii=False, separators=(',', ':'), allow_nan=False)


def digest(value):
    return hashlib.sha256(canonical_inspection_json(value).encode('utf-8')).hexdigest()


def _number(value, name, *, minimum=None, maximum=None):
    if type(value) not in (int, float) or not math.isfinite(value):
        raise ValueError(f'{name} must be a finite number.')
    if minimum is not None and value < minimum or maximum is not None and value > maximum:
        raise ValueError(f'{name} is outside its permitted range.')
    return float(value)


def _text(value, name, limit=256):
    if not isinstance(value, str) or not value.strip() or len(value) > limit:
        raise ValueError(f'{name} must be a nonempty string of at most {limit} characters.')
    return value


def _sha(value, name):
    if not isinstance(value, str) or not SHA.fullmatch(value):
        raise ValueError(f'{name} must be a lowercase SHA-256 digest.')
    return value


def _vector(value, name):
    if not isinstance(value, list) or len(value) != 3:
        raise ValueError(f'{name} must hold three coordinates.')
    return np.array([_number(v, name, minimum=-1e12, maximum=1e12) for v in value], dtype=np.float64)


def _path(value, base_dir):
    path = Path(_text(value, 'Local source path', 4096)).expanduser()
    return (path if path.is_absolute() else Path(base_dir) / path).resolve()


def _validate_manifest(manifest):
    if not isinstance(manifest, dict) or manifest.get('schema') != MANIFEST_SCHEMA:
        raise ValueError(f'Expected {MANIFEST_SCHEMA}.')
    if len(json.dumps(manifest, allow_nan=False).encode()) > MAX_MANIFEST_BYTES:
        raise ValueError('The manifest exceeds its size limit.')
    digest(manifest)  # Also rejects non-finite numbers, reserved keys and unsupported JSON values.
    source = manifest.get('source')
    if not isinstance(source, dict):
        raise ValueError('The manifest needs a source.')
    _text(source.get('path'), 'Source path', 4096)
    _sha(source.get('sha256'), 'Source sha256')
    if source.get('registered') is not True:
        raise ValueError('The source must be explicitly declared registered.')
    if source.get('units') != 'm' or source.get('coordinateFrame') != 'right-handed-y-up':
        raise ValueError('Inspection ROI coordinates must use metres and right-handed-y-up.')
    if source.get('inputUpAxis') not in ('y', 'z'):
        raise ValueError('Declare inputUpAxis y or z.')
    _number(source.get('metresPerUnit'), 'metresPerUnit', minimum=1e-12, maximum=1e6)
    if 'evidenceBasis' in source:
        _text(source['evidenceBasis'], 'evidenceBasis', 128)
    reference = manifest.get('reference')
    if not isinstance(reference, dict) or reference.get('frozen') is not True:
        raise ValueError('A frozen reference declaration is required before fitting.')
    _text(reference.get('id'), 'Reference id')
    _text(reference.get('revision'), 'Reference revision')
    _sha(reference.get('sha256'), 'Reference sha256')
    if reference['sha256'] == source['sha256']:
        raise ValueError('A frozen reference must not reuse the inspected source bytes as its reference evidence.')
    if 'path' in reference:
        _text(reference['path'], 'Reference path', 4096)
    features = manifest.get('features')
    if not isinstance(features, list) or not 1 <= len(features) <= MAX_FEATURES:
        raise ValueError(f'Declare between 1 and {MAX_FEATURES} features.')
    ids = {}
    for feature in features:
        if not isinstance(feature, dict) or not isinstance(feature.get('id'), str) or not IDENTIFIER.fullmatch(feature['id']):
            raise ValueError('Feature ids must be short ASCII identifiers.')
        if feature['id'] in ids:
            raise ValueError('Feature ids must be unique.')
        if feature.get('kind') not in MIN_POINTS:
            raise ValueError('Feature kind must be plane, circle or cylinder.')
        ids[feature['id']] = feature['kind']
        roi = feature.get('roi')
        if not isinstance(roi, dict):
            raise ValueError('Each feature needs a declared ROI.')
        lower, upper = _vector(roi.get('min'), 'ROI min'), _vector(roi.get('max'), 'ROI max')
        if np.any(lower > upper):
            raise ValueError('ROI min must not exceed max.')
        settings = feature.get('settings')
        if not isinstance(settings, dict):
            raise ValueError('Each feature needs residual thresholds declared before fitting.')
        for key in ('maxRmsResidualMetres', 'maxP95ResidualMetres'):
            _number(settings.get(key), key, minimum=0, maximum=1e6)
        for key in ('minSpanMetres', 'minAxialSpanMetres'):
            if key in settings:
                _number(settings[key], key, minimum=1e-12, maximum=1e6)
        if 'minCoverageDegrees' in settings:
            _number(settings['minCoverageDegrees'], 'minCoverageDegrees', minimum=180, maximum=360)
    measurements = manifest.get('measurements')
    if not isinstance(measurements, list) or not 1 <= len(measurements) <= MAX_MEASUREMENTS:
        raise ValueError(f'Declare between 1 and {MAX_MEASUREMENTS} measurements.')
    measurement_ids = set()
    for item in measurements:
        if not isinstance(item, dict) or not isinstance(item.get('id'), str) or not IDENTIFIER.fullmatch(item['id']):
            raise ValueError('Measurement ids must be short ASCII identifiers.')
        if item['id'] in measurement_ids:
            raise ValueError('Measurement ids must be unique.')
        measurement_ids.add(item['id'])
        kind = item.get('kind')
        names = item.get('features')
        count = 1 if kind == 'diameter' else 2
        if kind not in ('diameter', 'center-distance', 'axis-angle', 'plane-separation'):
            raise ValueError('Unsupported measurement kind.')
        if not isinstance(names, list) or len(names) != count or any(name not in ids for name in names):
            raise ValueError('Measurement features must refer to the required existing features.')
        if len(set(names)) != len(names):
            raise ValueError('A two-feature measurement needs distinct features.')
        if kind == 'diameter' and ids[names[0]] not in ('circle', 'cylinder'):
            raise ValueError('Diameter requires a circle or cylinder.')
        if kind == 'center-distance' and any(ids[name] != 'circle' for name in names):
            raise ValueError('Center-distance requires circles with geometrically defined centres.')
        if kind == 'plane-separation' and any(ids[name] != 'plane' for name in names):
            raise ValueError('Plane-separation requires two planes.')
        nominal = _number(item.get('nominal'), 'Nominal', minimum=0, maximum=1e12)
        if kind == 'axis-angle' and nominal > 90:
            raise ValueError('An undirected axis-angle nominal is between 0 and 90 degrees.')
        tolerance = item.get('tolerance')
        if not isinstance(tolerance, dict):
            raise ValueError('Each measurement needs a predeclared tolerance.')
        _number(tolerance.get('lower'), 'Lower tolerance', minimum=-1e12, maximum=0)
        _number(tolerance.get('upper'), 'Upper tolerance', minimum=0, maximum=1e12)
        if 'parallelismToleranceDegrees' in item:
            _number(item['parallelismToleranceDegrees'], 'Parallelism tolerance', minimum=0, maximum=1)
        # Validate declared uncertainty now, before the source is opened. Missing/insufficient evidence
        # is represented as indeterminate; malformed arithmetic is a refused manifest.
        _uncertainty(item.get('uncertainty'))
    return manifest


def _settings_digest(manifest):
    return digest({'engine': ENGINE, 'features': manifest['features'], 'measurements': manifest['measurements'],
                   'reference': manifest['reference']})


def _snapshot(path, target, expected):
    total, sha = 0, hashlib.sha256()
    with path.open('rb') as source, target.open('xb') as destination:
        for block in iter(lambda: source.read(8 * 1024 ** 2), b''):
            total += len(block)
            if total > MAX_SOURCE_BYTES:
                raise ValueError('The source exceeds the inspection byte limit.')
            sha.update(block)
            destination.write(block)
    if sha.hexdigest() != expected:
        raise ValueError('Source SHA-256 does not match the frozen manifest.')
    return total


def _json_chunks(path, source):
    if path.stat().st_size > MAX_JSON_SOURCE_BYTES:
        raise ValueError('Metric JSON exceeds the native inspection size limit; use a binary scan format.')
    data = _strict_json(path.read_text(encoding='utf-8'))
    if not isinstance(data, dict) or data.get('units') != 'm' or data.get('coordinateFrame') != 'right-handed-y-up':
        raise ValueError('Metric JSON must explicitly declare units m and coordinateFrame right-handed-y-up.')
    if source['inputUpAxis'] != 'y' or source['metresPerUnit'] != 1:
        raise ValueError('Metric JSON is already canonical: inputUpAxis y and metresPerUnit 1 are required.')
    rows = data.get('points')
    if not isinstance(rows, list) or len(rows) > survey_cloud.MAX_POINTS:
        raise ValueError('Metric JSON needs a bounded points array.')
    # Existing survey JSON may carry RGB after XYZ; those values are irrelevant to geometry.
    for start in range(0, len(rows), min(survey_cloud.CHUNK, 100_000)):
        block = rows[start:start + min(survey_cloud.CHUNK, 100_000)]
        if any(not isinstance(row, list) or len(row) < 3 or
               any(type(value) not in (int, float) or not math.isfinite(value) for value in row[:3]) for row in block):
            raise ValueError('Metric JSON points need three finite numeric coordinates per row.')
        yield np.array([row[:3] for row in block], dtype=np.float64), None


def _rows_and_points(snapshot, source, features):
    suffix = snapshot.suffix.lower()
    if suffix == '.json':
        chunks = _json_chunks(snapshot, source)
    elif suffix in survey_cloud.READERS:
        chunks = survey_cloud.READERS[suffix](snapshot)
    else:
        raise ValueError('Inspection sources must be PLY, LAS, LAZ, E57 or metric JSON.')
    collected = {item['id']: {'points': [], 'ids': [], 'count': 0} for item in features}
    bounds = {item['id']: (_vector(item['roi']['min'], 'ROI min'), _vector(item['roi']['max'], 'ROI max')) for item in features}
    point_count, bad_rows, aggregate = 0, 0, 0
    for xyz, _rgb in chunks:
        xyz = np.asarray(xyz, dtype=np.float64)
        if xyz.ndim != 2 or xyz.shape[1] != 3:
            raise ValueError('The scan reader returned malformed coordinates.')
        count = len(xyz)
        offset = point_count
        point_count += count
        if point_count > survey_cloud.MAX_POINTS:
            raise ValueError('The scan holds more points than this reader accepts.')
        finite = np.isfinite(xyz).all(axis=1)
        bad_rows += int(np.count_nonzero(~finite))
        xyz = xyz * float(source['metresPerUnit'])
        if source['inputUpAxis'] == 'z':
            xyz = np.stack((xyz[:, 0], xyz[:, 2], -xyz[:, 1]), axis=1)
        if not np.isfinite(xyz[finite]).all() or (np.abs(xyz[finite]) > 1e12).any():
            raise ValueError('Converted source coordinates exceed the supported finite metric range.')
        for name, (lower, upper) in bounds.items():
            selected = finite & np.all(xyz >= lower, axis=1) & np.all(xyz <= upper, axis=1)
            local_ids = np.flatnonzero(selected)
            if not len(local_ids):
                continue
            item = collected[name]
            item['count'] += len(local_ids)
            aggregate += len(local_ids)
            if item['count'] > MAX_FEATURE_POINTS or aggregate > MAX_TOTAL_SELECTED_POINTS:
                raise ValueError('An exact ROI exceeds the full-resolution point budget; narrow its bounds. No sampling was performed.')
            item['points'].append(xyz[local_ids].copy())
            item['ids'].append((local_ids + offset).astype(np.uint64))
    for item in collected.values():
        item['points'] = np.concatenate(item['points']) if item['points'] else np.empty((0, 3), np.float64)
        item['ids'] = np.concatenate(item['ids']) if item['ids'] else np.empty(0, np.uint64)
    return collected, point_count, bad_rows


def _canonical_direction(vector):
    result = np.asarray(vector, dtype=np.float64)
    result = result / np.linalg.norm(result)
    if result[np.argmax(np.abs(result))] < 0:
        result = -result
    return result


def _basis(axis):
    first = np.eye(3)[np.argmin(np.abs(axis))]
    first -= np.dot(first, axis) * axis
    first /= np.linalg.norm(first)
    return first, np.cross(axis, first)


def _angular_support(radial, axis):
    first, second = _basis(axis)
    angles = np.mod(np.arctan2(radial @ second, radial @ first), 2 * math.pi)
    ordered = np.sort(angles)
    gaps = np.diff(np.r_[ordered, ordered[0] + 2 * math.pi])
    coverage = math.degrees(2 * math.pi - float(np.max(gaps)))
    bins = np.floor(angles * ANGULAR_BINS / (2 * math.pi)).astype(int) % ANGULAR_BINS
    return coverage, int(len(np.unique(bins)))


def _condition(jacobian):
    values = np.linalg.svd(jacobian, compute_uv=False)
    return None if values[-1] <= np.finfo(float).eps * values[0] else float(values[0] / values[-1])


def _fit_circle(points, vectors):
    normal = _canonical_direction(vectors[-1])
    first, second = _basis(normal)
    uv = np.stack((points @ first, points @ second), axis=1)
    design = np.c_[2 * uv, np.ones(len(uv))]
    solution, _residuals, rank, _singular = np.linalg.lstsq(design, np.einsum('ij,ij->i', uv, uv), rcond=None)
    radius_squared = solution[2] + np.dot(solution[:2], solution[:2])
    if rank < 3 or radius_squared <= 0:
        raise ValueError('Circle geometry is degenerate.')

    def residual(parameters):
        return np.linalg.norm(uv - parameters[:2], axis=1) - parameters[2]

    def jacobian(parameters):
        relative = parameters[:2] - uv
        distances = np.maximum(np.linalg.norm(relative, axis=1), 1e-15)
        return np.c_[relative / distances[:, None], -np.ones(len(uv))]

    result = least_squares(residual, [*solution[:2], math.sqrt(radius_squared)], jac=jacobian,
                           bounds=([-np.inf, -np.inf, 1e-12], [np.inf, np.inf, np.inf]),
                           max_nfev=160, ftol=1e-12, xtol=1e-12, gtol=1e-12)
    if not result.success:
        raise ValueError('Circle optimization did not converge.')
    center = result.x[0] * first + result.x[1] * second
    relative = points - center
    perpendicular = relative @ normal
    radial = relative - perpendicular[:, None] * normal
    distance = np.linalg.norm(radial, axis=1) - result.x[2]
    residuals = np.hypot(distance, perpendicular)
    coverage, bins = _angular_support(radial, normal)
    return {'center': center, 'normal': normal, 'radiusMetres': float(result.x[2])}, residuals, {
        'conditionNumber': _condition(result.jac), 'angularCoverageDegrees': coverage,
        'angularBinsOccupied': bins, 'angularBinsTotal': ANGULAR_BINS}


def _fit_cylinder(points, vectors):
    """Five-parameter orthogonal least-squares cylinder, three all-point PCA seeds, no trimming.

    Axis direction uses two tangent coordinates; the axis intersects a fixed plane to remove the
    otherwise unidentifiable displacement along itself. Analytic derivatives expose conditioning.
    """
    candidates = []
    for seed in vectors:
        seed = _canonical_direction(seed)
        first, second = _basis(seed)

        def evaluate(parameters):
            axis_raw = seed + parameters[0] * first + parameters[1] * second
            length = np.linalg.norm(axis_raw)
            axis = axis_raw / length
            center = parameters[2] * first + parameters[3] * second
            relative = points - center
            height = relative @ axis
            radial = relative - height[:, None] * axis
            distances = np.linalg.norm(radial, axis=1)
            safe = np.maximum(distances, 1e-15)
            du = (first - axis * np.dot(axis, first)) / length
            dv = (second - axis * np.dot(axis, second)) / length
            jacobian = np.stack((-height * (radial @ du) / safe, -height * (radial @ dv) / safe,
                                 -(radial @ first) / safe, -(radial @ second) / safe,
                                 -np.ones(len(points))), axis=1)
            return distances - parameters[4], jacobian, center, axis

        radial = points - (points @ seed)[:, None] * seed
        initial_radius = max(float(np.mean(np.linalg.norm(radial, axis=1))), 1e-8)
        try:
            result = least_squares(lambda p: evaluate(p)[0], [0., 0., 0., 0., initial_radius],
                                   jac=lambda p: evaluate(p)[1],
                                   bounds=([-4., -4., -1000., -1000., 1e-10], [4., 4., 1000., 1000., 1000.]),
                                   max_nfev=160, ftol=1e-11, xtol=1e-11, gtol=1e-11)
            if not result.success or np.any(result.active_mask):
                continue
            residuals, jacobian, center, axis = evaluate(result.x)
            candidates.append((float(np.dot(residuals, residuals)), center.copy(), axis.copy(),
                               float(result.x[4]), residuals.copy(), _condition(jacobian)))
        except (ValueError, np.linalg.LinAlgError, FloatingPointError):
            continue
    if not candidates:
        raise ValueError('Cylinder optimization did not converge to an interior solution.')
    _, center, axis, radius, residuals, condition = min(candidates, key=lambda item: item[0])
    axis = _canonical_direction(axis)
    # The report's centre is the axis point nearest the observed ROI centroid; an endcap centre
    # is not identified by a cylinder surface. Center-distance therefore accepts circles only.
    center -= np.dot(center, axis) * axis
    relative = points - center
    height = relative @ axis
    radial = relative - height[:, None] * axis
    coverage, bins = _angular_support(radial, axis)
    return {'center': center, 'axis': axis, 'radiusMetres': radius}, np.abs(residuals), {
        'conditionNumber': condition, 'angularCoverageDegrees': coverage,
        'angularBinsOccupied': bins, 'angularBinsTotal': ANGULAR_BINS,
        'axialSpanMetres': float(np.ptp(height))}


def fit_feature(points, feature):
    """Return a diagnostic fit and explicit quality gates, using every provided Float64 point."""
    points = np.asarray(points, dtype=np.float64)
    kind, settings = feature['kind'], feature['settings']
    quality = {'accepted': False, 'reasons': [], 'pointCount': len(points), 'rmsResidualMetres': None,
               'p95ResidualMetres': None, 'maxResidualMetres': None, 'spanMetres': [0., 0., 0.],
               'conditionNumber': None}
    if kind in ('plane', 'circle'):
        quality.update(normalConditionNumber=None, normalIdentifiabilityRatio=None)
    if len(points) < MIN_POINTS[kind]:
        quality['reasons'].append(f'At least {MIN_POINTS[kind]} source rows are required for {kind}.')
        return None, quality
    if not np.isfinite(points).all():
        raise ValueError('Fit inputs must be finite.')
    # Subtract the first source point before the mean to preserve sub-millimetre structure at
    # georeferenced magnitudes. All fitting takes place in this local Float64 frame.
    anchor = points[0]
    local_mean = np.mean(points - anchor, axis=0)
    origin = anchor + local_mean
    centered = (points - anchor) - local_mean
    scale = float(np.sqrt(np.mean(np.einsum('ij,ij->i', centered, centered))))
    numeric_resolution = float(np.spacing(max(1., float(np.max(np.abs(points))))) * 8)
    quality['numericResolutionMetres'] = numeric_resolution
    if scale <= 1e-15:
        quality['reasons'].append('Coincident points do not define a feature.')
        return None, quality
    normalized = centered / scale
    _left, singular, vectors = np.linalg.svd(normalized, full_matrices=False)
    projected_span = np.ptp(centered @ vectors.T, axis=0)
    quality['spanMetres'] = [float(value) for value in projected_span]
    min_span = settings.get('minSpanMetres', .001)
    if singular[1] <= singular[0] * 1e-5 or projected_span[1] < min_span:
        quality['reasons'].append('Feature support is coincident, nearly linear or too narrow.')
    if kind in ('plane', 'circle'):
        # A plane normal is the smallest-variance eigenvector. Its identifiability depends on
        # separation from the next eigenvalue, not merely on two-dimensional point support.
        # Isotropic/thick near-isotropic clouds can otherwise pass loose residual limits while
        # an arbitrary SVD basis manufactures a normal (and consequently a fabricated angle).
        second, smallest = float(singular[1] ** 2), float(singular[2] ** 2)
        gap = max(0., second - smallest)
        if second > 0:
            quality['normalIdentifiabilityRatio'] = gap / second
            if gap > np.finfo(float).eps * second:
                quality['normalConditionNumber'] = second / gap
        if (quality['normalConditionNumber'] is None or
                quality['normalConditionNumber'] > MAX_NORMAL_CONDITION or
                quality['normalIdentifiabilityRatio'] < 1 / MAX_NORMAL_CONDITION):
            quality['reasons'].append('The plane normal is not identifiable: its covariance eigenvalue gap is too small.')
    try:
        if kind == 'plane':
            normal = _canonical_direction(vectors[-1])
            fit = {'center': np.zeros(3), 'normal': normal}
            residuals = np.abs(normalized @ normal)
            details = {'conditionNumber': float(singular[0] / singular[1]) if singular[1] > 0 else None}
        elif kind == 'circle':
            fit, residuals, details = _fit_circle(normalized, vectors)
        else:
            fit, residuals, details = _fit_cylinder(normalized, vectors)
    except (ValueError, np.linalg.LinAlgError, FloatingPointError) as error:
        quality['reasons'].append(str(error))
        return None, quality
    fit['center'] = origin + fit['center'] * scale
    if 'radiusMetres' in fit:
        fit['radiusMetres'] *= scale
    if 'axialSpanMetres' in details:
        details['axialSpanMetres'] *= scale
    residuals *= scale
    quality.update(details)
    quality.update(rmsResidualMetres=float(np.sqrt(np.mean(residuals ** 2))),
                   p95ResidualMetres=float(np.percentile(residuals, 95)),
                   maxResidualMetres=float(np.max(residuals)))
    if quality['conditionNumber'] is None or quality['conditionNumber'] > MAX_CONDITION:
        quality['reasons'].append('The fitted geometry is ill-conditioned.')
    if quality['rmsResidualMetres'] > settings['maxRmsResidualMetres']:
        quality['reasons'].append('RMS residual exceeds its predeclared limit.')
    if quality['p95ResidualMetres'] > settings['maxP95ResidualMetres']:
        quality['reasons'].append('P95 residual exceeds its predeclared limit.')
    if min(settings['maxRmsResidualMetres'], settings['maxP95ResidualMetres']) < numeric_resolution:
        quality['reasons'].append('Declared residual limits are below the coordinate arithmetic resolution.')
    if kind in ('circle', 'cylinder'):
        minimum_coverage = settings.get('minCoverageDegrees', 210.)
        if quality['angularCoverageDegrees'] < minimum_coverage:
            quality['reasons'].append('Angular coverage is below its predeclared limit.')
        needed_bins = max(12, math.ceil(minimum_coverage / 360 * ANGULAR_BINS) - 1)
        if quality['angularBinsOccupied'] < needed_bins:
            quality['reasons'].append('Angular support is too clustered for the declared feature.')
        if fit['radiusMetres'] * 2 < min_span:
            quality['reasons'].append('Fitted diameter is below the minimum feature span.')
    if kind == 'cylinder' and quality['axialSpanMetres'] < settings.get('minAxialSpanMetres', .01):
        quality['reasons'].append('Axial coverage is below its predeclared limit.')
    fit = {key: [float(v) for v in value] if isinstance(value, np.ndarray) else float(value) for key, value in fit.items()}
    if not all(np.isfinite(value).all() for value in fit.values()):
        quality['reasons'].append('Fit produced non-finite values.')
        return None, quality
    quality['accepted'] = not quality['reasons']
    return fit, quality


def _row_evidence(ids, points):
    ranges = []
    for row in ids:
        value = int(row)
        if ranges and value == ranges[-1][1]:
            ranges[-1][1] += 1
        else:
            ranges.append([value, value + 1])
    return {'count': len(ids), 'sha256': hashlib.sha256(ids.astype('<u8').tobytes()).hexdigest(),
            'geometrySha256': hashlib.sha256(points.astype('<f8').tobytes()).hexdigest(), 'ranges': ranges,
            'rowConvention': 'zero-based-decoded-source-row'}


def _uncertainty(declared):
    if declared is None:
        return {'available': False, 'expanded': None, 'basis': None, 'source': 'not-supplied'}, ['No expanded uncertainty was declared.']
    if not isinstance(declared, dict):
        raise ValueError('Uncertainty must be an object.')
    coverage = _number(declared.get('coverageFactor'), 'Uncertainty coverageFactor', minimum=1, maximum=10)
    basis = _text(declared.get('basis'), 'Uncertainty basis', 1000)
    if 'expanded' in declared and 'components' in declared:
        raise ValueError('Choose expanded uncertainty or standard uncertainty components, not both.')
    if 'expanded' in declared:
        expanded = _number(declared['expanded'], 'Expanded uncertainty', minimum=0, maximum=1e12)
        return {'available': True, 'expanded': expanded, 'coverageFactor': coverage, 'basis': basis,
                'source': 'operator-supplied-expanded', 'independentlyVerified': False}, []
    components = declared.get('components')
    if not isinstance(components, list) or not 1 <= len(components) <= 16:
        raise ValueError('An uncertainty budget needs 1 to 16 named standard uncertainty components.')
    names, total = set(), 0.
    for component in components:
        if not isinstance(component, dict):
            raise ValueError('Uncertainty components must be objects.')
        name = _text(component.get('name'), 'Uncertainty component name', 128)
        if name in names:
            raise ValueError('Uncertainty component names must be unique.')
        names.add(name)
        value = _number(component.get('standard'), 'Standard uncertainty', minimum=0, maximum=1e12)
        total += value ** 2
    result = {'available': declared.get('independenceDeclared') is True, 'expanded': None,
              'coverageFactor': coverage, 'basis': basis, 'source': 'operator-supplied-components',
              'components': copy.deepcopy(components), 'independenceDeclared': declared.get('independenceDeclared') is True,
              'independentlyVerified': False}
    if 'correlations' in declared:
        result['available'] = False
        return result, ['Correlated uncertainty budgets are not implemented; supply a justified expanded uncertainty.']
    if not result['available']:
        return result, ['Component independence was not declared; RSS uncertainty cannot be assumed.']
    result['expanded'] = coverage * math.sqrt(total)
    return result, []


def classify_interval(measured, nominal, tolerance, expanded):
    """Guard-band conformance. Boundaries are inclusive; overlapping uncertainty is indeterminate."""
    low, high = measured - expanded, measured + expanded
    accepted_low, accepted_high = nominal + tolerance['lower'], nominal + tolerance['upper']
    if low >= accepted_low and high <= accepted_high:
        return 'pass'
    if high < accepted_low or low > accepted_high:
        return 'fail'
    return 'indeterminate'


def _measurement(item, features):
    selected = [features[name] for name in item['features']]
    uncertainty, reasons = _uncertainty(item.get('uncertainty'))
    for feature in selected:
        if not feature['quality']['accepted']:
            reasons.append(f"Feature {feature['id']} did not pass its fit-quality gates.")
    result = {'id': item['id'], 'kind': item['kind'], 'features': copy.deepcopy(item['features']),
              'units': 'degrees' if item['kind'] == 'axis-angle' else 'm', 'nominal': item['nominal'],
              'tolerance': copy.deepcopy(item['tolerance']), 'measured': None, 'deviation': None,
              'uncertainty': uncertainty, 'interval': None, 'deviationInterval': None,
              'status': 'indeterminate', 'reasons': reasons}
    if any(feature['fit'] is None for feature in selected):
        reasons.append('A required feature has no usable mathematical fit.')
        return result
    fits = [feature['fit'] for feature in selected]
    kind = item['kind']
    if kind == 'diameter':
        measured = 2 * fits[0]['radiusMetres']
    elif kind == 'center-distance':
        measured = float(np.linalg.norm(np.array(fits[1]['center']) - fits[0]['center']))
    else:
        axes = [np.array(fit.get('axis', fit.get('normal')), dtype=np.float64) for fit in fits]
        dot = float(np.clip(np.dot(axes[0], axes[1]), -1., 1.))
        # atan2 preserves angular differences near parallel that acos rounds down to zero.
        angle = math.degrees(math.atan2(float(np.linalg.norm(np.cross(axes[0], axes[1]))), abs(dot)))
        if kind == 'axis-angle':
            measured = angle
        else:
            result['parallelismDegrees'] = angle
            result['parallelismToleranceDegrees'] = item.get('parallelismToleranceDegrees', .1)
            if angle > result['parallelismToleranceDegrees']:
                reasons.append('Planes exceed the declared parallelism limit; a unique separation is unsupported.')
            aligned = axes[1] if dot >= 0 else -axes[1]
            bisector = axes[0] + aligned
            bisector /= np.linalg.norm(bisector)
            measured = abs(float(np.dot(np.array(fits[1]['center']) - fits[0]['center'], bisector)))
            result['definition'] = 'centroid separation projected onto the aligned normal bisector'
    result.update(measured=measured, deviation=measured - item['nominal'])
    if uncertainty['available']:
        expanded = uncertainty['expanded']
        result['interval'] = [measured - expanded, measured + expanded]
        result['deviationInterval'] = [result['deviation'] - expanded, result['deviation'] + expanded]
        if not reasons:
            result['status'] = classify_interval(measured, item['nominal'], item['tolerance'], expanded)
            if result['status'] == 'indeterminate':
                reasons.append('The declared uncertainty interval overlaps a tolerance boundary.')
            elif result['status'] == 'fail':
                reasons.append('The declared uncertainty interval is wholly outside the tolerance interval.')
    return result


def inspect_manifest(manifest, base_dir=None):
    """Compute a deterministic report from a frozen declaration and a verified source snapshot.

    A report includes every selected source row as compact ranges and only a small display preview.
    All limits, nominal values and uncertainty declarations are part of the manifest/settings digests.
    """
    manifest = copy.deepcopy(_validate_manifest(manifest))
    base_dir = Path(base_dir or Path.cwd()).resolve()
    source = manifest['source']
    original = _path(source['path'], base_dir)
    if original.suffix.lower() not in (*survey_cloud.READERS, '.json'):
        raise ValueError('Inspection sources must be PLY, LAS, LAZ, E57 or metric JSON.')
    reference = copy.deepcopy(manifest['reference'])
    reference_path = _path(reference['path'], base_dir) if 'path' in reference else None
    if reference_path and survey_cloud.file_sha256(reference_path) != reference['sha256']:
        raise ValueError('Frozen reference SHA-256 does not match its actual file bytes.')
    reference['binding'] = 'verified-local-file-bytes' if reference_path else 'operator-declared-reference-identity'
    reference['independentlyAuthenticated'] = False
    with tempfile.TemporaryDirectory(prefix='brainsnn-inspection-') as directory:
        snapshot = Path(directory) / ('source' + original.suffix.lower())
        byte_count = _snapshot(original, snapshot, source['sha256'])
        regions, point_count, bad_rows = _rows_and_points(snapshot, source, manifest['features'])
        features = []
        for declaration in manifest['features']:
            region = regions[declaration['id']]
            points, ids = region['points'], region['ids']
            fit, quality = fit_feature(points, declaration)
            preview_ids = np.unique(np.linspace(0, len(points) - 1, min(PREVIEW_POINTS, len(points)), dtype=int)) if len(points) else np.empty(0, int)
            features.append({'id': declaration['id'], 'kind': declaration['kind'],
                             'roi': copy.deepcopy(declaration['roi']), 'settings': copy.deepcopy(declaration['settings']),
                             'fit': fit, 'quality': quality, 'sourceRows': _row_evidence(ids, points),
                             'preview': {'points': points[preview_ids].tolist(), 'rowIds': [int(value) for value in ids[preview_ids]],
                                         'displayOnly': True}})
        by_id = {item['id']: item for item in features}
        measurements = [_measurement(item, by_id) for item in manifest['measurements']]
        source_record = {'path': source['path'], 'name': original.name, 'sha256': source['sha256'], 'bytes': byte_count,
                         'format': original.suffix.lower()[1:], 'units': 'm', 'coordinateFrame': 'right-handed-y-up',
                         'registered': True, 'registrationVerified': False, 'inputUpAxis': source['inputUpAxis'],
                         'metresPerUnit': source['metresPerUnit'], 'pointCount': point_count, 'nonFiniteRows': bad_rows,
                         'rowConvention': 'zero-based-decoded-source-row',
                         'rawPointIdsAvailable': original.suffix.lower() != '.e57',
                         'evidenceBasis': source.get('evidenceBasis', 'operator-supplied-scan'),
                         'sourceFrame': f"source-{original.suffix.lower()[1:]}-{source['inputUpAxis']}-up",
                         'fromSource': None}
        if snapshot.suffix == '.json':
            source_document = _strict_json(snapshot.read_text(encoding='utf-8'))
            source_record['fromSource'] = source_document.get('fromSource')
            source_record['sourceFrame'] = source_document.get('sourceFrame')
        if snapshot.suffix == '.e57':
            source_record['rowConventionDetail'] = 'Reader-valid E57 returns concatenated in scan order after stored station poses; not raw invalid-return indices.'
        if survey_cloud.file_sha256(original) != source['sha256']:
            raise ValueError('The original source changed while inspection was running; no report can be published.')
        if reference_path and survey_cloud.file_sha256(reference_path) != reference['sha256']:
            raise ValueError('The frozen reference changed while inspection was running.')
    states = [item['status'] for item in measurements]
    overall = 'fail' if 'fail' in states else 'indeterminate' if 'indeterminate' in states else 'pass'
    report = {'schema': REPORT_SCHEMA, 'producer': {'engine': ENGINE, 'execution': 'native-local',
               'pointSelection': 'all-rows-in-roi', 'numericType': 'float64', 'thinningApplied': False,
               'automaticAlignmentApplied': False, 'pythonVersion': sys.version.split()[0],
               'numpyVersion': np.__version__, 'scipyVersion': scipy.__version__,
               'replayPolicy': 'exact-report-digest-in-identical-numerical-environment'},
              'source': source_record, 'reference': reference,
              'frozenManifest': manifest, 'manifestSha256': digest(manifest),
              'settingsSha256': _settings_digest(manifest), 'features': features, 'measurements': measurements,
              'overallStatus': overall, 'evidenceBasis': source_record['evidenceBasis'],
              'physicalValidated': False, 'certified': False,
              'scope': 'Numerical conformance to the frozen operator declaration, conditional on declared uncertainty; no physical qualification.',
              'limits': {'maxFeaturePoints': MAX_FEATURE_POINTS, 'maxTotalSelectedPoints': MAX_TOTAL_SELECTED_POINTS,
                         'maxPreviewPoints': PREVIEW_POINTS}}
    report['reportSha256'] = digest(report)
    if len(json.dumps(report, allow_nan=False).encode('utf-8')) > MAX_REPORT_BYTES:
        raise ValueError('The exact inspection report exceeds its bounded output size.')
    return report


def replay_report(report, base_dir=None):
    """Verify and recompute a portable report, resolving source paths beside it unless overridden.

    For an in-memory report, pass base_dir explicitly or place its sources in the working directory.
    The filesystem location is execution context and is never part of report content or its digest.
    """
    if isinstance(report, (str, Path)):
        path = Path(report).resolve()
        if base_dir is None:
            base_dir = path.parent
        report = _strict_json(_bounded_bytes(path, MAX_REPORT_BYTES, 'report').decode('utf-8'))
    if not isinstance(report, dict) or report.get('schema') != REPORT_SCHEMA:
        raise ValueError(f'Expected {REPORT_SCHEMA}.')
    original_digest = _sha(report.get('reportSha256'), 'Report sha256')
    payload = {key: value for key, value in report.items() if key != 'reportSha256'}
    if digest(payload) != original_digest:
        raise ValueError('Report integrity digest does not match its contents.')
    manifest = report.get('frozenManifest')
    _validate_manifest(manifest)
    if digest(manifest) != report.get('manifestSha256') or _settings_digest(manifest) != report.get('settingsSha256'):
        raise ValueError('Report manifest or settings digest does not match the frozen declaration.')
    # Recompute from the frozen original manifest, never borrow the old source digest, rows or fit.
    recomputed = inspect_manifest(manifest, base_dir=base_dir)
    if recomputed['reportSha256'] != original_digest:
        raise ValueError('The source-bound recomputation does not reproduce this report.')
    receipt = {'schema': REPLAY_SCHEMA, 'engine': ENGINE, 'originalReportSha256': original_digest,
               'recomputedReportSha256': recomputed['reportSha256'], 'manifestSha256': recomputed['manifestSha256'],
               'settingsSha256': recomputed['settingsSha256'], 'sourceSha256': recomputed['source']['sha256'],
               'reproduced': True, 'originalSourceReopened': True, 'physicalValidated': False, 'certified': False}
    receipt['replaySha256'] = digest(receipt)
    return receipt


def write_immutable_json(path, value, *, source_base_dir=None, manifest_path=None, manifest_sha256=None):
    """Atomically publish a bounded file, checking original inputs from explicit execution context.

    No execution-directory path is written into the record. The CLI passes the byte identity of
    its original manifest so a replacement after computation cannot publish a different run.
    """
    if (manifest_path is None) != (manifest_sha256 is None):
        raise ValueError('Manifest publication checks need both its path and original byte digest.')
    path = Path(path)
    data = (json.dumps(value, ensure_ascii=False, allow_nan=False, indent=2) + '\n').encode('utf-8')
    if len(data) > MAX_REPORT_BYTES:
        raise ValueError('The output exceeds the inspection size limit.')
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(prefix='.inspection-', dir=path.parent, delete=False) as stream:
            temporary = Path(stream.name)
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        if value.get('schema') == REPORT_SCHEMA:
            base_dir = Path(source_base_dir or Path.cwd())
            if survey_cloud.file_sha256(_path(value['source']['path'], base_dir)) != value['source']['sha256']:
                raise ValueError('The original source changed before report publication.')
            reference = value['frozenManifest']['reference']
            if 'path' in reference and survey_cloud.file_sha256(_path(reference['path'], base_dir)) != reference['sha256']:
                raise ValueError('The frozen reference changed before report publication.')
        if manifest_path is not None:
            _verify_manifest_snapshot(manifest_path, manifest_sha256)
        os.link(temporary, path)  # Atomic no-overwrite publication on the destination filesystem.
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--manifest', type=Path)
    mode.add_argument('--replay', type=Path)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--base-dir', type=Path,
                        help='Resolve declared source/reference paths here (default: manifest or report directory).')
    args = parser.parse_args(argv)
    try:
        if args.out.exists():
            raise ValueError('The output already exists. Choose a new path; inspection records are immutable.')
        if args.manifest:
            manifest_path = args.manifest.resolve()
            manifest_snapshot = _bounded_bytes(manifest_path, MAX_MANIFEST_BYTES, 'manifest')
            manifest_sha256 = hashlib.sha256(manifest_snapshot).hexdigest()
            manifest = _strict_json(manifest_snapshot.decode('utf-8'))
            source_base_dir = args.base_dir or manifest_path.parent
            result = inspect_manifest(manifest, base_dir=source_base_dir)
            _verify_manifest_snapshot(manifest_path, manifest_sha256)
        else:
            result = replay_report(args.replay, base_dir=args.base_dir)
            source_base_dir, manifest_path, manifest_sha256 = None, None, None
        write_immutable_json(args.out, result, source_base_dir=source_base_dir,
                             manifest_path=manifest_path, manifest_sha256=manifest_sha256)
        print(json.dumps({'schema': result['schema'], 'output': str(args.out.resolve()),
                          'overallStatus': result.get('overallStatus'), 'reproduced': result.get('reproduced'),
                          'physicalValidated': False, 'certified': False}, allow_nan=False))
    except (ValueError, OSError, TypeError, KeyError, json.JSONDecodeError) as error:
        parser.exit(2, f'Inspection refused: {error}\n')


if __name__ == '__main__':
    main()
