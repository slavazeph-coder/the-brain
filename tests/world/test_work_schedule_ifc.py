"""Round-trip the real browser schedule and compiler output with IfcOpenShell."""
from datetime import datetime, timedelta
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


PLANNING_EXPORT = r"""
import fs from 'node:fs';
import {sha256,sceneBinding,sceneInventory} from './operational-twin.mjs';
import {importScheduleReplay,exportScheduleReplay} from './work-schedule-events.mjs';
import {createDefaultPlan,exportPlanReplay,importPlanReplay} from './work-schedule-plan.mjs';
const options=JSON.parse(fs.readFileSync(0,'utf8'));
const bytes=fs.readFileSync(process.argv[1]),scene=JSON.parse(bytes);
const binding=sceneBinding(scene,await sha256(bytes)),parts=sceneInventory(scene);
let {baseline,events}=await importScheduleReplay(JSON.parse(fs.readFileSync(process.argv[2],'utf8')),binding,parts);
events=structuredClone(events);
if (options.hold) events.push({id:'permit',at:'2026-12-02T09:00:00.000Z',kind:'hold',source:'Fixture permit review',
  reason:'Permit not released',targetType:'activity',targetId:'install'});
if (options.foreignJournal) events.push({id:'other-move',at:'2026-12-02T09:00:00.000Z',kind:'reschedule',
  source:'Other journal',reason:'Different forecast',activityId:'inspection',start:'2026-12-03',finish:'2026-12-03'});
if (options.replaceJournal) fs.writeFileSync(process.argv[2],JSON.stringify(await exportScheduleReplay(baseline,events)));
const plan=createDefaultPlan(baseline),wall=scene.walls[0].componentId,door=scene.openings[0].componentId;
if (!options.legacy) {
  for (const link of plan.links) {
    link.role=link.activityId==='install'?'construction-output':
      link.activityId==='inspection'?(options.demolition?'demolition-input':'inspection-target'):
      link.componentId===door?'access':'context';
    link.source='Explicit fixture role: '+link.role;
  }
  plan.quantities=[{id:'fittings',activityId:'install',componentId:wall,kind:'count',unit:'count',amount:1,
    basis:'declared',source:'Fixture bill of quantities',rate:null}];
}
plan.resources=[{id:'crew',name:'Shared fixture crew',unit:'crew',capacity:1,source:'Declared fixture availability'}];
if (options.noResourceDelays) plan.resources[0].capacity=3;
plan.assignments=baseline.activities.map(a=>({activityId:a.id,resourceId:'crew',units:1,source:'Declared fixture demand'}));
plan.scenarios=[{id:'shared-crew',name:'Shared crew forecast',source:'Declared planning exercise',
  changes:[{activityId:'inspection',durationDays:2,notBefore:'2026-12-03'}],capacities:[],releases:[],levelResources:true}];
const receipt=await exportPlanReplay({baseline,events,plan,asOf:'2026-12-04',scenarioId:'shared-crew',
  eventCount:options.eventCount??events.length});
const {result}=await importPlanReplay(receipt,binding,parts);
console.log(JSON.stringify({receipt,result}));
"""


def planning_input(inputs, tmp_path, **options):
    run = subprocess.run(['node', '--input-type=module', '-e', PLANNING_EXPORT, str(inputs[0]), str(inputs[3])],
                         input=json.dumps(options), cwd=schedule.WORLD, text=True, capture_output=True)
    assert run.returncode == 0, run.stderr
    data = json.loads(run.stdout)
    path = tmp_path / 'planning-replay.json'
    path.write_text(json.dumps(data['receipt']))
    return path, data


def schedule_tasks(model, guid):
    return {task.Identification: task for task in model.by_guid(guid).Controls[0].RelatedObjects}


def rehash_planning(receipt):
    payload = {key: value for key, value in receipt.items() if key != 'sha256'}
    canonical = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(',', ':'))
    receipt['sha256'] = hashlib.sha256(canonical.encode()).hexdigest()
    return receipt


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


