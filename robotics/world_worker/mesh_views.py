"""Static GLB triangles and registered OpenCV pinhole views for local mesh operators."""
from __future__ import annotations

import hashlib
import json
import math
from pathlib import Path
import re

import numpy as np

from . import camera_frames as cf
from .demo_replay import decode_mesh
from .depth_reprojection import _intrinsics

VIEW_SCHEMA = 'brainsnn.mesh-camera-views.v1'
CONVENTIONS = dict(coordinateFrame='right-handed-y-up', cameraAxes='camera-x-right-y-down-z-forward',
                   poseConvention='camera-to-world', translationUnits='m')
MAX_FACES = 200_000
MAX_RASTER_PIXELS = 4_194_304
NEAR_M = 1e-6
ID = re.compile(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,63}')


def _bytes(path, limit):
    path = Path(path)
    if path.is_symlink() or not path.is_file() or not 0 < path.stat().st_size <= limit:
        raise ValueError(f'Missing, empty or oversized regular file: {path.name}.')
    with path.open('rb') as stream:
        data = stream.read(limit + 1)
    if not 0 < len(data) <= limit:
        raise ValueError('Input changed size while reading.')
    return data


def _static_triangles(doc):
    if doc.get('animations') or doc.get('skins'):
        raise ValueError('A static GLB without animations or skinning is required.')
    for node in doc.get('nodes', []):
        if node.get('extensions') or 'weights' in node:
            raise ValueError('Unsupported node extension or morph weights.')
        if 'matrix' in node:
            matrix = node['matrix']
            if len(matrix) != 16 or matrix[3::4] != [0, 0, 0, 1]:
                raise ValueError('A GLB node matrix must be affine.')
    for mesh in doc.get('meshes', []):
        for primitive in mesh['primitives']:
            if primitive.get('mode', 4) != 4 or primitive.get('targets') or primitive.get('extensions'):
                raise ValueError('Only static triangle primitives without geometry extensions are supported.')
    for view in doc.get('bufferViews', []):
        if view.get('extensions'):
            raise ValueError('Compressed GLB buffer views are unsupported.')
    for accessor in doc.get('accessors', []):
        if type(accessor.get('count')) is not int or not 0 < accessor['count'] <= MAX_FACES * 3:
            raise ValueError('GLB accessor count exceeds the triangle budget.')
        if 'sparse' in accessor:
            raise ValueError('Sparse GLB accessors are unsupported.')


def load_mesh(path, *, on_geometry=None):
    """Return scene-transformed triangles and the digest of the very bytes decoded."""
    path = Path(path)
    raw = _bytes(path, 50 * 1024**2)
    cf._text(path.name, 'GLB basename', 240)
    try:
        triangles, _ = decode_mesh(raw, max_faces=MAX_FACES, max_accessors=3_000_000,
                                   check_document=_static_triangles, on_geometry=on_geometry)
    except (IndexError, KeyError, TypeError, OverflowError, RecursionError) as error:
        raise ValueError('Malformed GLB triangle data.') from error
    if not len(triangles) or np.abs(triangles).max() > 10_000_000:
        raise ValueError('Empty or out-of-range model geometry.')
    return triangles, dict(name=path.name, sha256=hashlib.sha256(raw).hexdigest(), bytes=len(raw))


def _unique_keys(items):
    out = {}
    for key, value in items:
        if key in out:
            raise ValueError('Duplicate camera ledger key.')
        out[key] = value
    return out


def _asset_descriptor(frame, key):
    descriptor = frame[key]
    required = ('path', 'sha256', 'units', 'convention') if key == 'depth' else ('path', 'sha256')
    cf._exact(descriptor, required, f'{key} descriptor', ('width', 'height') if key == 'depth' else ())
    cf._relative(descriptor['path'])
    cf._sha(descriptor['sha256'])
    if key == 'depth' and (descriptor['units'], descriptor['convention']) != ('m', 'camera-z'):
        raise ValueError('Depth assets must declare camera-Z metres.')
    if key == 'depth' and ('width' in descriptor or 'height' in descriptor):
        if 'width' not in descriptor or 'height' not in descriptor:
            raise ValueError('Depth raster must declare both dimensions.')
        dw = cf._integer(descriptor['width'],1,frame['width'],'Depth width')
        dh = cf._integer(descriptor['height'],1,frame['height'],'Depth height')
        expected = scaled_frame(frame,max(dw,dh))
        if (dw,dh) != (expected['width'],expected['height']):
            raise ValueError('Depth grid must be the registered pixel-boundary resize of its photo.')


