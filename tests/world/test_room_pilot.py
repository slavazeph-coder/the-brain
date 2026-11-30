import pytest
from robotics.scene_compiler.component_graph import attach_component_ids
from robotics.scene_compiler.ifc_export import write_ifc
from robotics.world_worker import room_pilot as pilot


@pytest.fixture
def doorway(tmp_path):
    wall = dict(name='wall_1', label='wall', provenance='observed', centre=[0, 1.5, 0],
                size=[4, 3, .2], yaw_degrees=30, support_points=120)
    opening = dict(id='entry', hostWall='wall_1', offsetMeters=1, widthMeters=1, heightMeters=2,
                   sillMeters=0, kind='door', reviewed=True, host={k: wall[k] for k in ('centre', 'size', 'yaw_degrees')})
    evidence = dict(captureReceiptSha256='a'*64, sourceVideoSha256='b'*64, fusionPlySha256='c'*64)
    scene = dict(schema='brainsnn.scene.v1', units='m', floor_y=0, walls=[wall], objects=[], unknown=[],
                 openings=[opening], comparisonEvidence=evidence,
                 scale=dict(source='model-estimated', metresPerUnit=1, selfReported=False, verified=False))
    path = tmp_path / 'scene.ifc'
    write_ifc(path, attach_component_ids(scene, 'd'*64))
    marks = {'spans': [dict(id=k, role='calibration' if k=='scale' else 'held-out', distanceMeters=v,
                            uncertaintyMeters=.001, measuredOn='2026-11-22', instrument='fixture', method='authored')
                        for k,v in [('w',1.01), ('h',2.1), ('other',2.), ('scale',1.)]]}
    return path, evidence, 'd'*64, marks


def test_native_readback_ignores_property_dimensions(doorway):
    path = doorway[0]
    import ifcopenshell
    model = ifcopenshell.open(str(path))
    prop = next(p for p in model.by_type('IfcPropertySingleValue') if p.Name == 'WidthMetres')
    prop.NominalValue.wrappedValue = 42.
    model.write(str(path))
    report = pilot.opening_checks(*doorway, {'w': dict(openingKey='entry', axis='width'),
                                             'h': dict(openingKey='entry', axis='height')})
    assert [r['exportedMeters'] for r in report['checks']] == pytest.approx([1.,2.])
    assert [r['status'] for r in report['checks']] == ['within-tolerance','outside-tolerance']
    assert report['unmappedHeldOutSpanIds'] == ['other']
    assert not report['referenceIndependenceVerified']


def test_missing_opening_and_invalid_bindings(doorway):
    binding = dict(openingKey='absent', axis='width')
    assert pilot.opening_checks(*doorway, {'w':binding})['checks'][0]['status'] == 'unavailable'
    for invalid in ({'scale': binding}, {'w':binding,'h':binding}):
        with pytest.raises(ValueError):
            pilot.opening_checks(*doorway, invalid)
    with pytest.raises(ValueError, match='source'):
        pilot.opening_checks(doorway[0], doorway[1], 'f'*64, doorway[3], {'w':binding})


def test_user_measured_opening_requires_its_actual_scale_and_lineage(doorway):
    import ifcopenshell

    path, evidence, points, marks = doorway
    model = ifcopenshell.open(str(path))
    scale = next(p for p in model.by_type('IfcPropertySingleValue') if p.Name == 'ScaleSource')
    scale.NominalValue.wrappedValue = 'user-measured'
    model.write(str(path))
    binding = {'w': {'openingKey': 'entry','axis': 'width'}}
    with pytest.raises(ValueError, match='native scale'):
        pilot.opening_checks(path, evidence, points, marks, binding)
    with pytest.raises(ValueError, match='capture hashes'):
        pilot.opening_checks(path, {}, points, marks, binding, scale_basis='user-measured')
    result = pilot.opening_checks(path, evidence, points, marks, binding, scale_basis='user-measured')
    assert result['scaleBasis'] == 'native-user-measured'
    assert result['checks'][0]['exportedMeters'] == pytest.approx(1.0)
    assert result['surveyAccuracyValidated'] is False


@pytest.mark.parametrize(('reading', 'expected'), [(1.03, 'within-tolerance'), (1.031, 'outside-tolerance')])
def test_doorway_gate_reads_actual_solid_at_three_centimetres(doorway, reading, expected):
    _, _, _, marks = doorway
    marks['spans'][0].update(distanceMeters=reading, uncertaintyMeters=.08)
    binding = {'w': {'openingKey': 'entry', 'axis': 'width'}}
    row = pilot.opening_checks(*doorway, binding, absolute_tolerance_m=.03)['checks'][0]
    assert row['status'] == expected
    assert row['toleranceMeters'] == .03
    assert row['uncertaintyMeters'] == .08