def test_planning_cli_reopens_separate_forecast_cpm_roles_and_original_entities(inputs, tmp_path):
    planning_path, data = planning_input(inputs, tmp_path)
    output = tmp_path / 'planned.ifc'
    sp, hp, ip, rp = inputs
    original = ip.read_bytes()
    run = subprocess.run([sys.executable, schedule.__file__, '--scene', str(sp), '--handoff', str(hp),
                          '--ifc', str(ip), '--replay', str(rp), '--planning', str(planning_path), '--out', str(output)],
                         capture_output=True, text=True)
    assert run.returncode == 0, run.stderr
    receipt = json.loads(run.stdout)
    model = ifcopenshell.open(str(output))
    log = ifcopenshell.validate.json_logger()
    ifcopenshell.validate.validate(model, log, express_rules=True)
    assert not log.statements
    assert sorted(s.PredefinedType for s in model.by_type('IfcWorkSchedule')) == ['BASELINE', 'PLANNED']
    original_model = ifcopenshell.file.from_string(original.decode())
    assert all(entity.to_string() == model.by_id(entity.id()).to_string() for entity in original_model)
    assert ip.read_bytes() == original
    baseline = schedule_tasks(model, receipt['workScheduleGlobalId'])
    tasks = schedule_tasks(model, receipt['plannedWorkScheduleGlobalId'])
    assert baseline['install'].TaskTime.ScheduleStart == '2026-12-01T00:00:00'
    assert baseline['install'].TaskTime.ScheduleFinish == '2026-12-04T23:59:59'
    assert tasks['install'].GlobalId != baseline['install'].GlobalId
    for row in data['result']['rows']:
        task = tasks[row['activityId']]
        times = task.TaskTime
        assert times.ScheduleStart == row['start'] + 'T00:00:00Z'
        assert datetime.fromisoformat(times.ScheduleFinish) - datetime.fromisoformat(times.ScheduleStart) == timedelta(days=row['duration'])
        assert times.DurationType == 'ELAPSEDTIME' and times.ScheduleDuration == f'P{row["duration"]}D'
        assert all(getattr(times, name) is None for name in schedule.CPM_TIME_FIELDS)
        props = get_pset(task, 'BrainSNN_ConstructionPlanTask')
        assert props['DependencyFloatDays'] == row['totalFloat'] and props['DependencyCritical'] is row['critical']
        assert props['DependencyStart'] == row['plannedStart'] and props['DependencyInclusiveFinish'] == row['plannedFinish']
        assert times.DataOrigin == 'SIMULATED'
        assert all(getattr(times, name) is None for name in schedule.ACTUAL_TIME_FIELDS)
        assert task.Status is None
    assert tasks['install'].TaskTime.ScheduleStart == '2026-12-05T00:00:00Z'
    assert tasks['install'].TaskTime.ScheduleFinish == '2026-12-08T00:00:00Z'
    assert tasks['install'].TaskTime.EarlyStart is None
    assert get_pset(tasks['install'], 'BrainSNN_ConstructionPlanTask', 'DependencyStart') == '2026-12-03'
    assert get_pset(tasks['install'], 'BrainSNN_ConstructionPlanTask', 'ResourceDelayDays') == 2
    assert 'Dependency CPM only' in get_pset(tasks['install'], 'BrainSNN_ConstructionPlanTask', 'CriticalityBasis')
    assert tasks['install'].IsSuccessorFrom[0].RelatingProcess == tasks['delivery']
    assert not tasks['inspection'].IsSuccessorFrom
    output_links = model.by_type('IfcRelAssignsToProduct')
    assert len(output_links) == 1
    assert output_links[0].Name == 'construction-output' and output_links[0].RelatedObjects == (tasks['install'],)
    assert get_pset(output_links[0].RelatingProduct, 'Pset_BrainSNN', 'ComponentId') == json.loads(sp.read_bytes())['walls'][0]['componentId']
    roles = {rel.Name for task in tasks.values() for rel in task.OperatesOn}
    assert roles == {'context', 'access', 'inspection-target'}
    access = next(rel for rel in tasks['delivery'].OperatesOn if rel.Name == 'access')
    assert access.RelatedObjects[0].is_a('IfcOpeningElement')
    assert not model.by_type('IfcConstructionResource')
    forecast = model.by_guid(receipt['plannedWorkScheduleGlobalId'])
    props = get_pset(forecast, 'BrainSNN_ConstructionPlanning')
    assert props['PlanningReplaySha256'] == data['receipt']['sha256'] == receipt['planningReplaySha256']
    assert props['PlanningFileSha256'] == hashlib.sha256(planning_path.read_bytes()).hexdigest()
    assert props['PlanningResultSha256'] == data['receipt']['resultSha256']
    assert props['ScheduleReplaySha256'] == json.loads(rp.read_bytes())['sha256']
    assert props['ScenarioId'] == 'shared-crew' and props['ResourceMode'] == 'level'
    assert props['EventCount'] == 1 and props['JournalEventCount'] == 1
    assert props['ResourcesExported'] is False and props['QuantitiesExported'] is False
    assert props['PhysicalProgressVerified'] is False and receipt['physicalProgressVerified'] is False
    assert props['ResourceCoverageComplete'] is True and props['DeclaredResourceConflicts'] == 0
    assert props['NativeCpmFieldsPopulated'] is False and receipt['nativeCpmFieldsPopulated'] is False


