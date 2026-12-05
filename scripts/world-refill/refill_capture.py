#!/usr/bin/env python3
"""Compose a recorded BrainSNN refill encounter from instrument JSONL; no actuator access."""
import argparse
import hashlib
import json
import math
import os
import sys
import tempfile
import time
from pathlib import Path

MAX_RECORDS = 4096
MAX_INPUT_BYTES = 1024 * 1024
MAX_RUN_BYTES = 256 * 1024
MAX_LINE_BYTES = 16384
SOURCES = {'sight': ('courier', 'scrubber'), 'hearing': ('dock',),
           'touch': ('dock', 'scrubber'), 'smell': ('courier', 'scrubber'), 'taste': ('dock',)}


def require(valid, message):
    if not valid:
        raise ValueError(message)


def label(value):
    return isinstance(value, str) and bool(value.strip()) and len(value) <= 128


def finite(value):
    return type(value) in (int, float) and -sys.float_info.max <= value <= sys.float_info.max


def timestamp(value):
    return type(value) is int and 0 <= value <= 2**53 - 1


def read_json(raw):
    def object_pairs(pairs):
        result = {}
        for key, val in pairs:
            require(key not in result, f'duplicate key {key}')
            result[key] = val
        return result

    def invalid(constant):
        raise ValueError(f'invalid JSON number {constant}')

    return json.loads(raw, object_pairs_hook=object_pairs, parse_constant=invalid)


def rigid(matrix):
    require(isinstance(matrix, list) and len(matrix) == 16 and all(finite(n) for n in matrix),
            'pose must be a finite, row-major 4x4 matrix, in metres')
    require(all(abs(a-b) < 1e-5 for a, b in zip(matrix[12:], [0, 0, 0, 1])), 'invalid homogeneous row')
    axes = [matrix[4*r:4*r+3] for r in range(3)]
    for i in range(3):
        for j in range(3):
            dot = sum(a*b for a, b in zip(axes[i], axes[j]))
            require(abs(dot-int(i == j)) < 1e-4, 'matrix rotation must be orthonormal')
    (a, b, c), (d, e, f), (g, h, i) = axes
    require(abs(a*(e*i-f*h)-b*(d*i-f*g)+c*(d*h-e*g)-1) < 1e-4, 'matrix must be right handed')
    return matrix


def camera_on_map(world_from_tag, camera_from_tag):
    world = rigid(world_from_tag)
    camera = rigid(camera_from_tag)
    require(camera[11] > 0, 'tag must be in front of the optical camera')
    inverse = [0.0]*16
    for row in range(3):
        for col in range(3):
            inverse[4*row+col] = camera[4*col+row]
        inverse[4*row+3] = -sum(inverse[4*row+k]*camera[4*k+3] for k in range(3))
    inverse[15] = 1
    return [sum(world[4*r+k]*inverse[4*k+c] for k in range(4)) for r in range(4) for c in range(4)]


def check_config(config):
    require(isinstance(config, dict) and label(config.get('site')) and label(config.get('referenceId')),
            'site and referenceId are required')
    refs = config.get('references')
    require(isinstance(refs, dict) and all(finite(refs.get(k)) for k in
            ('fillMin', 'fillMax', 'referenceTempC', 'tempToleranceC', 'vocMaxDelta')), 'invalid site references')
    require(0 <= refs['fillMin'] < refs['fillMax'] and refs['tempToleranceC'] >= 0 and 0 <= refs['vocMaxDelta'] <= 499,
            'invalid site reference bounds')
    if 'map' in config:
        mapping = config['map']
        require(isinstance(mapping, dict) and label(mapping.get('frame')) and label(mapping.get('survey')) and
                isinstance(mapping.get('bays'), dict), 'surveyed map needs frame, survey and bays')
        require(len(mapping['bays']) <= 256, 'at most 256 surveyed bays per capture')
        if 'planAxes' in mapping:
            axes = mapping['planAxes']
            require(isinstance(axes, list) and len(axes) == 2 and all(a in ('x', 'y', 'z') for a in axes) and
                    axes[0] != axes[1], 'planAxes must contain two different axes from x, y, z')
        tag_ids = set()
        for bay, entry in mapping['bays'].items():
            require(label(bay) and isinstance(entry, dict), 'invalid surveyed bay')
            rigid(entry.get('worldFromTag'))
            code, size = entry.get('tagId'), entry.get('tagSizeM')
            require(type(code) is int and 0 <= code <= 586 and code not in tag_ids, 'invalid or duplicate 36h11 tag ID')
            require(finite(size) and size > 0, 'invalid tag size')
            tag_ids.add(code)


