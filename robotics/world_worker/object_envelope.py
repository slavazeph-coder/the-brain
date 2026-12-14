"""Preview possible occupied volume from registered silhouettes, separately from the captured scene."""
from __future__ import annotations

import argparse
from itertools import product
import json
import math
from pathlib import Path

import numpy as np
from scipy.ndimage import label

from . import object_names, object_scene, semantic_instances

PITCH = .03
MIN_PARALLAX = 8.
MAX_GRID = 200_000
MAX_PIXELS = 16_000_000
CORNERS = (object_scene.CORNERS - .5) * PITCH


class Unsupported(ValueError):
    """Insufficient or ambiguous evidence for a particular envelope."""


def _camera(frame, transform, scale):
    camera = frame['camera']
    if camera['model'] != 'PINHOLE' or camera.get('pixelConvention', 'integer-centres') != 'integer-centres':
        raise Unsupported('Requires integer-centred pinhole calibration.')
    fx, fy, cx, cy = camera['params']
    lens = np.array([[fx, 0, cx], [0, fy, cy], [0, 0, 1]])
    pose = scale * (np.asarray(frame['cam_from_world']) @ transform)
    return lens @ pose, -pose[:, :3].T @ pose[:, 3]


def _frustum(record, mask_id, matrix, points):
    """Intersect the exclusive mask's bounding rays with a trimmed camera-depth interval."""
    area = (record['height'], record['width'])
    selected = np.zeros(area, dtype=bool)
    other = np.zeros_like(selected)
    for mask in record['instances']:
        plane = selected if mask['id'] == mask_id else other
        for start, count in mask['runs']:
            plane.flat[start:start + count] = True
    selected &= ~other
    rows = np.flatnonzero(selected.any(axis=1))
    cols = np.flatnonzero(selected.any(axis=0))
    if not len(rows):
        raise Unsupported('No exclusive mask pixels.')
    depth = points @ matrix[2, :3] + matrix[2, 3]
    near, far = np.quantile(depth, [.02, .98]) + [-PITCH, PITCH]
    if near <= 0:
        raise Unsupported('Depth interval crosses the camera.')
    rays = np.array([[x*z, y*z, z] for x, y, z in product(
        (cols[0] - .5, cols[-1] + .5), (rows[0] - .5, rows[-1] + .5), (near, far))])
    bounds = (rays - matrix[:, 3]) @ np.linalg.inv(matrix[:, :3]).T
    # Summed-area table of forbidden pixels. Test the entire projected rectangle,
    # so a mask hole between otherwise supported corners still vetoes a cell.
    forbidden = np.pad(~selected, ((1, 0), (1, 0))).astype(np.int32)
    forbidden.cumsum(axis=0, out=forbidden)
    forbidden.cumsum(axis=1, out=forbidden)
    return bounds, (matrix, near, far, forbidden)


def _inside(centres, matrix, near, far, forbidden):
    offset = CORNERS @ matrix[:, :3].T
    q = centres @ matrix[:, :3].T + matrix[:, 3]
    valid = np.flatnonzero((q[:, 2] + offset[:, 2].min() >= near - 1e-10)
                           & (q[:, 2] + offset[:, 2].max() <= far + 1e-10))
    projected = q[valid, None, :] + offset
    pixels = np.floor(projected[:, :, :2] / projected[:, :, 2:] + .5)
    x0, y0 = pixels.min(axis=1).T
    x1, y1 = pixels.max(axis=1).T + 1
    h, w = forbidden.shape
    i = np.flatnonzero((x0 >= 0) & (y0 >= 0) & (x1 < w) & (y1 < h))
    left, top, right, bottom = (v[i].astype(int) for v in (x0, y0, x1, y1))
    empty = (forbidden[bottom, right] + forbidden[top, left] ==
             forbidden[bottom, left] + forbidden[top, right])
    return valid[i[empty]]


def _anchored(mask, samples, lo):
    components, _ = label(mask)  # Six face neighbours. Corner contact cannot connect an island.
    cell = np.floor((samples - lo) / PITCH).astype(int)
    anchors = np.unique(cell[np.all((cell >= 0) & (cell < mask.shape), axis=1)], axis=0)
    hits = components[tuple(anchors.T)]
    counts = np.bincount(hits)
    retained = np.flatnonzero(counts >= 3)
    retained = retained[retained != 0]
    if not len(retained):
        raise Unsupported('No connected component with three separate source cells.')
    return np.argwhere(np.isin(components, retained)), int(counts[retained].sum())


def _boundary(cells, origin):
    lookup = set(map(tuple, cells.tolist()))
    vertices, indices = {}, []
    for cell in cells:
        x, y, z = cell.tolist()
        corners = (cell + object_scene.CORNERS).tolist()
        for (dx, dy, dz), face in object_scene.FACES:
            if (x + dx, y + dy, z + dz) not in lookup:
                a, b, c, d = (vertices.setdefault(tuple(corners[i]), len(vertices)) for i in face)
                indices.extend([a, b, c, a, c, d])
    xyz = np.asarray(list(vertices)) * PITCH + origin
    if np.any(np.abs(xyz) > 550):
        raise Unsupported('Outside the studio coordinate range.')
    return xyz.round(7).ravel().tolist(), indices


