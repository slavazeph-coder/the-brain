"""Native IFC4 geometry/readback and official, pinned BCF2.1 XSD validation.

The fixture is authored software evidence, not an installed MEP system.
"""
import hashlib
import json
import math
from pathlib import Path
import subprocess
import zipfile

import ifcopenshell
import ifcopenshell.geom
import ifcopenshell.validate
from ifcopenshell.util.element import get_pset
import numpy as np
from lxml import etree
import pytest


ROOT = Path(__file__).resolve().parents[2]
SCHEMAS = Path(__file__).parent / 'fixtures' / 'bcf-2.1'
SCHEMA_HASHES = {
    'markup.xsd': '15e9af22065870d93ad45431147748adc5b32ef830d6dfe7b4eb10cf5e6c4441',
    'version.xsd': 'bb1d108e349423fef4a69ecc1648797e7e73a18ee994bcdf98f978a6a3adf899',
    'visinfo.xsd': 'c46100eeab8211ecd62b888fdb41d1c0c47b74fa210e35da18259ddf6156e7b9',
}
GENERATE = r"""
import fs from 'node:fs';
import path from 'node:path';
import {coordinationExample,checkCoordination,normalizeCoordination} from './brainsnn-r3f-app/public/world/trade-coordination.mjs';
import {coordinationModelSha256,coordinationIFC,coordinationBCF} from './brainsnn-r3f-app/public/world/trade-coordination-export.mjs';
const base=await coordinationExample();
base.name="Coordination d'été 🔧";
base.bounds={min:[0,0,0],max:[12,12,12]};
base.obstacles[0].ifcGlobalId='0111111111111111111111';
base.routes=['hvac','water','drainage','power','lighting','gas','pool','fire'].map((trade,i)=>({
  id:'route-'+trade,name:trade+' supplied route',trade,
  points:i===0?[[1,2.5,3],[9,2.5,3],[9,3.5,3]]:i===1?[[3,1,1],[3,4,7]]:[[1,1+i*.4,1+i*.4],[9,1+i*.4,1+i*.4]],
  width:.2,height:.3,clearance:.1,locked:false,unitCost:i===0?0:i===1?12.5:null,
}));
base.review={jurisdiction:'Toronto',codeEdition:'Operator-supplied edition, not assessed',reviewer:'Test reviewer',notes:'Authored parser fixture'};
const model=normalizeCoordination(base),report=checkCoordination(model),modelSha256=coordinationModelSha256(model);
const options={modelSha256,createdAt:'2026-12-02T17:00:00.000Z'},out=process.argv[1];
fs.writeFileSync(path.join(out,'trade-coordination.ifc'),coordinationIFC(model,report,options));
fs.writeFileSync(path.join(out,'trade-coordination.bcfzip'),coordinationBCF(model,report,options));
fs.writeFileSync(path.join(out,'inputs.json'),JSON.stringify({model,report,modelSha256}));
"""


@pytest.fixture(scope='module')
def exported(tmp_path_factory):
    directory = tmp_path_factory.mktemp('trade-interchange')
    result = subprocess.run(['node', '--input-type=module', '-e', GENERATE, str(directory)],
                            cwd=ROOT, capture_output=True, text=True, timeout=60, check=False)
    assert result.returncode == 0, result.stderr
    inputs = json.loads((directory / 'inputs.json').read_text())
    return directory, inputs, ifcopenshell.open(str(directory / 'trade-coordination.ifc'))


def test_ifc4_reopens_with_valid_schema_typed_segments_and_qualification(exported):
    _, inputs, reopened = exported
    assert reopened.schema == 'IFC4'
    logger = ifcopenshell.validate.json_logger()
    ifcopenshell.validate.validate(reopened, logger, express_rules=True)
    assert not logger.statements, logger.statements
    assert reopened.by_type('IfcProject')[0].Name == "Coordination d'été 🔧"
    assert len(reopened.by_type('IfcDuctSegment')) == 2
    assert len(reopened.by_type('IfcPipeSegment')) == 5
    assert len(reopened.by_type('IfcCableSegment')) == 2
    assert len(reopened.by_type('IfcDistributionSystem')) == 8
    units = reopened.by_type('IfcProject')[0].UnitsInContext.Units
    assert len(units) == 1 and units[0].UnitType == 'LENGTHUNIT' and units[0].Name == 'METRE'
    global_ids = [e.GlobalId for e in reopened.by_type('IfcRoot')]
    assert len(set(global_ids)) == len(global_ids)
    for element in reopened.by_type('IfcElement') + reopened.by_type('IfcProject'):
        properties = get_pset(element, 'Pset_BrainSNN_TradeCoordination')
        assert properties['SourceSha256'] == inputs['model']['source']['sha256']
        assert properties['ModelSha256'] == inputs['modelSha256']
        assert properties['MetricVerified'] is False
        assert properties['EngineeringDesignVerified'] is False
        assert properties['CodeCompliance'] == 'not-assessed'
    obstacle = reopened.by_type('IfcBuildingElementProxy')[0]
    props = get_pset(obstacle, 'Pset_BrainSNN_TradeCoordination')
    assert obstacle.GlobalId != '0111111111111111111111'
    assert props['SourceIfcGlobalId'] == '0111111111111111111111'
    for system in reopened.by_type('IfcDistributionSystem'):
        assert len(system.IsGroupedBy) == 1
        assert all(e.is_a('IfcFlowSegment') for e in system.IsGroupedBy[0].RelatedObjects)


