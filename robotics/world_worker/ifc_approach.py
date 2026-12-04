"""Read a doorway approach cross-section from the actual exported IFC solids."""
import math

import numpy as np

MAX_HEIGHT_DIFFERENCE_M = .05
MAX_ENDPOINT_OFFSET_M = .15
HIT_EPSILON = 1e-7


def from_camera(landmarks, span, transform):
    """Place the triangulated endpoints in the IFC Z-up coordinate frame."""
    points = {p['id']: p['positionReconstructionUnits'] for p in landmarks if p['status'] == 'available'}
    if any(key not in points for key in span['landmarks']):
        return None
    matrix = np.asarray(transform, dtype=float)
    if matrix.shape != (3, 4) or not np.isfinite(matrix).all():
        raise ValueError('The camera-to-scene transform is unavailable or invalid.')
    endpoints = []
    for key in span['landmarks']:
        x, height, z = matrix @ [*points[key], 1.]
        endpoints.append([float(x), float(-z), float(height)])
    return endpoints


def _intersections(vertices, faces, midpoint, along):
    """Intersect an infinite line with the faces and merge triangle edge duplicates."""
    triangles = vertices[faces]
    a, b, c = np.moveaxis(triangles, 1, 0)
    edge1, edge2 = b - a, c - a
    normal = np.cross(along, edge2)
    determinant = np.einsum('ij,ij->i', edge1, normal)
    valid = np.abs(determinant) > HIT_EPSILON
    relative = midpoint - a
    cross = np.cross(relative, edge1)
    inv = np.divide(1., determinant, out=np.zeros_like(determinant), where=valid)
    u = inv * np.einsum('ij,ij->i', relative, normal)
    v = inv * (cross @ along)
    valid &= (u >= -HIT_EPSILON) & (v >= -HIT_EPSILON) & (u + v <= 1 + HIT_EPSILON)
    distances = sorted(inv[valid] * np.einsum('ij,ij->i', edge2[valid], cross[valid]))
    hits = []
    for distance in distances:
        if not hits or distance - hits[-1] > HIT_EPSILON:
            hits.append(float(distance))
    return hits


def width(model, endpoints):
    """Measure the nearest opposing modeled solids at the frozen approach section.

    Landmarks select a section and associate its boundaries. Their separation
    and the held-out field reading are never used as the measured IFC width.
    """
    import ifcopenshell.geom
    from ifcopenshell.util.element import get_psets
    from ifcopenshell.util.shape import get_faces, get_vertices

    points = np.asarray(endpoints, dtype=float)
    if points.shape != (2, 3) or not np.isfinite(points).all():
        raise ValueError('Both approach landmarks must triangulate into IFC coordinates.')
    delta = points[1] - points[0]
    span = math.hypot(*delta[:2])
    if abs(delta[2]) > MAX_HEIGHT_DIFFERENCE_M or span < .10:
        raise ValueError('Mark a horizontal approach between two distinct surfaces at the same height.')
    along = np.array([delta[0] / span, delta[1] / span, 0.])
    midpoint = points.mean(axis=0)
    settings = ifcopenshell.geom.settings()
    settings.set('use-world-coords', True)
    left, right = [], []
    for name in ('IfcWall', 'IfcFurniture', 'IfcBuildingElementProxy', 'IfcDoor'):
        for item in model.by_type(name):
            if get_psets(item).get('Pset_BrainSNN', {}).get('Provenance') == 'unknown':
                continue
            shape = ifcopenshell.geom.create_shape(settings, item)
            vertices = get_vertices(shape.geometry)
            if not len(vertices) or not np.isfinite(vertices).all():
                raise ValueError('An IFC obstacle has no readable solid.')
            hits = _intersections(vertices, get_faces(shape.geometry), midpoint, along)
            if len(hits) % 2 or any(lo <= 0 <= hi for lo, hi in zip(hits[::2], hits[1::2])):
                raise ValueError('The approach section touches an ambiguous edge or starts inside an IFC solid.')
            left.extend((hit, item.GlobalId) for hit in hits if hit < 0)
            right.extend((hit, item.GlobalId) for hit in hits if hit > 0)
    if not left or not right:
        raise ValueError('No opposing modeled IFC surfaces bound this approach section.')
    a, b = max(left), min(right)
    offsets = [abs(a[0] + span / 2), abs(b[0] - span / 2)]
    if a[1] == b[1] or max(offsets) > MAX_ENDPOINT_OFFSET_M:
        raise ValueError('The first IFC surfaces do not match the two marked approach boundaries.')
    return {'exportedMeters': b[0] - a[0], 'boundaryIfcGlobalIds': [a[1], b[1]],
            'endpointOffsetsMeters': offsets, 'sectionIfcXYZMeters': points.tolist()}
