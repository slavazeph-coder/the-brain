"""Turn a metric handoff into editable, source-linked RGB meshes for Object Studio."""
from __future__ import annotations

import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import re
from tempfile import NamedTemporaryFile

import numpy as np

from . import semantic_instances as fusion
from .component_evidence import sc
from .measurement_check import points_sha256

SHA = re.compile('[0-9a-f]{64}')
MAX_OBJECTS = 160
# A completely isolated occupied cell needs eight vertices and twelve triangles.
MAX_CELLS = min(150_000 // 8, 240_000 // 12)


def _digest(value):
    return isinstance(value, str) and SHA.fullmatch(value)


def _text(value, limit=100):
    return (isinstance(value, str) and value.isprintable() and 0 < len(value) <= limit
            and value == value.strip())


def _bound_masks(path, report):
    """Check the optional exact mask file and its cited views. Only --job replays fusion."""
    masks, digest = fusion._input(path)
    if (digest != report['maskInput']['sha256'] or not isinstance(masks, dict)
            or masks.get('schema') != 'brainsnn.frame-masks.v1'
            or masks.get('ledgerSha256') != report['source']['ledgerSha256']
            or masks.get('producer') != report['maskInput']['producer']
            or not isinstance(masks.get('frames'), list) or not 2 <= len(masks['frames']) <= 64):
        raise ValueError('Mask file does not match the instance receipt.')
    references = {}
    frames = set()
    for frame in masks['frames']:
        if (not isinstance(frame, dict) or not _digest(frame.get('frameId')) or frame['frameId'] in frames
                or not _digest(frame.get('imageSha256')) or not isinstance(frame.get('instances'), list)
                or len(frame['instances']) > 32):
            raise ValueError('Invalid or duplicate mask frame.')
        frames.add(frame['frameId'])
        for mask in frame['instances']:
            if not isinstance(mask, dict) or not _text(mask.get('id')) or not _text(mask.get('label')):
                raise ValueError('Invalid mask identity.')
            key = (frame['frameId'], mask['id'])
            if key in references:
                raise ValueError('Duplicate mask ID in one frame.')
            references[key] = (frame['imageSha256'], mask['label'].casefold())
    return references


def _instances(report, data, source, masks):
    if (not isinstance(report, dict) or report.get('schema') != 'brainsnn.semantic-instances.v1'
            or report.get('metricVerified') is not False or report.get('physicalAccuracyValidated') is not False
            or not isinstance(report.get('instances'), list) or len(report['instances']) > MAX_OBJECTS):
        raise ValueError('Expected an unverified receipt with up to 160 semantic instances.')
    bound = report.get('source')
    origin = report.get('maskInput')
    if (not isinstance(bound, dict) or type(bound.get('pointCount')) is not int
            or any(bound.get(k) != v for k, v in source.items())
            or not _digest(bound.get('sourceArtifactSha256')) or not _digest(bound.get('ledgerSha256'))
            or not isinstance(origin, dict) or not _digest(origin.get('sha256')) or not _text(origin.get('producer'), 200)):
        raise ValueError('Receipt lacks provenance or refers to different cloud bytes, point order or coordinates.')
    references = _bound_masks(masks, report) if masks else None
    groups = []
    owned = set()
    used_masks = set()
    for item in report['instances']:
        if (not isinstance(item, dict) or not _text(item.get('label'))
                or len(item['label'].encode('utf-16-le')) > 200):  # Browser limit of 100 UTF-16 units.
            raise ValueError('Invalid instance label.')
        rows = item.get('pointIndices')
        if (not isinstance(rows, list) or not 3 <= len(rows) <= len(data)
                or any(type(i) is not int or not 0 <= i < len(data) for i in rows)
                or rows != sorted(set(rows)) or not owned.isdisjoint(rows)):
            raise ValueError('Instance membership requires ordered, exclusive original row IDs.')
        owned.update(rows)
        label = item['label'].casefold()
        key = sha256(source['pointsSha256'].encode() + label.encode() + np.asarray(rows, dtype='<u4').tobytes())
        if item.get('id') != 'instance-' + key.hexdigest()[:24]:
            raise ValueError('Instance identity does not match its label, rows and cloud.')
        points = data[rows, :3]
        bounds = item.get('bounds')
        for side, expected in [('min', points.min(axis=0)), ('max', points.max(axis=0))]:
            values = bounds.get(side) if isinstance(bounds, dict) else None
            if (not isinstance(values, list) or len(values) != 3
                    or any(type(v) not in (int, float) for v in values) or values != expected.tolist()):
                raise ValueError('Recorded bounds disagree with the instance points.')
        views = item.get('views')
        if not isinstance(views, list) or not 2 <= len(views) <= 64:
            raise ValueError('At least two registered views are required.')
        frames, images = set(), set()
        supports = 0
        for view in views:
            if (not isinstance(view, dict) or not _digest(view.get('frameId')) or view['frameId'] in frames
                    or not _digest(view.get('imageSha256')) or not _text(view.get('maskId'))
                    or type(view.get('pointCount')) is not int or not 1 <= view['pointCount'] <= len(rows)):
                raise ValueError('Invalid or duplicate supporting view.')
            ref = view['frameId'], view['maskId']
            if ref in used_masks or (references is not None and references.get(ref) != (view['imageSha256'], label)):
                raise ValueError('Supporting mask is reused or disagrees with the source frame.')
            used_masks.add(ref)
            frames.add(view['frameId'])
            images.add(view['imageSha256'])
            supports += view['pointCount']
        if len(images) < 2 or supports < 2 * len(rows):
            raise ValueError('Insufficient independent mask support.')
        groups.append((item['id'], item['label'], rows))
    if type(report.get('unassignedCount')) is not int or report['unassignedCount'] != len(data) - len(owned):
        raise ValueError('Inconsistent unassigned point count.')
    return groups


def _clusters(cloud, points_hash):
    """Reuse the compiler's floor, wall and connected-component separation, without Blender."""
    pts = cloud['points']
    floor = cloud.get('floorEstimate')
    if floor is not None and (not isinstance(floor, dict) or type(floor.get('y')) not in (int, float)
                              or abs(floor['y']) > 10_000_000):
        raise ValueError('Invalid floor estimate.')
    floor_y = sc.floor_plane(pts, floor)
    _, _, _, proposals = sc.analyse(pts, floor_y, True, dense=sc.measured_scan(cloud), face_cell=sc.wall_face_cell(cloud))
    groups = []
    for n, proposal in enumerate(proposals, 1):
        rows = sorted(proposal['members'])
        key = sha256(points_hash.encode() + np.asarray(rows, dtype='<u4').tobytes()).hexdigest()[:24]
        groups.append(('cluster-' + key, f'Cluster {n}', rows))
    return groups


# Corners use XYZ as bits 0,1,2. Counterclockwise winding when seen from outside.
FACES = (((-1, 0, 0), (0, 4, 6, 2)), ((1, 0, 0), (1, 3, 7, 5)),
         ((0, -1, 0), (0, 1, 5, 4)), ((0, 1, 0), (2, 6, 7, 3)),
         ((0, 0, -1), (0, 2, 3, 1)), ((0, 0, 1), (4, 5, 7, 6)))
CORNERS = np.array([[(i >> j) & 1 for j in range(3)] for i in range(8)])


def _surface(samples, size, pitch, budget):
    """Bounded sparse occupancy surface. Interior faces are omitted and boundary corners shared."""
    xyz, rgb = samples[:, :3], samples[:, 3:]
    local = xyz - xyz.min(axis=0)
    while True:
        divisions = np.maximum(1, np.rint(size / pitch).astype(int))
        step = size / divisions
        cells = np.minimum(np.floor(local / step).astype(int), divisions - 1)
        occupied, owner = np.unique(cells, axis=0, return_inverse=True)
        if len(occupied) <= budget:
            break
        pitch *= 1.5
    # Weight each shared corner by original observations, including multiple rows per cell.
    sums = np.zeros((len(occupied), 4))
    np.add.at(sums, owner.ravel(), np.column_stack((rgb, np.ones(len(rgb)))))
    lookup = set(map(tuple, occupied.tolist()))
    vertex_ids = {}
    colors = []
    indices = []
    for xyz_cell, color in zip(occupied, sums):
        x, y, z = xyz_cell.tolist()
        ids = []
        for corner in (xyz_cell + CORNERS).tolist():
            key = tuple(corner)
            if key not in vertex_ids:
                vertex_ids[key] = len(vertex_ids)
                colors.append(color.copy())
            else:
                colors[vertex_ids[key]] += color
            ids.append(vertex_ids[key])
        for (dx, dy, dz), face in FACES:
            if (x + dx, y + dy, z + dz) not in lookup:
                a, b, c, d = (ids[i] for i in face)
                indices.extend((a, b, c, a, c, d))
    # Drop corners that occur only in the interior.
    used, triangles = np.unique(indices, return_inverse=True)
    vertices = np.asarray(list(vertex_ids))[used] * step - size / 2
    rgba = np.asarray(colors)[used]
    srgb = np.rint(rgba[:, :3] / rgba[:, 3:]).astype(int)
    geometry = {'type': 'mesh', 'vertices': vertices.round(7).ravel().tolist(),
                'triangles': triangles.ravel().tolist(), 'colors': srgb.ravel().tolist()}
    return geometry, {'occupiedCells': len(occupied), 'cellSizeM': step.tolist()}


def build(cloud_path, instances=None, *, masks=None, job=None, context=False, pitch=.05):
    """Bind saved instance rows, replay a private camera job or propose geometric clusters."""
    if type(pitch) not in (int, float) or not .005 <= pitch <= 1:
        raise ValueError('Use a target cell size between 0.005 and 1 metre.')
    if job and not masks:
        raise ValueError('Replaying a camera job requires --masks.')
    if masks and not (instances or job):
        raise ValueError('Mask input needs a camera job or an instance receipt.')
    cloud, cloud_hash = fusion._input(cloud_path)
    source = {'sourceSha256': cloud_hash, 'pointsSha256': points_sha256(cloud), 'pointCount': len(cloud['points']),
              'coordinateFrame': 'right-handed-y-up', 'units': 'm'}
    data = np.asarray(cloud['points'], dtype=float)
    if np.any(np.ptp(data[:, :3], axis=0) > 100):
        raise ValueError('Crop the handoff to a room of at most 100 m per axis before conversion.')
    capture = {'source': source, 'targetCellM': pitch, 'metricVerified': False, 'physicalAccuracyValidated': False,
               'defaults': 'Fixed box contacts, mass, friction, restitution, roughness and metalness are unmeasured.',
               'surfaces': []}
    if instances or job:
        report = fusion.build(job, cloud_path, masks) if job else None
        if instances:
            saved, capture['instancesSha256'] = fusion._input(instances)
            if job and json.dumps(saved, sort_keys=True) != json.dumps(report, sort_keys=True):
                raise ValueError('Instance receipt disagrees with the replay of the original camera job.')
            report = saved
        groups = _instances(report, data, source, masks)
        capture.update(method='camera-replay' if job else 'instance-receipt', maskFileChecked=bool(masks),
                       source={k: report['source'][k] for k in ('sourceSha256', 'pointsSha256', 'pointCount',
                               'sourceArtifactSha256', 'coordinateFrame', 'units', 'ledgerSha256')},
                       maskSha256=report['maskInput']['sha256'])
    else:
        groups = _clusters(cloud, source['pointsSha256'])
        capture['method'] = 'compiler-clusters'
    used = {i for _, _, rows in groups for i in rows}
    remainder = sorted(set(range(len(data))) - used)
    capture['unassignedCount'] = len(remainder)
    if context and remainder:
        groups.append(('context', 'Unassigned samples', remainder))
    if not 1 <= len(groups) <= MAX_OBJECTS:
        raise ValueError('Need 1–160 objects. Review the masks, crop the cloud or adjust --context.')
    # Keep X/Z and relative poses. The lowest observed Y is a display origin, not a surveyed floor.
    shift = max(0., -float(data[:, 1].min()))
    for _, _, rows in groups:
        y = data[rows, 1]
        shift = max(shift, (max(.005, float(np.ptp(y))) - float(y.max() + y.min())) / 2)
    capture['translationM'] = [0, shift, 0]
    objects = []
    for key, label, rows in groups:
        samples = data[rows]
        lo, hi = samples[:, :3].min(axis=0), samples[:, :3].max(axis=0)
        size = np.maximum(.005, hi - lo)
        centre = (lo + hi) / 2 + capture['translationM']
        if np.any(np.abs(centre) > 500):
            raise ValueError('Recenter the handoff to within 500 m of the studio origin.')
        budget = 1 + (MAX_CELLS - len(groups)) * len(rows) // len(data)
        geometry, stats = _surface(samples, size, pitch, budget)
        capture['surfaces'].append({'id': key, 'pointCount': len(rows), **stats})
        objects.append({'id': key, 'name': label, 'position': centre.tolist(), 'rotation': [0, 0, 0, 1],
                        'size': size.tolist(), 'geometry': geometry,
                        'material': {'color': '#ffffff', 'roughness': .8, 'metalness': 0},
                        'physics': {'fixed': True, 'mass': 1, 'friction': .55, 'restitution': .1},
                        'source': {'kind': 'capture', 'sha256': cloud_hash, 'ref': key}})
    return {'schema': 'brainsnn.object-scene.v1', 'units': 'm', 'frame': 'right-handed-y-up',
            'title': 'Captured objects', 'objects': objects, 'capture': capture}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cloud', type=Path, required=True, help='Ordered metric XYZRGB handoff')
    parser.add_argument('--instances', type=Path, help='Saved semantic-instances.json')
    parser.add_argument('--masks', type=Path, help='Original frame-masks.json')
    parser.add_argument('--job', type=Path, help='Replay original private camera job with --masks')
    parser.add_argument('--context', action='store_true', help='Include unassigned samples as one fixed object')
    parser.add_argument('--pitch', type=float, default=.05, help='Target cell edge in metres')
    parser.add_argument('--out', type=Path, required=True, help='New Object Studio JSON path')
    args = parser.parse_args()
    scene = build(args.cloud, args.instances, masks=args.masks, job=args.job, context=args.context, pitch=args.pitch)
    with NamedTemporaryFile(dir=args.out.parent, delete=False, mode='w', encoding='utf-8') as output:
        try:
            json.dump(scene, output, separators=(',', ':'), allow_nan=False)
            output.write('\n')
            output.flush()
            os.link(output.name, args.out)
        finally:
            Path(output.name).unlink(missing_ok=True)


if __name__ == '__main__':
    main()