def test_dependency_cpm_is_exported_natively_only_without_resource_delays(inputs, tmp_path):
    path, data = planning_input(inputs, tmp_path, noResourceDelays=True)
    out = tmp_path / 'no-resource-delay.ifc'
    receipt = schedule.export_schedule(*inputs, out, path)
    model = ifcopenshell.open(str(out))
    tasks = schedule_tasks(model, receipt['plannedWorkScheduleGlobalId'])
    assert all(row['resourceDelayDays'] == 0 for row in data['result']['rows'])
    assert receipt['nativeCpmFieldsPopulated'] is True
    assert get_pset(model.by_guid(receipt['plannedWorkScheduleGlobalId']), 'BrainSNN_ConstructionPlanning',
                    'NativeCpmFieldsPopulated') is True
    for row in data['result']['rows']:
        times = tasks[row['activityId']].TaskTime
        assert times.EarlyStart == row['plannedStart'] + 'T00:00:00Z'
        assert times.TotalFloat == f'P{row["totalFloat"]}D' and times.IsCritical is row['critical']
        assert datetime.fromisoformat(times.LateStart) - datetime.fromisoformat(times.EarlyStart) == timedelta(days=row['totalFloat'])
        assert datetime.fromisoformat(times.LateFinish) - datetime.fromisoformat(times.EarlyFinish) == timedelta(days=row['totalFloat'])


@pytest.mark.parametrize('mode', ['legacy', 'demolition'])
def test_planned_context_is_never_promoted_and_demolition_is_process_input(inputs, tmp_path, mode):
    planning_path, data = planning_input(inputs, tmp_path, **{mode: True})
    out = tmp_path / f'{mode}.ifc'
    receipt = schedule.export_schedule(*inputs, out, planning_path)
    model = ifcopenshell.open(str(out))
    tasks = schedule_tasks(model, receipt['plannedWorkScheduleGlobalId'])
    if mode == 'legacy':
        assert not model.by_type('IfcRelAssignsToProduct')
        assert {rel.Name for task in tasks.values() for rel in task.OperatesOn} == {'context'}
    else:
        demolition = tasks['inspection'].OperatesOn[0]
        assert demolition.is_a('IfcRelAssignsToProcess') and demolition.Name == 'demolition-input'
        assert demolition.RelatedObjects[0].is_a('IfcWall')
        assert all(tasks['inspection'] not in rel.RelatedObjects for rel in model.by_type('IfcRelAssignsToProduct'))


@pytest.mark.parametrize(('edit', 'reason'), [
    ('contents', 'checksum'), ('result', 'recomputation'), ('stale', 'different source'), ('schema', 'Unsupported'),
])
def test_planning_rejects_edited_receipts_even_when_outer_digest_is_rehashed(inputs, tmp_path, edit, reason):
    path, data = planning_input(inputs, tmp_path)
    receipt = data['receipt']
    if edit == 'contents':
        receipt['scenarioId'] = 'baseline'
    elif edit == 'result':
        receipt['resultSha256'] = '0' * 64
        rehash_planning(receipt)
    elif edit == 'stale':
        receipt['plan']['binding']['sourceSha256'] = 'b' * 64
        rehash_planning(receipt)
    else:
        receipt['schema'] = 'brainsnn.work-schedule-plan-replay.v999'
        rehash_planning(receipt)
    path.write_text(json.dumps(receipt))
    out = tmp_path / 'tampered.ifc'
    with pytest.raises(ValueError, match=reason):
        schedule.export_schedule(*inputs, out, path)
    assert not out.exists()


def test_planning_from_different_valid_event_journal_is_refused(inputs, tmp_path):
    path, _ = planning_input(inputs, tmp_path, foreignJournal=True)
    out = tmp_path / 'wrong-journal.ifc'
    with pytest.raises(ValueError, match='different schedule baseline or event journal'):
        schedule.export_schedule(*inputs, out, path)
    assert not out.exists()


