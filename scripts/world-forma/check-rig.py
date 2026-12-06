"""Check assembly clearances in the released millimetre 3MF triangle meshes."""
from math import isclose
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile


ASSETS = Path(__file__).resolve().parents[2] / 'brainsnn-r3f-app/public/world/forma'
NS = {'m': 'http://schemas.microsoft.com/3dmanufacturing/core/2015/02'}


def read_triangles(filename):
    with ZipFile(ASSETS / filename) as archive:
        model = ET.fromstring(archive.read('3D/3dmodel.model'))
    assert model.attrib['unit'] == 'millimeter', filename
    meshes = model.findall('m:resources/m:object/m:mesh', NS)
    assert len(meshes) == 1, filename
    mesh = meshes[0]
    vertices = [tuple(float(v.attrib[axis]) for axis in 'xyz')
                for v in mesh.findall('m:vertices/m:vertex', NS)]
    return [tuple(vertices[int(t.attrib[i])] for i in ('v1', 'v2', 'v3'))
            for t in mesh.findall('m:triangles/m:triangle', NS)]


def expect_faces(triangles, x, y, *expected_z):
    """Intersect a vertical line with the manufactured mesh, ignoring vertical faces."""
    heights = []
    for (ax, ay, az), (bx, by, bz), (cx, cy, cz) in triangles:
        determinant = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
        if abs(determinant) < 1e-9:
            continue
        u = ((x - ax) * (cy - ay) - (y - ay) * (cx - ax)) / determinant
        v = ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / determinant
        if u >= -1e-8 and v >= -1e-8 and u + v <= 1 + 1e-8:
            heights.append(az + u * (bz - az) + v * (cz - az))
    actual = sorted({round(value, 3) for value in heights})
    assert len(actual) == len(expected_z) and all(
        isclose(a, b, abs_tol=0.01) for a, b in zip(actual, expected_z)
    ), f'At ({x}, {y}) expected faces {expected_z}, found {actual}'


def check():
    cradle = read_triangles('landscape-cradle.3mf')
    bay = read_triangles('accessory-bay.3mf')
    # Phone slot, end guides, screen-side supports, lower lip and strap openings.
    for x in (-89, -42, 0, 42, 89):
        for y in (-20.8, -6.2):
            expect_faces(cradle, x + 0.08, y, 0, 8)
    for x in (-92, 92):
        expect_faces(cradle, x, -13.5, 0, 21)
    for x in (-42, 42):
        expect_faces(cradle, x, -3, 0, 40)
    expect_faces(cradle, 30, -23, 0, 18)
    for x in (-58, 58):
        for y in (-31, 7):
            for side in (-6.5, 6.5):
                expect_faces(cradle, x + side, y + 1)
    expect_faces(cradle, 0.03, 0.03)  # Metal tripod nut seat and through clearance.
    expect_faces(cradle, 0.03, 5.5, 0, 2.3)
    expect_faces(cradle, 0.03, 16)  # The cable pass remains ahead of the tray edge.
    # Assembled bay is raised 8 mm and translated +60 mm along Y. Check each
    # shared fastener clears both floors and has surrounding material on both.
    for x in (-32, 32):
        for dx, dy in ((2.05, 0), (-2.05, 0), (0, 2.05), (0, -2.05)):
            expect_faces(cradle, x + dx, 32 + dy)
            expect_faces(bay, x + dx, 32 - 60 + dy)
        expect_faces(cradle, x + 3.5, 32, 0, 8)
        expect_faces(bay, x + 3.5, -28, 0, 4)
    # Verify the board patterns through the captive nuts, posts and surrounding floor.
    for x in (-39, 19):
        for y in (-24.5, 24.5):
            expect_faces(bay, x + 1.28, y)
            expect_faces(bay, x + 2, y, 2.3, 10)
            expect_faces(bay, x + 3.5, y, 0, 10)
            expect_faces(bay, x + 4, y, 0, 4)
    for x, y in ((49, 0), (-20, -37), (10, 37)):
        expect_faces(bay, x, y, 0, 4)
    print('3MF fit checks passed for landscape phone slot, straps, tripod seat, shared M4 holes and Pi tray.')


if __name__ == '__main__':
    check()