def test_native_tessellation_preserves_conservative_bounds_and_y_to_z_transform(exported):
    _, inputs, reopened = exported
    source = inputs['model']
    routes = {r['id']: r for r in source['routes']}
    obstacles = {o['id']: o for o in source['obstacles']}
    settings = ifcopenshell.geom.settings()
    settings.set(settings.USE_WORLD_COORDS, True)
    for element in reopened.by_type('IfcElement'):
        props = get_pset(element, 'Pset_BrainSNN_TradeCoordination')
        key = props['CoordinationId']
        if key in obstacles:
            lo, hi = obstacles[key]['min'], obstacles[key]['max']
        else:
            route = routes[key]
            index = int(props['SegmentIndex'])
            start, end = route['points'][index:index+2]
            assert json.loads(props['StartSourceYUp']) == start
            assert json.loads(props['EndSourceYUp']) == end
            half = [route['width']/2, route['height']/2, route['width']/2]
            lo = [min(start[k], end[k])-half[k] for k in range(3)]
            hi = [max(start[k], end[k])+half[k] for k in range(3)]
            assert props['CentrelineLengthMetres'] == pytest.approx(math.dist(start, end))
            assert props['ClearanceIncludedInBody'] is False
        # Independent coordinate transform: source X remains X, source Z becomes -Y,
        # and source Y becomes Z. Neither camera centering nor display scale may leak in.
        expected_min = [lo[0], -hi[2], lo[1]]
        expected_max = [hi[0], -lo[2], hi[1]]
        shape = ifcopenshell.geom.create_shape(settings, element)
        vertices = np.asarray(shape.geometry.verts).reshape(-1, 3)
        assert vertices.min(axis=0) == pytest.approx(expected_min, abs=1e-7)
        assert vertices.max(axis=0) == pytest.approx(expected_max, abs=1e-7)
        assert len(shape.geometry.faces) == 36  # Six triangulated faces for the box.


def test_bcf_validates_with_unmodified_pinned_official_xsds_and_resolves_ifc_components(exported):
    directory, inputs, reopened = exported
    parser = etree.XMLParser(resolve_entities=False, no_network=True)
    schemas = {}
    for name, digest in SCHEMA_HASHES.items():
        raw = (SCHEMAS / name).read_bytes()
        assert hashlib.sha256(raw).hexdigest() == digest
        schemas[name] = etree.XMLSchema(etree.fromstring(raw, parser))
    ids = {e.GlobalId for e in reopened.by_type('IfcRoot')}
    project = reopened.by_type('IfcProject')[0]
    with zipfile.ZipFile(directory / 'trade-coordination.bcfzip') as archive:
        assert archive.testzip() is None
        directories = [e for e in archive.infolist() if e.is_dir()]
        assert len(directories) == len(inputs['report']['issues'])
        schemas['version.xsd'].assertValid(etree.fromstring(archive.read('bcf.version'), parser))
        for folder, issue in zip(directories, inputs['report']['issues']):
            markup = etree.fromstring(archive.read(folder.filename+'markup.bcf'), parser)
            schemas['markup.xsd'].assertValid(markup)
            assert markup.find('Topic').attrib['Guid'] == folder.filename.rstrip('/')
            assert markup.find('Topic').attrib['TopicStatus'] == 'Open'
            description = markup.findtext('Topic/Description')
            assert inputs['model']['source']['sha256'] in description
            assert inputs['modelSha256'] in description
            assert 'not assessed' in description
            assert markup.find('Header/File').attrib['IfcProject'] == project.GlobalId
            assert markup.findtext('Header/File/Filename') == 'trade-coordination.ifc'
            ref = markup.find('Viewpoints')
            view = etree.fromstring(archive.read(folder.filename+ref.findtext('Viewpoint')), parser)
            schemas['visinfo.xsd'].assertValid(view)
            assert ref.attrib['Guid'] == view.attrib['Guid']
            selected = view.findall('Components/Selection/Component')
            assert selected and all(c.attrib['IfcGuid'] in ids for c in selected)
            selected_routes = {
                get_pset(reopened.by_guid(c.attrib['IfcGuid']), 'Pset_BrainSNN_TradeCoordination')['CoordinationId']
                for c in selected
            }
            expected = {issue['routeId']}
            if issue['otherType'] != 'boundary':
                expected.add(issue['otherId'])
            assert selected_routes == expected
            assert view.find('Components/Visibility').attrib['DefaultVisibility'] == 'true'
            def vector(name):
                return np.array([float(view.findtext('OrthogonalCamera/'+name+'/'+c)) for c in 'XYZ'])
            camera, direction, up = [vector(name) for name in ('CameraViewPoint', 'CameraDirection', 'CameraUpVector')]
            point = issue['point']
            assert camera == pytest.approx([point[0]+5, -point[2]-5, point[1]+5])
            assert np.linalg.norm(direction) == pytest.approx(1)
            assert np.linalg.norm(up) == pytest.approx(1)
            assert np.dot(direction, up) == pytest.approx(0, abs=1e-12)