def load_views(path, source_sha256):
    """Read a source-bound camera ledger. Optional asset bytes are checked when consumed."""
    raw = _bytes(path, 1024**2)
    views = json.loads(raw, object_pairs_hook=_unique_keys)
    cf._exact(views, ('schema', 'sourceGlbSha256', 'poseSource', 'scaleBasis', 'frames', *CONVENTIONS),
              'mesh-camera views', ('syntheticFixture',))
    if 'syntheticFixture' in views and type(views['syntheticFixture']) is not bool:
        raise ValueError('syntheticFixture must be a boolean source-origin declaration.')
    if (views['schema'] != VIEW_SCHEMA or cf._sha(views['sourceGlbSha256']) != source_sha256
            or any(views[k] != v for k, v in CONVENTIONS.items())):
        raise ValueError('Camera ledger convention or source GLB hash mismatch.')
    for field in ('poseSource', 'scaleBasis'):
        value = cf._text(views[field], field, 256)
        if value.strip() != value:
            raise ValueError('Pose and scale provenance must be trimmed.')
    frames = views['frames']
    if not isinstance(frames, list) or not 1 <= len(frames) <= 32:
        raise ValueError('Camera ledgers need 1 to 32 registered frames.')
    seen = set()
    for frame in frames:
        cf._exact(frame, ('id', 'width', 'height', 'fx', 'fy', 'cx', 'cy', 'worldFromCamera'),
                  'camera frame', ('rgb', 'depth', 'excludeMask'))
        key = frame['id']
        if not isinstance(key, str) or not ID.fullmatch(key) or key in seen:
            raise ValueError('Camera frame IDs must be unique ASCII slugs.')
        seen.add(key)
        width = cf._integer(frame['width'], 1, 8192, 'Image width')
        height = cf._integer(frame['height'], 1, 8192, 'Image height')
        _intrinsics(frame, width, height)
        pose = cf._matrix(frame['worldFromCamera'], 4, 4, 'Camera-to-world pose')
        if pose[-1] != [0, 0, 0, 1]:
            raise ValueError('Camera-to-world pose must have affine last row.')
        cf._pose(pose[:3])
        if 'excludeMask' in frame and 'rgb' not in frame:
            raise ValueError('An exclusion mask requires a corresponding RGB photograph.')
        for kind in ('rgb', 'depth', 'excludeMask'):
            if kind in frame:
                _asset_descriptor(frame, kind)
    return views, hashlib.sha256(raw).hexdigest()


def read_asset(views_path, descriptor, max_bytes):
    """Read a regular sibling asset within the ledger tree and verify its byte digest."""
    root = Path(views_path).resolve().parent
    path = cf._path(root, descriptor['path'])
    data = _bytes(path, max_bytes)
    if hashlib.sha256(data).hexdigest() != cf._sha(descriptor['sha256']):
        raise ValueError('Asset SHA-256 does not match its camera descriptor.')
    return data


def scaled_frame(frame, max_edge):
    """Resize the pinhole raster around pixel boundaries, preserving its field of view."""
    cf._integer(max_edge, 1, 8192, 'Maximum raster edge')
    w, h = frame['width'], frame['height']
    scale = min(1., max_edge / max(w, h))
    width, height = max(1, round(w * scale)), max(1, round(h * scale))
    sx, sy = width / w, height / h
    return {**frame, 'width': width, 'height': height, 'fx': frame['fx'] * sx, 'fy': frame['fy'] * sy,
            'cx': (frame['cx'] + .5) * sx - .5, 'cy': (frame['cy'] + .5) * sy - .5}