def test_valid_unresolved_forecast_is_refused_without_inventing_release_date(inputs, tmp_path):
    path, data = planning_input(inputs, tmp_path, hold=True, replaceJournal=True)
    assert data['result']['project']['resolved'] is False
    out = tmp_path / 'unresolved.ifc'
    with pytest.raises(ValueError, match='forecast is unresolved'):
        schedule.export_schedule(*inputs, out, path)
    assert not out.exists()


def test_planning_event_prefix_is_preserved_with_the_complete_journal(inputs, tmp_path):
    path, data = planning_input(inputs, tmp_path, hold=True, replaceJournal=True, eventCount=1)
    assert len(data['receipt']['scheduleReplay']['events']) == 2
    assert data['result']['project']['resolved'] is True
    out = tmp_path / 'journal-prefix.ifc'
    receipt = schedule.export_schedule(*inputs, out, path)
    model = ifcopenshell.open(str(out))
    props = get_pset(model.by_guid(receipt['plannedWorkScheduleGlobalId']), 'BrainSNN_ConstructionPlanning')
    assert props['EventCount'] == receipt['eventCount'] == 1
    assert props['JournalEventCount'] == 2
    assert props['ScheduleReplaySha256'] == json.loads(inputs[3].read_bytes())['sha256']


@pytest.mark.parametrize('changed_input', ['scene', 'planning'])
def test_inputs_changed_during_native_export_are_not_published(inputs, tmp_path, monkeypatch, changed_input):
    planning_path, _ = planning_input(inputs, tmp_path)
    original = schedule._write_planned_schedule
    target = inputs[0] if changed_input == 'scene' else planning_path

    def change_input(*args):
        result = original(*args)
        target.write_bytes(target.read_bytes() + b'\n')
        return result

    monkeypatch.setattr(schedule, '_write_planned_schedule', change_input)
    out = tmp_path / 'changed-during-export.ifc'
    with pytest.raises(ValueError, match='input changed during'):
        schedule.export_schedule(*inputs, out, planning_path)
    assert not out.exists()


@pytest.mark.parametrize('mutation', ['actual', 'output-role', 'dependency'])
def test_native_readback_rejects_changed_planning_semantics(inputs, tmp_path, monkeypatch, mutation):
    planning_path, _ = planning_input(inputs, tmp_path)
    original = schedule._write_planned_schedule

    def change_native(*args):
        guid = original(*args)
        model = args[0]
        tasks = schedule_tasks(model, guid)
        if mutation == 'actual':
            tasks['install'].TaskTime.ActualStart = '2026-12-05T00:00:00Z'
        elif mutation == 'output-role':
            model.by_type('IfcRelAssignsToProduct')[0].Name = 'context'
        else:
            tasks['install'].IsSuccessorFrom[0].RelatingProcess = tasks['inspection']
        return guid

    monkeypatch.setattr(schedule, '_write_planned_schedule', change_native)
    out = tmp_path / 'invalid-readback.ifc'
    with pytest.raises(ValueError, match='did not round-trip'):
        schedule.export_schedule(*inputs, out, planning_path)
    assert not out.exists()


def test_planned_last_supported_day_refuses_exclusive_finish_overflow():
    row = {'start': '9999-12-31', 'finish': '9999-12-31', 'plannedStart': '9999-12-31',
           'plannedFinish': '9999-12-31', 'duration': 1, 'totalFloat': 0, 'critical': True, 'resourceDelayDays': 0}
    with pytest.raises(ValueError, match='calendar boundary'):
        schedule._planned_times(row)


def test_planning_preserves_existing_output_and_refuses_atomic_publish_race(inputs, tmp_path, monkeypatch):
    planning_path, _ = planning_input(inputs, tmp_path)
    out = tmp_path / 'existing.ifc'
    out.write_bytes(b'Existing user file')
    with pytest.raises(ValueError, match='new output'):
        schedule.export_schedule(*inputs, out, planning_path)
    assert out.read_bytes() == b'Existing user file'
    raced = tmp_path / 'racing.ifc'
    original = schedule._verify_planning

    def concurrent_output(*args):
        original(*args)
        raced.write_bytes(b'Concurrent user file')

    monkeypatch.setattr(schedule, '_verify_planning', concurrent_output)
    with pytest.raises(FileExistsError):
        schedule.export_schedule(*inputs, raced, planning_path)
    assert raced.read_bytes() == b'Concurrent user file'