def prepare(row, config, at_ms):
    require(isinstance(row, dict) and row.get('origin', 'recorded') == 'recorded', 'expected instrument evidence')
    for key in ('id', 'source', 'sense', 'bay', 'instrument', 'calibration'):
        require(label(row.get(key)), f'invalid or missing {key}')
    require(timestamp(row.get('atMs')) and row['atMs'] <= at_ms, 'invalid or future acquisition time')
    sense, value = row['sense'], row.get('value')
    require(sense in SOURCES and row['source'] in SOURCES[sense] and isinstance(value, dict), 'invalid sensor or source')
    if sense in ('sight', 'hearing'):
        require(value.get('tag') == '' or label(value.get('tag')), 'tag must be a bay ID or empty for unreadable')
    elif sense == 'touch':
        require(type(value.get('seated')) is bool, 'touch requires a measured seated boolean')
    elif sense == 'smell':
        require(all(finite(value.get(k)) and 1 <= value[k] <= 500 for k in ('index', 'baseline')), 'invalid VOC index or baseline')
    else:
        require(finite(value.get('conductivityUsCm')) and value['conductivityUsCm'] >= 0 and finite(value.get('tempC')),
                'fill measurement requires nonnegative conductivity and temperature')
    result = {k: row[k] for k in ('id', 'source', 'sense', 'bay', 'instrument', 'calibration', 'atMs', 'value')}
    pose = None
    if 'cameraFromTag' in value:
        require(sense == 'sight' and label(value.get('tag')), 'cameraFromTag requires a visual tag read')
        rigid(value['cameraFromTag'])
        require(value['cameraFromTag'][11] > 0, 'tag must be in front of the camera')
        mapping = config.get('map', {})
        bay = mapping.get('bays', {}).get(value['tag'])
        if bay:
            transform = camera_on_map(bay['worldFromTag'], value['cameraFromTag'])
            pose = dict(frame=mapping['frame'], survey=mapping['survey'], bay=value['tag'], source=row['source'],
                        atMs=row['atMs'], observationId=row['id'], calibration=row['calibration'],
                        worldFromCamera=transform, positionM=[transform[i] for i in (3, 7, 11)])
            result['mapPose'] = pose
    return result, pose


def compose(config, target, at_ms, lines):
    check_config(config)
    require(label(target) and timestamp(at_ms), 'invalid bay or decision time')
    observations, seen = [], set()
    total = 0
    last_poses = []
    digest = hashlib.sha256()
    for line_no, line in enumerate(lines, 1):
        total += len(line)
        require(total <= MAX_INPUT_BYTES and len(line) <= MAX_LINE_BYTES, 'input exceeds capture size limit')
        digest.update(line)
        if not line.strip():
            continue
        try:
            observation, pose = prepare(read_json(line), config, at_ms)
            require(observation['id'] not in seen, 'duplicate observation ID')
        except (ValueError, UnicodeError) as err:
            raise ValueError(f'event line {line_no}: {err}') from err
        seen.add(observation['id'])
        observations.append(observation)
        require(len(observations) <= MAX_RECORDS, 'too many observations')
        if pose and pose['source'] == 'scrubber':
            if not last_poses or pose['atMs'] > last_poses[0]['atMs']:
                last_poses = [pose]
            elif pose['atMs'] == last_poses[0]['atMs']:
                last_poses.append(pose)
    require(observations, 'empty capture')
    run = dict(schema='brainsnn-refill-run/v1', origin='recorded', targetBay=target, atMs=at_ms,
               references=config['references'], site=config['site'], referenceId=config['referenceId'],
               observations=observations, captureSha256=digest.hexdigest())
    if len(last_poses) == 1:
        run['mapPose'] = last_poses[0]
    if 'map' in config:
        mapping = config['map']
        bays = [{'bay': name, 'positionM': [entry['worldFromTag'][i] for i in (3, 7, 11)]}
                for name, entry in mapping['bays'].items()]
        run['mapSurvey'] = dict(frame=mapping['frame'], survey=mapping['survey'], bays=bays)
        if 'planAxes' in mapping:
            run['mapSurvey']['planAxes'] = mapping['planAxes']
    return run


