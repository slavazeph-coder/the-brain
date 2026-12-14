"""Carry source component/side IDs through camera grouping without relabelling assets."""
from __future__ import annotations

import hashlib
import json
import re
import struct

import numpy as np

SCHEMA = 'brainsnn.room-baked-owners.v1'
SIDES = ('+x', '-x', '+y', '-y', '+z', '-z', 'top', 'bottom', 'surface')
MAX_BYTES = 24 * 1024**2


def _sides(node, extras, geometry):
    """Use explicit authoring first, then local axes of compiler boxes before world rotation."""
    count = len(geometry.faces)
    if 'face' in extras:
        if extras['face'] not in SIDES:
            raise ValueError('Unknown explicit component face.')
        return [extras['face']] * count
    kind = extras.get('componentKind')
    if kind is None:
        # Legacy Blender exports have stable object names but editable labels.
        if re.fullmatch(r'wall_[0-9]+(?:_part_[0-9]+)?', node):
            kind = 'wall'
        elif node == 'floor_observed':
            kind = 'floor'
    if kind not in ('wall', 'floor'):
        return ['surface'] * count
    normals = np.asarray(geometry.face_normals)
    sides = np.full(count, 'surface', dtype=object)
    # Withhold inclined and degenerate triangles from axis-specific paint.
    for axis, letter in enumerate('xyz'):
        for sign, prefix in ((1, '+'), (-1, '-')):
            if kind == 'floor' and axis != 1:
                continue
            face = ('top' if sign > 0 else 'bottom') if kind == 'floor' else prefix + letter
            sides[normals[:, axis] * sign > 1 - 1e-6] = face
    return sides.tolist()


class SourceFaces:
    """Collect exactly the source rows that mesh_views.load_mesh emits."""

    def __init__(self):
        self.components = []
        self.sides = []
        self.clouds = set()

    def collect(self, node, extras, geometry):
        component = extras.get('componentId')
        n = len(geometry.faces)
        if component is None or extras.get('provenance') == 'unknown':
            self.components.extend([None] * n)
            self.sides.extend([None] * n)
            return
        if not isinstance(component, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,95}', component):
            raise ValueError('Invalid GLB component ID.')
        cloud = extras.get('cloudPointsSha256')
        if cloud is not None and (not isinstance(cloud, str) or not re.fullmatch('[a-f0-9]{64}', cloud)):
            raise ValueError('Invalid component cloud SHA-256.')
        self.clouds.add(cloud)
        self.components.extend([component] * n)
        self.sides.extend(_sides(str(node), extras, geometry))

    def bind(self, source_sha, triangles, glb, emitted):
        if len(self.components) != len(triangles) or len(self.sides) != len(triangles):
            raise ValueError('Component metadata differs from the loaded triangle count.')
        parts = _verify_parts(triangles, glb, emitted)
        record = {'schema': SCHEMA, 'sourceGlbSha256': source_sha,
                  'texturedGlbSha256': hashlib.sha256(glb).hexdigest(),
                  'componentByFace': self.components, 'sideByFace': self.sides,
                  'parts': parts, 'metricAccuracyValidated': False, 'physicalRobotValidated': False}
        if len(self.clouds) == 1 and None not in self.clouds:
            record['cloudPointsSha256'] = next(iter(self.clouds))
        blob = (json.dumps(record, separators=(',', ':'), allow_nan=False) + '\n').encode()
        if len(blob) > MAX_BYTES:
            raise ValueError('Component sidecar exceeds its byte budget.')
        return blob


def _verify_parts(triangles, glb, emitted):
    """Read back only the tightly packed format produced by surface_part/export_glb.

    GLB mesh indices are in document order, which may differ from scene traversal.
    Check serialized positions and winding before publishing the ownership file.
    """
    n, = struct.unpack_from('<I', glb, 12)
    doc = json.loads(glb[20:20+n])
    binary = memoryview(glb)[28+n:]

    def accessor(index, shape):
        acc = doc['accessors'][index]
        view = doc['bufferViews'][acc['bufferView']]
        dtype = ({5126:'<f4'} if shape == 'VEC3' else {5121:'u1', 5123:'<u2', 5125:'<u4'}).get(acc['componentType'])
        width = 3 if shape == 'VEC3' else 1
        if (not dtype or acc['type'] != shape or view['buffer'] != 0 or 'sparse' in acc
                or view.get('byteStride', width * np.dtype(dtype).itemsize) != width * np.dtype(dtype).itemsize):
            raise ValueError('Unexpected baked geometry accessor.')
        return np.frombuffer(binary, dtype, acc['count'] * width,
                             view.get('byteOffset', 0) + acc.get('byteOffset', 0))

    names = [m['name'] for m in doc['meshes']]
    if len(names) != len(emitted) or set(names) != set(emitted):
        raise ValueError('Baked geometry names differ from the emitted camera groups.')
    if sorted(n['mesh'] for n in doc['nodes'] if 'mesh' in n) != list(range(len(names))):
        raise ValueError('Unexpected instancing in baked geometry.')
    for node in doc['nodes']:
        if (any(k in node for k in ('rotation', 'translation', 'scale'))
                or ('matrix' in node and not np.array_equal(node['matrix'], np.eye(4).ravel()))):
            raise ValueError('Unexpected transform in baked geometry.')
    parts = []
    seen = np.zeros(len(triangles), dtype=bool)
    for index, mesh in enumerate(doc['meshes']):
        name = mesh['name']
        rows = np.asarray(emitted[name])
        if (rows.ndim != 1 or rows.dtype.kind not in 'iu' or np.any(rows < 0) or np.any(rows >= len(seen))
                or np.any(seen[rows]) or len(np.unique(rows)) != len(rows)):
            raise ValueError('Repeated or invalid source triangle.')
        seen[rows] = True
        primitive, = mesh['primitives']
        material = doc['materials'][primitive['material']]['pbrMetallicRoughness']
        textured = name != 'no-photo-coverage'
        if primitive.get('mode', 4) != 4 or ('baseColorTexture' in material) != textured:
            raise ValueError('Unexpected baked topology or photo material.')
        points = accessor(primitive['attributes']['POSITION'], 'VEC3').reshape(-1, 3)
        indices = accessor(primitive['indices'], 'SCALAR')
        if (np.any(indices >= len(points)) or len(indices) != len(rows) * 3
                or not np.array_equal(points[indices].reshape(-1, 3, 3), triangles[rows].astype('<f4'))):
            raise ValueError('Baked triangle order or geometry changed.')
        parts.append({'mesh': index, 'primitive': 0, 'geometry': name,
                      'textured': textured, 'sourceFaces': rows.tolist()})
    if not seen.all():
        raise ValueError('Missing baked source triangle.')
    return parts
