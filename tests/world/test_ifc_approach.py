"""Native IFC approach measurements use solids, even when the reads disagree."""
import math

import pytest

from robotics.scene_compiler.component_graph import attach_component_ids
from robotics.scene_compiler.ifc_export import write_ifc
from robotics.world_worker import ifc_approach, room_pilot


def _fixture(path, *, rotated=False, obstacle=False, second_wall=True):
    angle = math.radians(31 if rotated else 0)

    def wall(name, x):
        return {'name': name, 'centre': [x * math.cos(angle), 1., -x * math.sin(angle)],
                'size': [.2, 2., 2.], 'yaw_degrees': -math.degrees(angle)}

    walls = [wall('left', -.8)]
    if second_wall:
        walls.append(wall('right', .8))
    if obstacle:
        walls.append(wall('obstacle', 0.))
    digest = 'a' * 64
    scene = {'schema': 'brainsnn.scene.v1', 'units': 'm', 'floor_y': 0., 'walls': walls,
             'objects': [], 'unknown': [], 'scale': {'source': 'user-measured'}, 'cloudPointsSha256': digest}
    write_ifc(path, attach_component_ids(scene, digest))
    endpoints = [[x * math.cos(angle), x * math.sin(angle), .6] for x in (-.67, .73)]
    return digest, endpoints


def test_ifc_approach_reads_real_rotated_surfaces_and_keeps_held_out_error(tmp_path):
    pytest.importorskip('ifcopenshell')
    path = tmp_path / 'scene.ifc'
    digest, endpoints = _fixture(path, rotated=True)
    marks = {'spans': [{'id': name, 'role': 'held-out', 'distanceMeters': value, 'uncertaintyMeters': .001,
                        'instrument': 'Test fixture', 'method': 'tape', 'measuredOn': '2026-12-04'}
                       for name, value in [('check_1', 1.), ('check_3', 1.48)]]}
    result = room_pilot.opening_checks(path, {}, digest, marks,
                {'check_1': {'openingKey': 'entry', 'axis': 'width'}},
                scale_basis='user-measured', absolute_tolerance_m=.03,
                approach_section={'spanId': 'check_3', 'endpoints': endpoints})
    row = result['approach']
    assert row['status'] == 'outside-tolerance'
    assert row['exportedMeters'] == pytest.approx(1.4)
    assert row['absoluteErrorMeters'] == pytest.approx(.08, abs=1e-6)
    assert row['endpointOffsetsMeters'] == pytest.approx([.03, .03], abs=1e-6)
    assert len(set(row['boundaryIfcGlobalIds'])) == 2
    assert result['unmappedHeldOutSpanIds'] == []


@pytest.mark.parametrize(('fixture', 'reason'), [({'obstacle': True}, 'inside an IFC solid'),
                                                ({'second_wall': False}, 'No opposing')])
def test_approach_abstains_when_section_lacks_clear_matching_boundaries(tmp_path, fixture, reason):
    ifcopenshell = pytest.importorskip('ifcopenshell')
    path = tmp_path / 'scene.ifc'
    _, endpoints = _fixture(path, **fixture)
    with pytest.raises(ValueError, match=reason):
        ifc_approach.width(ifcopenshell.open(str(path)), endpoints)


def test_approach_uses_camera_to_scene_transform_and_missing_landmarks_abstain():
    landmarks = [{'id': 'a', 'status': 'available', 'positionReconstructionUnits': [1., 2., 3.]},
                 {'id': 'b', 'status': 'available', 'positionReconstructionUnits': [4., 5., 6.]}]
    span = {'landmarks': ['a', 'b']}
    transform = [[2, 0, 0, 1], [0, 2, 0, -2], [0, 0, -2, .5]]
    assert ifc_approach.from_camera(landmarks, span, transform) == [[3., 5.5, 2.], [9., 11.5, 8.]]
    assert ifc_approach.from_camera(landmarks[:1], span, transform) is None
