"""Round-trip the real browser schedule and compiler output with IfcOpenShell."""
import hashlib
import json
import subprocess
import sys

import ifcopenshell
import ifcopenshell.validate
from ifcopenshell.util.element import get_pset
import pytest

from tests.world.test_building_handoff import scene, bh
from component_graph import attach_component_ids
from ifc_export import write_ifc
import work_schedule_ifc as schedule


BROWSER_EXPORT = r"""
import fs from 'node:fs';
import {sha256,sceneBinding,sceneInventory} from './operational-twin.mjs';
import {parseScheduleCsv,SCHEDULE_HEADER} from './work-schedule.mjs';
import {exportScheduleReplay} from './work-schedule-events.mjs';
const bytes = fs.readFileSync(process.argv[1]), scene = JSON.parse(bytes);
const binding = sceneBinding(scene,await sha256(bytes));
const [wall1,wall2] = scene.walls.map(wall => wall.componentId);
const door = scene.openings[0].componentId;
const csv = [SCHEDULE_HEADER,
  'delivery,Doorway delivery,2026-12-01,2026-12-01,,Delivery,Forklift,Entry,' + door + '|' + wall1,
  'install,Install fittings,2026-12-01,2026-12-04,delivery,Fitters,,Bay,' + wall1,
  'inspection,Inspect second wall,2026-12-02,2026-12-02,,Survey,,Bay 2,' + wall2
].join('\n');
const baseline = parseScheduleCsv(csv,binding,sceneInventory(scene));
const events = [{id:'move',at:'2026-12-01T09:00:00.000Z',kind:'reschedule',source:'Planner',
  reason:'Later forecast',activityId:'install',start:'2026-12-03',finish:'2026-12-05'}];
console.log(JSON.stringify(await exportScheduleReplay(baseline,events)));
"""


@pytest.fixture
def inputs(tmp_path):
    data = attach_component_ids(scene(), source_sha256='a' * 64)
    sp, ip, rp = [tmp_path / name for name in ('scene.json', 'scene.ifc', 'work-schedule-replay.json')]
    sp.write_text(json.dumps(data, ensure_ascii=False, indent=2))
    write_ifc(ip, data)
    bh.write_building_handoff(data, tmp_path, scene_path=sp)
    proc = subprocess.run(['node', '--input-type=module', '-e', BROWSER_EXPORT, str(sp)],
                          cwd=schedule.WORLD, text=True, capture_output=True)
    assert proc.returncode == 0, proc.stderr
    rp.write_text(proc.stdout)
    return sp, tmp_path / 'building-handoff.json', ip, rp


def test_reopens_baseline_dates_dependencies_scope_and_unchanged_source_elements(inputs, tmp_path):
    sp, hp, ip, rp = inputs
    output = tmp_path / 'scheduled.ifc'
    original = ip.read_bytes()
    run = subprocess.run([sys.executable, schedule.__file__, '--scene', str(sp), '--handoff', str(hp),
                          '--ifc', str(ip), '--replay', str(rp), '--out', str(output)], capture_output=True, text=True)
    assert run.returncode == 0, run.stderr
    receipt = json.loads(run.stdout)
    assert receipt['sourceIfcSha256'] == hashlib.sha256(original).hexdigest()
    assert ip.read_bytes() == original
    reopened = ifcopenshell.open(str(output))
    log = ifcopenshell.validate.json_logger()
    ifcopenshell.validate.validate(reopened, log)
    assert not log.statements
    assert reopened.by_guid(receipt['workScheduleGlobalId']).PredefinedType == 'BASELINE'
    tasks = {t.Identification: t for t in reopened.by_type('IfcTask')}
    assert set(tasks) == {'delivery', 'install', 'inspection'}
    assert tasks['install'].TaskTime.ScheduleFinish == '2026-12-04T23:59:59'
    assert all(t.TaskTime.ActualFinish is None and t.TaskTime.ActualStart is None for t in tasks.values())
    assert tasks['install'].IsSuccessorFrom[0].RelatingProcess == tasks['delivery']
    assert tasks['install'].IsSuccessorFrom[0].SequenceType == 'FINISH_START'
    assert not tasks['inspection'].IsSuccessorFrom
    assert not reopened.by_type('IfcRelAssignsToProduct')
    source = ifcopenshell.file.from_string(original.decode())
    door = source.by_type('IfcOpeningElement')[0]
    scope = tasks['delivery'].OperatesOn[0].RelatedObjects
    assert door.GlobalId in {e.GlobalId for e in scope} and len(scope) == 2
    assert get_pset(tasks['delivery'], 'BrainSNN_WorkActivity', 'Equipment') == 'Forklift'
    assert receipt['verifiedOriginalEntities'] == len(list(source))
    assert receipt['physicalProgressVerified'] is False
    assert all(e.to_string() == reopened.by_id(e.id()).to_string() for e in source)


@pytest.mark.parametrize(('input_index', 'reason'), [(0, 'exact scene bytes'), (2, 'source IFC bytes'),
                                                     (3, 'replay refused')])
def test_changed_sources_or_tampered_replay_publish_nothing(inputs, tmp_path, input_index, reason):
    path = inputs[input_index]
    if input_index == 3:
        replay = json.loads(path.read_bytes())
        replay['baseline']['activities'][0]['name'] = 'Modified by hand'
        path.write_text(json.dumps(replay))
    else:
        path.write_bytes(path.read_bytes() + b'\n')
    output = tmp_path / 'refused.ifc'
    with pytest.raises(ValueError, match=reason):
        schedule.export_schedule(*inputs, output)
    assert not output.exists()


def test_refuses_output_alias_or_preexisting_file(inputs, tmp_path):
    original = inputs[2]
    digest = hashlib.sha256(original.read_bytes()).hexdigest()
    alias = tmp_path / 'linked.ifc'
    alias.symlink_to(original)
    for output in (original, alias):
        with pytest.raises(ValueError, match='new output'):
            schedule.export_schedule(*inputs, output)
    assert hashlib.sha256(original.read_bytes()).hexdigest() == digest


def test_missing_ifc_component_even_with_matching_file_receipt_is_refused(inputs, tmp_path):
    sp, hp, ip, rp = inputs
    model = ifcopenshell.open(str(ip))
    opening = model.by_type('IfcOpeningElement')[0]
    # The IFC can retain geometric identity while the interchange join is lost.
    pset = next(r.RelatingPropertyDefinition for r in opening.IsDefinedBy
                if r.RelatingPropertyDefinition.Name == 'Pset_BrainSNN')
    prop = next(p for p in pset.HasProperties if p.Name == 'ComponentId')
    prop.NominalValue = model.create_entity('IfcIdentifier', 'foreign-component-id')
    model.write(str(ip))
    bh.write_building_handoff(json.loads(sp.read_bytes()), tmp_path, scene_path=sp)
    out = tmp_path / 'missing-scope.ifc'
    with pytest.raises(ValueError, match='component is absent'):
        schedule.export_schedule(sp, hp, ip, rp, out)
    assert not out.exists()