def sight_from_frame(args, config):
    """Optional OpenCV 4.7+ decoder for an original frame at calibrated resolution."""
    try:
        import cv2
        import numpy as np
    except ImportError as err:
        raise ValueError('image detection requires opencv-contrib-python>=4.7 and numpy; compose also accepts upstream tag poses') from err
    require(hasattr(getattr(cv2, 'aruco', None), 'ArucoDetector'), 'OpenCV 4.7+ with the aruco module is required')
    check_config(config)
    camera = config.get('camera')
    require(isinstance(camera, dict) and label(camera.get('instrument')) and label(camera.get('calibration')),
            'camera instrument and calibration are required')
    require('map' in config, 'image decoder requires a registry of surveyed tags')
    encoded = Path(args.image).read_bytes()
    gray = cv2.imdecode(np.frombuffer(encoded, dtype=np.uint8), cv2.IMREAD_GRAYSCALE | cv2.IMREAD_IGNORE_ORIENTATION)
    require(gray is not None and [gray.shape[1], gray.shape[0]] == camera.get('sizePx'), 'frame must match the original calibration resolution and orientation')
    intrinsics = camera.get('intrinsics')
    require(isinstance(intrinsics, list) and len(intrinsics) == 4 and all(finite(k) for k in intrinsics), 'intrinsics must be fx,fy,cx,cy')
    fx, fy, cx, cy = intrinsics
    require(fx > 0 and fy > 0, 'invalid focal length')
    dist = camera.get('distortion')
    require(isinstance(dist, list) and len(dist) in (4, 5, 8, 12, 14) and all(finite(k) for k in dist), 'supply calibrated distortion coefficients')
    require(finite(camera.get('maxReprojectionPx')) and camera['maxReprojectionPx'] > 0, 'positive reprojection error limit required')
    intrinsic = np.array([[fx, 0, cx], [0, fy, cy], [0, 0, 1]], dtype=float)
    detector = cv2.aruco.ArucoDetector(cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_APRILTAG_36h11))
    corners, ids, _ = detector.detectMarkers(gray)
    value = {'tag': '', 'frameSha256': hashlib.sha256(encoded).hexdigest(), 'detections': 0 if ids is None else len(ids)}
    if ids is not None and len(ids) == 1:
        code = int(ids[0][0])
        by_code = {b['tagId']: (name, b) for name, b in config['map']['bays'].items()}
        value['tag'], registered = by_code.get(code, (f'36h11:{code}', None))
        if registered:
            half = registered['tagSizeM'] / 2
            points = np.array([[-half, half, 0], [half, half, 0], [half, -half, 0], [-half, -half, 0]], dtype=float)
            image_points = np.asarray(corners[0], dtype=float).reshape(4, 2)
            # Use the iterative square pose fit and retain the original corners for offline review.
            valid, rot, trans = cv2.solvePnP(points, image_points, intrinsic, np.array(dist, dtype=float), flags=cv2.SOLVEPNP_ITERATIVE)
            value['cornersPx'] = image_points.tolist()
            if valid and float(trans[2, 0]) > 0:
                projected, _ = cv2.projectPoints(points, rot, trans, intrinsic, np.array(dist, dtype=float))
                rms = float(np.sqrt(np.mean(np.sum((projected.reshape(4, 2)-image_points)**2, axis=1))))
                if math.isfinite(rms):
                    value['reprojectionPx'] = rms
                    if rms <= camera['maxReprojectionPx']:
                        transform = np.eye(4)
                        transform[:3, :3], _ = cv2.Rodrigues(rot)
                        transform[:3, 3] = trans.reshape(3)
                        value['cameraFromTag'] = transform.ravel().tolist()
    row = dict(id=args.id, source=args.source, sense='sight', bay=args.bay, atMs=args.at_ms,
               instrument=camera['instrument'], calibration=camera['calibration'], value=value)
    prepare(row, config, args.at_ms)
    return row


def write_output(path, data):
    encoded = json.dumps(data, separators=(',', ':'), allow_nan=False).encode('utf8') + b'\n'
    require(len(encoded) <= MAX_RUN_BYTES, 'encoded record exceeds import limit; shorten the capture window')
    if not path:
        sys.stdout.buffer.write(encoded)
        return
    destination = Path(path)
    with tempfile.NamedTemporaryFile(dir=destination.parent, delete=False) as stream:
        temporary = stream.name
        try:
            stream.write(encoded)
            stream.flush()
            os.fsync(stream.fileno())
        except BaseException:
            os.unlink(temporary)
            raise
    try:
        os.replace(temporary, destination)
    finally:
        Path(temporary).unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    capture = commands.add_parser('compose', help='freeze acquired JSONL at a declared decision time')
    capture.add_argument('--events', default='-', help='JSONL file or - for stdin until EOF')
    capture.add_argument('--at-ms', type=int, help='Unix ms at decision time; defaults to time after closing capture')
    capture.add_argument('--output', help='write an atomic run JSON file, otherwise stdout')
    sight = commands.add_parser('image', help='decode one original camera frame to a sight JSONL event')
    sight.add_argument('--image', required=True)
    sight.add_argument('--source', choices=SOURCES['sight'], required=True)
    sight.add_argument('--id', required=True)
    sight.add_argument('--at-ms', type=int, required=True, help='Unix ms when this image was captured')
    for sub in (capture, sight):
        sub.add_argument('--config', required=True)
        sub.add_argument('--bay', required=True, help='target bay for compose; observation location for image')
    args = parser.parse_args()
    try:
        config = read_json(Path(args.config).read_bytes())
        if args.command == 'image':
            write_output(None, sight_from_frame(args, config))
        else:
            stream = open(args.events, 'rb') if args.events != '-' else sys.stdin.buffer
            try:
                # Read a bounded finite interval first so default decision time follows acquisition.
                chunk = stream.read(MAX_INPUT_BYTES + 1)
            finally:
                if stream is not sys.stdin.buffer:
                    stream.close()
            require(len(chunk) <= MAX_INPUT_BYTES, 'capture exceeds byte limit')
            at_ms = time.time_ns() // 1_000_000 if args.at_ms is None else args.at_ms
            write_output(args.output, compose(config, args.bay, at_ms, chunk.splitlines(keepends=True)))
    except (ValueError, OSError) as err:
        parser.exit(2, f'capture: {err}\n')


if __name__ == '__main__':
    main()