def _envelope(item, points, views, masks, transform, scale, shift, stats):
    refs = item['views']
    if len({v['imageSha256'] for v in refs}) != len(refs):
        raise Unsupported('Repeated camera image.')
    cameras = [_camera(views[v['frameId']], transform, scale) for v in refs]
    rays = np.array([c for _, c in cameras]) - np.median(points, axis=0)
    distances = np.linalg.norm(rays, axis=1, keepdims=True)
    if np.any(distances < PITCH):
        raise Unsupported('Camera too close to the source centroid.')
    rays /= distances
    angle = np.degrees(np.arccos(np.clip(np.abs(rays @ rays.T).min(), 0, 1)))
    stats['parallaxDegrees'] = round(float(angle), 4)
    if angle < MIN_PARALLAX:
        raise Unsupported('Less than 8 degrees of parallax.')
    clips = [_frustum(masks[v['frameId']], v['maskId'], matrix, points)
             for v, (matrix, _) in zip(refs, cameras)]
    lo = np.max([bounds.min(axis=0) for bounds, _ in clips], axis=0)
    hi = np.min([bounds.max(axis=0) for bounds, _ in clips], axis=0)
    dims = np.ceil((hi - lo) / PITCH)
    if not np.all((dims >= 1) & (dims <= MAX_GRID)) or math.prod(dims.tolist()) > MAX_GRID:
        raise Unsupported('Empty or oversized intersection of viewing volumes.')
    dims = dims.astype(int)
    indices = np.indices(dims).reshape(3, -1).T
    for _, clip in clips:
        indices = indices[_inside(lo + (indices + .5) * PITCH, *clip)]
    mask = np.zeros(dims, dtype=bool)
    mask[tuple(indices.T)] = True
    cells, count = _anchored(mask, points, lo)
    if len(cells) > object_scene.MAX_CELLS:
        raise Unsupported('Envelope exceeds the mesh budget.')
    vertices, triangles = _boundary(cells, lo + shift)
    return {**stats, 'anchorCount': count, 'cellCount': len(cells), 'vertices': vertices, 'triangles': triangles}


def build(job):
    """Recreate the source scene before using the evidence to hypothesize extra volume."""
    job = Path(job).absolute()

    def read(name):
        return semantic_instances._input(job / name)

    scene, digest = read('objects.json')
    report, _ = read('report.json')
    if (not isinstance(scene, dict) or not isinstance(report, dict) or report.get('schema') != 'brainsnn.photo-objects.v1'
            or report.get('sceneSha256') != digest or not isinstance(report.get('decomposition'), dict)):
        raise ValueError('The original RGB scene and report must match.')
    cloud, cloud_sha = read('cloud.json')
    instances, receipt_sha = read('instances.json')
    manifest, mask_sha = read('frame-masks.json')
    frames, ledger_sha = read('output/camera-frames.json')
    replay = object_scene.build(job / 'cloud.json', job / 'instances.json', job=job,
                                masks=job / 'frame-masks.json', pitch=report['decomposition'].get('targetCellM'))
    proof = replay['capture']
    if (proof['source']['sourceSha256'] != cloud_sha or proof['instancesSha256'] != receipt_sha
            or proof['source']['ledgerSha256'] != ledger_sha or proof['maskSha256'] != mask_sha
            or any(scene.get(k) != replay[k] for k in ('schema', 'frame', 'units', 'objects'))):
        raise ValueError('Original camera evidence does not reproduce this scene.')
    views = {v['frame_id']: v for v in frames['frames']}
    masks = {v['frameId']: v for v in manifest['frames']}
    if (len(views) > 12 or len(instances['instances']) > 24
            or sum(m['height'] * m['width'] for m in masks.values()) > MAX_PIXELS):
        raise ValueError('Use at most 12 views, 16 MP of masks and 24 source objects.')
    transform = np.linalg.inv(np.vstack([cloud['fromSource'], [0, 0, 0, 1]]))
    xyz = np.asarray(cloud['points'])[:, :3]
    _, scale = object_names.source_points(xyz, cloud['fromSource'])
    objects, rejected = [], []
    for item in instances['instances']:
        stats = {'id': item['id'], 'viewCount': len(item['views']), 'parallaxDegrees': 0.}
        try:
            obj = _envelope(item, xyz[item['pointIndices']], views, masks, transform, scale,
                            proof['translationM'], stats)
            if obj['cellCount'] + sum(o['cellCount'] for o in objects) > object_scene.MAX_CELLS:
                raise Unsupported('Combined envelopes exceed the mesh budget.')
            objects.append(obj)
        except Unsupported as error:
            rejected.append({**stats, 'reason': str(error)})
    return {'schema': 'brainsnn.object-envelope.v1', 'hypothesisOnly': True, 'sceneSha256': digest,
            'frame': 'right-handed-y-up', 'units': 'm', 'cellSizeM': PITCH, 'objects': objects, 'rejected': rejected}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--job', type=Path, required=True, help='Original masked RGB photo-objects output folder')
    parser.add_argument('--out', type=Path, required=True, help='New review JSON file')
    args = parser.parse_args()
    overlay = build(args.job)
    with args.out.open('x', encoding='utf-8') as stream:
        json.dump(overlay, stream, separators=(',', ':'), allow_nan=False)
        stream.write('\n')


if __name__ == '__main__':
    main()