def _clip_near(vertices):
    """Sutherland-Hodgman clipping against positive camera depth."""
    kept = []
    prev = vertices[-1]
    for cur in vertices:
        if (cur[2] >= NEAR_M) != (prev[2] >= NEAR_M):
            cut = prev + (cur - prev) * ((NEAR_M - prev[2]) / (cur[2] - prev[2]))
            cut[2] = NEAR_M
            kept.append(cut)
        if cur[2] >= NEAR_M:
            kept.append(cur)
        prev = cur
    return [np.array((kept[0], kept[i], kept[i + 1])) for i in range(1, len(kept) - 1)]


def rasterize(triangles, frame):
    """Perspective-correct, double-sided nearest-surface raster. Misses have Z=normal=0 and face=-1."""
    w, h = frame['width'], frame['height']
    if w * h > MAX_RASTER_PIXELS:
        raise ValueError('Raster exceeds the per-view working pixel budget.')
    fx, fy, cx, cy = (frame[k] for k in ('fx', 'fy', 'cx', 'cy'))
    pose = np.asarray(frame['worldFromCamera'])
    faces = (triangles - pose[:3, 3]) @ pose[:3, :3]
    normal = np.cross(faces[:, 1] - faces[:, 0], faces[:, 2] - faces[:, 0])
    length = np.linalg.norm(normal, axis=1)
    keep = (length > 0) & (faces[:, :, 2].max(axis=1) >= NEAR_M)
    # Drop triangles wholly outside one side plane before scanning bounding boxes.
    x, y, z = faces.transpose(2, 0, 1)
    u, v = fx * x + cx * z, fy * y + cy * z
    keep &= ~((u < 0).all(axis=1) | (v < 0).all(axis=1)
              | (u > (w-1) * z).all(axis=1) | (v > (h-1) * z).all(axis=1))
    normal[keep] /= length[keep, None]
    normal[np.einsum('ij,ij->i', normal, faces[:, 0]) > 0] *= -1
    depth = np.full((h, w), np.inf)
    ids = np.full((h, w), -1, dtype=np.int32)
    tested = 0
    for index in np.flatnonzero(keep):
        face = faces[index]
        pieces = [face] if face[:, 2].min() >= NEAR_M else _clip_near(face)
        for tri in pieces:
            inv_z = 1 / tri[:, 2]
            u = fx * tri[:, 0] * inv_z + cx
            v = fy * tri[:, 1] * inv_z + cy
            x0, x1 = max(0, math.ceil(min(u) - 1e-8)), min(w-1, math.floor(max(u) + 1e-8))
            y0, y1 = max(0, math.ceil(min(v) - 1e-8)), min(h-1, math.floor(max(v) + 1e-8))
            if x1 < x0 or y1 < y0:
                continue
            denom = (v[1]-v[2])*(u[0]-u[2]) + (u[2]-u[1])*(v[0]-v[2])
            if abs(denom) <= 1e-16:
                continue
            tested += (x1-x0+1) * (y1-y0+1)
            if tested > 100_000_000:
                raise ValueError('Raster triangle overlap exceeds the CPU work budget.')
            yy, xx = np.ogrid[y0:y1+1, x0:x1+1]
            a = ((v[1]-v[2])*(xx-u[2]) + (u[2]-u[1])*(yy-v[2])) / denom
            b = ((v[2]-v[0])*(xx-u[2]) + (u[0]-u[2])*(yy-v[2])) / denom
            c = 1 - a - b
            inside = (a >= -1e-10) & (b >= -1e-10) & (c >= -1e-10)
            reciprocal = a*inv_z[0] + b*inv_z[1] + c*inv_z[2]
            distances = np.full(a.shape, np.inf)
            np.divide(1., reciprocal, where=inside & (reciprocal > 0), out=distances)
            region = depth[y0:y1+1, x0:x1+1]
            nearer = distances < region
            region[nearer] = distances[nearer]
            ids[y0:y1+1, x0:x1+1][nearer] = index
    hit = ids >= 0
    depth[~hit] = 0
    normals = np.zeros((h, w, 3), dtype=np.float32)
    normals[hit] = normal[ids[hit]]
    return depth.astype(np.float32), normals, ids
