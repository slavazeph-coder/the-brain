r"""Attach a browser-reviewed original work schedule to a separate compiler IFC4 file.

Run with Python, IfcOpenShell and Node 22+ in the BrainSNN checkout:
    python robotics/scene_compiler/work_schedule_ifc.py --scene scene.json \
        --handoff building-handoff.json --ifc scene.ifc \
        --replay work-schedule-replay.json --out scheduled.ifc

Exports planner baseline dates (inclusive civil days), finish/start precedence and
the existing elements each task uses. Optional --planning adds a separately
reproduced PLANNED schedule, explicit component roles and dependency CPM data.
Reported site status never populates IFC actual dates or completion values.
"""
import argparse
from collections import Counter
from datetime import date, datetime, timedelta, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

try:
    from .component_graph import ensure_component_ids, MAX_SCENE_BYTES, scene_sha256
except ImportError:  # Direct CLI from the repository checkout.
    from component_graph import ensure_component_ids, MAX_SCENE_BYTES, scene_sha256

WORLD = Path(__file__).resolve().parents[2] / 'brainsnn-r3f-app' / 'public' / 'world'
MIB = 1024 * 1024
SCOPE = 'Existing elements in work scope'
SCHEDULE_NAME = 'BrainSNN construction baseline'
PLANNED_NAME = 'BrainSNN construction forecast'
PLANNING_SCHEMA = 'brainsnn.work-schedule-plan-replay.v1'
MAX_PLANNING_BYTES = 8 * MIB
COMPONENT_ROLES = {'construction-output', 'demolition-input', 'context', 'access', 'inspection-target'}
CPM_BASIS = 'Dependency CPM only; resource-constrained criticality is not established.'
PLANNED_CALENDAR = 'Elapsed UTC calendar days, weekends included. Forecast finish is exclusive next midnight; inclusive finish dates are retained in task properties.'
ACTUAL_TIME_FIELDS = ('ActualStart', 'ActualFinish', 'ActualDuration', 'RemainingTime', 'Completion', 'StatusTime')
CPM_TIME_FIELDS = ('EarlyStart', 'EarlyFinish', 'LateStart', 'LateFinish', 'TotalFloat', 'IsCritical')
# Reuse the browser importer, including integrity checks, supported events and
# scene identity. User values enter as JSON on stdin, never as executable code.
READ_REPLAY = """
import {readFileSync} from 'node:fs';
import {sceneBinding, sceneInventory} from './operational-twin.mjs';
import {importScheduleReplay} from './work-schedule-events.mjs';
try {
  const {scene,sha,replay} = JSON.parse(readFileSync(0, 'utf8'));
  const {baseline} = await importScheduleReplay(replay, sceneBinding(scene, sha), sceneInventory(scene));
  process.stdout.write(JSON.stringify(baseline));
} catch (error) {
  process.stderr.write(String(error.message));
  process.exitCode = 1;
}
"""

# The trusted first-party module replays the journal, validates the sidecar and
# recomputes its result digest. IFC export never accepts a submitted result table.
READ_PLANNING = """
import {readFileSync} from 'node:fs';
import {sceneBinding, sceneInventory} from './operational-twin.mjs';
import {importScheduleReplay} from './work-schedule-events.mjs';
import {importPlanReplay} from './work-schedule-plan.mjs';
const canonical = value => JSON.stringify(value, (_key, item) =>
  item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
try {
  const {scene,sha,replay,planning} = JSON.parse(readFileSync(0, 'utf8'));
  const binding=sceneBinding(scene,sha), parts=sceneInventory(scene);
  const original=await importScheduleReplay(replay,binding,parts);
  const verified=await importPlanReplay(planning,binding,parts);
  if (planning.scheduleReplay.sha256 !== replay.sha256 ||
      canonical(verified.baseline) !== canonical(original.baseline) ||
      canonical(verified.events) !== canonical(original.events)) {
    throw Error('Planning replay belongs to a different schedule baseline or event journal.');
  }
  if (verified.result?.project?.resolved !== true) throw Error('Planning forecast is unresolved; retain it for review instead of exporting dated IFC tasks.');
  process.stdout.write(JSON.stringify({baseline:original.baseline,
    planning:{result:verified.result,plan:verified.plan,asOf:verified.asOf,eventCount:verified.eventCount,
      journalEventCount:original.events.length,scenarioId:verified.scenarioId,
      replaySha256:planning.sha256,resultSha256:planning.resultSha256,scheduleReplaySha256:replay.sha256}}));
} catch (error) {
  process.stderr.write(String(error.message));
  process.exitCode=1;
}
"""


def _read(path, limit):
    with Path(path).open('rb') as stream:
        raw = stream.read(limit + 1)
    if len(raw) > limit:
        raise ValueError(f'{path} exceeds the {limit} byte limit.')
    return raw


def _json(raw):
    def unique(pairs):
        result = dict(pairs)
        if len(result) != len(pairs):
            raise ValueError('Duplicate keys in JSON input.')
        return result
    def nonfinite(_value):
        raise ValueError('Nonfinite values are not accepted in schedule JSON.')
    return json.loads(raw, object_pairs_hook=unique, parse_constant=nonfinite)


def _digest(raw):
    return hashlib.sha256(raw).hexdigest()


def _baseline(scene, sha, replay):
    result = subprocess.run(
        ['node', '--input-type=module', '-e', READ_REPLAY], cwd=WORLD,
        input=json.dumps({'scene': scene, 'sha': sha, 'replay': replay}),
        text=True, capture_output=True, timeout=60, check=False,
    )
    if result.returncode:
        raise ValueError(f'Schedule replay refused: {result.stderr.strip()}')
    return json.loads(result.stdout)


def _planning(scene, sha, replay, planning):
    if not isinstance(planning, dict) or planning.get('schema') != PLANNING_SCHEMA:
        raise ValueError('Unsupported planning replay schema.')
    result = subprocess.run(
        ['node', '--input-type=module', '-e', READ_PLANNING], cwd=WORLD,
        input=json.dumps({'scene': scene, 'sha': sha, 'replay': replay, 'planning': planning}, allow_nan=False),
        text=True, capture_output=True, timeout=60, check=False,
    )
    if result.returncode:
        raise ValueError(f'Planning replay refused: {result.stderr.strip()}')
    return _json(result.stdout)


def _day(value, offset=0):
    if not isinstance(value, str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}', value):
        raise ValueError('Planning requires resolved ISO calendar dates.')
    try:
        return date.fromisoformat(value) + timedelta(days=offset)
    except (ValueError, OverflowError) as error:
        raise ValueError('Planning dates exceed the supported IFC calendar boundary.') from error


def _midnight(value, offset=0):
    return _day(value, offset).isoformat() + 'T00:00:00Z'


def _planned_times(row, native_cpm=True):
    duration, total_float = row.get('duration'), row.get('totalFloat')
    if (type(duration) is not int or duration < 1 or type(total_float) is not int or total_float < 0
            or type(row.get('critical')) is not bool or row['critical'] != (total_float == 0)):
        raise ValueError('Planning duration, dependency float and criticality must be resolved.')
    for start, finish in (('start', 'finish'), ('plannedStart', 'plannedFinish')):
        if (_day(row.get(finish)) - _day(row.get(start))).days + 1 != duration:
            raise ValueError('Planning dates do not match their elapsed-day duration.')
    if type(row.get('resourceDelayDays')) is not int or row['resourceDelayDays'] < 0:
        raise ValueError('Planning resource delay must be a nonnegative number of days.')
    attributes = dict(DurationType='ELAPSEDTIME', ScheduleDuration=f'P{duration}D',
                      ScheduleStart=_midnight(row['start']), ScheduleFinish=_midnight(row['finish'], 1))
    cpm = dict(EarlyStart=_midnight(row['plannedStart']), EarlyFinish=_midnight(row['plannedFinish'], 1),
               LateStart=_midnight(row['plannedStart'], total_float),
               LateFinish=_midnight(row['plannedFinish'], total_float + 1),
               TotalFloat=f'P{total_float}D', IsCritical=row['critical'])
    # Receiving applications interpret these standard fields against ScheduleStart
    # and ScheduleFinish. Dependency-only CPM cannot describe resource-delayed dates.
    attributes.update(cpm if native_cpm else dict.fromkeys(CPM_TIME_FIELDS))
    return attributes


def _native_cpm(planning):
    return not any(row['resourceDelayDays'] for row in planning['result']['rows'])


def _products(model, source_hash):
    from ifcopenshell.util.element import get_pset

    projects = model.by_type('IfcProject')
    if len(projects) != 1 or get_pset(projects[0], 'Pset_BrainSNN', 'SourceSha256') != source_hash:
        raise ValueError('IFC project is missing its matching compiler source identity.')
    products = {}
    for element in model.by_type('IfcElement'):
        props = get_pset(element, 'Pset_BrainSNN') or {}
        component = props.get('ComponentId')
        if not component:
            continue
        if component in products or props.get('SourceSha256') != source_hash:
            raise ValueError('IFC contains duplicated or mismatched component identities.')
        products[component] = element
    return projects[0], products


def _same_file_receipt(ref, raw):
    return isinstance(ref, dict) and ref.get('bytes') == len(raw) and ref.get('sha256') == _digest(raw)


def _check_handoff(scene, raw_scene, raw_ifc, handoff):
    graph = scene['componentGraph']
    scene_file = handoff.get('sourceFiles', {}).get('scene', {})
    if (handoff.get('schema') != 'brainsnn.building-handoff.v1'
            or scene_file.get('binding') != 'exact-file-bytes'
            or not _same_file_receipt(scene_file, raw_scene)
            or handoff.get('canonicalSceneSha256') != scene_sha256(scene)
            or handoff.get('sourceSha256') != graph['sourceSha256']
            or handoff.get('componentRevision') != graph['revision']):
        raise ValueError('Building handoff does not bind these exact scene bytes and component revision.')
    existing = handoff.get('destinations', {}).get('revit', {}).get('existingIfc')
    if not _same_file_receipt(existing, raw_ifc):
        raise ValueError('Building handoff does not bind these exact source IFC bytes.')


def _write_schedule(model, baseline, original_hash, project, products):
    from ifcopenshell.guid import new

    def root(kind, **attributes):
        return model.create_entity(kind, GlobalId=new(), **attributes)

    activities = baseline['activities']
    schedule = root('IfcWorkSchedule', Name=SCHEDULE_NAME, PredefinedType='BASELINE',
                    CreationDate=datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
                    Identification=baseline['binding']['sceneSha256'],
                    StartTime=min(a['start'] for a in activities) + 'T00:00:00',
                    FinishTime=max(a['finish'] for a in activities) + 'T23:59:59',
                    Description='Original planner dates. Inclusive civil days. Source IFC SHA-256 ' + original_hash)
    tasks = {}
    for a in activities:
        times = model.create_entity('IfcTaskTime', DataOrigin='USERDEFINED', UserDefinedDataOrigin='Planner baseline',
                                    ScheduleStart=a['start'] + 'T00:00:00', ScheduleFinish=a['finish'] + 'T23:59:59')
        task = root('IfcTask', Name=a['name'][:255], LongDescription=a['name'], Identification=a['id'],
                    IsMilestone=False, TaskTime=times, PredefinedType='NOTDEFINED')
        tasks[a['id']] = task
        try:
            elements = [products[c] for c in a['componentIds']]
        except KeyError as error:
            raise ValueError(f'Scheduled component is absent from the IFC: {error.args[0]}') from error
        root('IfcRelAssignsToProcess', Name=SCOPE, RelatingProcess=task, RelatedObjects=elements,
             Description='Existing model elements used as context, access, or affected work area.')
        properties = [model.create_entity('IfcPropertySingleValue', Name=key,
                       NominalValue=model.create_entity('IfcText', a[field]))
                      for key, field in [('WorkArea', 'zone'), ('Crew', 'crew'), ('Equipment', 'equipment')] if a[field]]
        if properties:
            pset = root('IfcPropertySet', Name='BrainSNN_WorkActivity', HasProperties=properties)
            root('IfcRelDefinesByProperties', RelatingPropertyDefinition=pset, RelatedObjects=[task])
    root('IfcRelAssignsToControl', RelatingControl=schedule, RelatedObjects=list(tasks.values()))
    root('IfcRelDeclares', RelatingContext=project, RelatedDefinitions=[schedule, *tasks.values()])
    for a in activities:
        for predecessor in a['predecessors']:
            root('IfcRelSequence', RelatingProcess=tasks[predecessor], RelatedProcess=tasks[a['id']],
                 SequenceType='FINISH_START')
    return schedule.GlobalId


def _set_properties(model, owner, name, values):
    from ifcopenshell.guid import new

    properties = []
    for key, value in values.items():
        kind = 'IfcBoolean' if type(value) is bool else 'IfcInteger' if type(value) is int else 'IfcText'
        properties.append(model.create_entity('IfcPropertySingleValue', Name=key,
                          NominalValue=model.create_entity(kind, value)))
    pset = model.create_entity('IfcPropertySet', GlobalId=new(), Name=name, HasProperties=properties)
    model.create_entity('IfcRelDefinesByProperties', GlobalId=new(),
                        RelatingPropertyDefinition=pset, RelatedObjects=[owner])


def _planning_properties(planning, original_hash):
    result = planning['result']
    resources = result['resources']
    return {
        'PlanningReplaySha256': planning['replaySha256'],
        'PlanningFileSha256': planning['fileSha256'],
        'PlanningResultSha256': planning['resultSha256'],
        'ScheduleReplaySha256': planning['scheduleReplaySha256'],
        'SourceIfcSha256': original_hash,
        'ScenarioId': planning['scenarioId'], 'ScenarioName': result['scenarioName'],
        'AsOf': planning['asOf'], 'EventCount': planning['eventCount'],
        'JournalEventCount': planning['journalEventCount'], 'CalendarPolicy': PLANNED_CALENDAR,
        'CriticalityBasis': CPM_BASIS,
        'NativeCpmFieldsPopulated': _native_cpm(planning),
        'ResourceMode': resources['mode'],
        'DeclaredResourceConflicts': len(resources['conflicts']),
        'ResourceCoverageComplete': resources['completeCoverage'],
        'ResourcesExported': False, 'QuantitiesExported': False,
        'PhysicalProgressVerified': False,
        'PlanningReceiptRequired': True,
        'Assumptions': '\n'.join(result['assumptions']),
        'Warnings': '\n'.join(result['warnings']),
    }


def _planned_task_properties(row, activity):
    return {'BaselineStart': activity['start'], 'BaselineFinish': activity['finish'],
            'InclusiveForecastFinish': row['finish'],
            'DependencyStart': row['plannedStart'], 'DependencyInclusiveFinish': row['plannedFinish'],
            'DependencyLateStart': _day(row['plannedStart'], row['totalFloat']).isoformat(),
            'DependencyLateInclusiveFinish': _day(row['plannedFinish'], row['totalFloat']).isoformat(),
            'DependencyFloatDays': row['totalFloat'], 'DependencyCritical': row['critical'],
            'ResourceDelayDays': row['resourceDelayDays'],
            'CriticalityBasis': CPM_BASIS, 'PhysicalProgressVerified': False}


def _planned_rows(baseline, planning):
    result = planning['result']
    rows = {row['activityId']: row for row in result['rows']}
    if (result['project']['resolved'] is not True or len(rows) != len(result['rows'])
            or set(rows) != {a['id'] for a in baseline['activities']}):
        raise ValueError('Planning forecast must resolve every baseline activity exactly once.')
    project = result['project']
    if (project['start'] != min(row['start'] for row in rows.values())
            or project['finish'] != max(row['finish'] for row in rows.values())
            or type(project['duration']) is not int
            or project['duration'] != (_day(project['finish']) - _day(project['start'])).days + 1):
        raise ValueError('Planning project dates do not match the resolved activities.')
    for row in rows.values():
        _planned_times(row)  # Check calendar boundaries before creating any entities.
        if row['blockers']:
            raise ValueError('Unresolved planning blockers cannot become dated IFC tasks.')
    return rows


def _write_planned_schedule(model, baseline, planning, original_hash, project, products):
    from ifcopenshell.guid import new

    def root(kind, **attributes):
        return model.create_entity(kind, GlobalId=new(), **attributes)

    rows = _planned_rows(baseline, planning)
    result = planning['result']
    forecast = result['project']
    schedule = root('IfcWorkSchedule', Name=PLANNED_NAME, PredefinedType='PLANNED',
                    CreationDate=datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
                    Identification=planning['replaySha256'],
                    StartTime=_midnight(forecast['start']), FinishTime=_midnight(forecast['finish'], 1),
                    Duration=f'P{forecast["duration"]}D',
                    Description='Recomputed planning scenario. ' + PLANNED_CALENDAR + ' ' + CPM_BASIS)
    _set_properties(model, schedule, 'BrainSNN_ConstructionPlanning', _planning_properties(planning, original_hash))
    tasks = {}
    for activity in baseline['activities']:
        row = rows[activity['id']]
        times = model.create_entity('IfcTaskTime', Name='Recomputed planning scenario', DataOrigin='SIMULATED',
                                    **_planned_times(row, native_cpm=_native_cpm(planning)))
        task = root('IfcTask', Name=activity['name'][:255], LongDescription=activity['name'],
                    Identification=activity['id'], IsMilestone=False, TaskTime=times, PredefinedType='NOTDEFINED')
        tasks[activity['id']] = task
        _set_properties(model, task, 'BrainSNN_ConstructionPlanTask', _planned_task_properties(row, activity))
    for link in result['links']:
        if link['role'] not in COMPONENT_ROLES or link['activityId'] not in tasks:
            raise ValueError('Unsupported planning component role or activity.')
        try:
            product = products[link['componentId']]
        except KeyError as error:
            raise ValueError(f'Planned component is absent from the IFC: {error.args[0]}') from error
        task = tasks[link['activityId']]
        if link['role'] == 'construction-output':
            root('IfcRelAssignsToProduct', Name=link['role'], Description=link['source'],
                 RelatingProduct=product, RelatedObjects=[task])
        else:
            root('IfcRelAssignsToProcess', Name=link['role'], Description=link['source'],
                 RelatingProcess=task, RelatedObjects=[product])
    root('IfcRelAssignsToControl', RelatingControl=schedule, RelatedObjects=list(tasks.values()))
    root('IfcRelDeclares', RelatingContext=project, RelatedDefinitions=[schedule, *tasks.values()])
    for activity in baseline['activities']:
        for predecessor in activity['predecessors']:
            root('IfcRelSequence', RelatingProcess=tasks[predecessor], RelatedProcess=tasks[activity['id']],
                 SequenceType='FINISH_START')
    return schedule.GlobalId


def _verify(model, schedule_guid, baseline, original_entities):
    from ifcopenshell.util.element import get_pset

    # Compare every original entity and its explicit attributes, including shape
    # representations, placements, property sets and GUIDs. New inverse task links are expected.
    for entity_id, serialized in original_entities.items():
        if model.by_id(entity_id).to_string() != serialized:
            raise ValueError(f'IFC readback changed original entity #{entity_id}.')
    schedule = model.by_guid(schedule_guid)
    controls = schedule.Controls
    if schedule.PredefinedType != 'BASELINE' or len(controls) != 1:
        raise ValueError('IFC baseline schedule did not round-trip.')
    tasks = {t.Identification: t for t in controls[0].RelatedObjects}
    if set(tasks) != {a['id'] for a in baseline['activities']}:
        raise ValueError('IFC scheduled activity IDs did not round-trip.')
    for a in baseline['activities']:
        task = tasks[a['id']]
        scope = {get_pset(e, 'Pset_BrainSNN', 'ComponentId')
                 for rel in task.OperatesOn if rel.Name == SCOPE for e in rel.RelatedObjects}
        predecessors = {(rel.RelatingProcess.Identification, rel.SequenceType) for rel in task.IsSuccessorFrom}
        props = get_pset(task, 'BrainSNN_WorkActivity') or {}
        if (task.LongDescription != a['name'] or task.TaskTime.ScheduleStart != a['start'] + 'T00:00:00'
                or task.TaskTime.ScheduleFinish != a['finish'] + 'T23:59:59' or scope != set(a['componentIds'])
                or predecessors != {(p, 'FINISH_START') for p in a['predecessors']}
                or any(props.get(k, '') != a[f] for k, f in [('Crew', 'crew'), ('WorkArea', 'zone'), ('Equipment', 'equipment')])):
            raise ValueError(f'IFC activity {a["id"]} did not round-trip.')


def _verify_planning(model, schedule_guid, baseline, planning, original_hash):
    from ifcopenshell.util.element import get_pset

    schedule = model.by_guid(schedule_guid)
    forecast = planning['result']['project']
    if (schedule.PredefinedType != 'PLANNED' or len(schedule.Controls) != 1
            or schedule.Identification != planning['replaySha256']
            or schedule.StartTime != _midnight(forecast['start'])
            or schedule.FinishTime != _midnight(forecast['finish'], 1)
            or schedule.Duration != f'P{forecast["duration"]}D' or schedule.TotalFloat is not None):
        raise ValueError('IFC planned schedule did not round-trip.')
    props = get_pset(schedule, 'BrainSNN_ConstructionPlanning') or {}
    if any(props.get(key) != value for key, value in _planning_properties(planning, original_hash).items()):
        raise ValueError('IFC planning provenance did not round-trip.')
    related = schedule.Controls[0].RelatedObjects
    tasks = {task.Identification: task for task in related}
    rows = _planned_rows(baseline, planning)
    if len(tasks) != len(related) or set(tasks) != set(rows) or any(not task.is_a('IfcTask') for task in related):
        raise ValueError('IFC planned activity IDs did not round-trip.')
    for activity in baseline['activities']:
        task = tasks[activity['id']]
        row = rows[activity['id']]
        times = task.TaskTime
        expected = _planned_times(row, native_cpm=_native_cpm(planning))
        props = get_pset(task, 'BrainSNN_ConstructionPlanTask') or {}
        if (task.LongDescription != activity['name'] or task.IsMilestone or task.Status is not None
                or times.DataOrigin != 'SIMULATED' or times.FreeFloat is not None
                or any(getattr(times, key) != value for key, value in expected.items())
                or any(getattr(times, key) is not None for key in ACTUAL_TIME_FIELDS)
                or any(props.get(key) != value for key, value in _planned_task_properties(row, activity).items())):
            raise ValueError(f'IFC planned activity {activity["id"]} did not round-trip.')
        # A whole elapsed day must stay a whole day across native serialization.
        elapsed = datetime.fromisoformat(times.ScheduleFinish) - datetime.fromisoformat(times.ScheduleStart)
        if elapsed != timedelta(days=row['duration']):
            raise ValueError('IFC planned duration differs from its timestamp interval.')
        predecessors = list(task.IsSuccessorFrom)
        if (len(predecessors) != len(activity['predecessors'])
                or {(rel.RelatingProcess.GlobalId, rel.SequenceType) for rel in predecessors}
                != {(tasks[p].GlobalId, 'FINISH_START') for p in activity['predecessors']}):
            raise ValueError('IFC planned dependencies did not round-trip.')
        actual_links = []
        for relation in task.OperatesOn:
            for component in relation.RelatedObjects:
                actual_links.append(('IfcRelAssignsToProcess', relation.Name, relation.Description,
                                     get_pset(component, 'Pset_BrainSNN', 'ComponentId')))
        for relation in task.HasAssignments:
            if relation.is_a('IfcRelAssignsToProduct'):
                if len(relation.RelatedObjects) != 1:
                    raise ValueError('IFC output link did not preserve its individual task assignment.')
                actual_links.append(('IfcRelAssignsToProduct', relation.Name, relation.Description,
                                     get_pset(relation.RelatingProduct, 'Pset_BrainSNN', 'ComponentId')))
        expected_links = [('IfcRelAssignsToProduct' if link['role'] == 'construction-output' else 'IfcRelAssignsToProcess',
                           link['role'], link['source'], link['componentId'])
                          for link in planning['result']['links'] if link['activityId'] == activity['id']]
        if Counter(actual_links) != Counter(expected_links):
            raise ValueError('IFC planned component roles did not round-trip.')


def export_schedule(scene_path, handoff_path, ifc_path, replay_path, output, planning_path=None):
    """Return the readback receipt. Publish a new file only after verification."""
    import ifcopenshell

    output = Path(output)
    if os.path.lexists(output):
        raise ValueError('Choose a new output IFC path. Existing files are preserved.')
    inputs = [(scene_path, MAX_SCENE_BYTES), (handoff_path, 16 * MIB),
              (ifc_path, 64 * MIB), (replay_path, 4 * MIB)]
    if planning_path is not None:
        inputs.append((planning_path, MAX_PLANNING_BYTES))
    snapshots = [(path, limit, _read(path, limit)) for path, limit in inputs]
    raw_scene, raw_handoff, raw_ifc, raw_replay = [raw for _, _, raw in snapshots[:4]]
    scene = _json(raw_scene)
    if 'componentGraph' not in scene:
        raise ValueError('Use the original compiled scene with its component graph.')
    ensure_component_ids(scene)
    _check_handoff(scene, raw_scene, raw_ifc, _json(raw_handoff))
    replay = _json(raw_replay)
    planning = None
    if planning_path is not None:
        verified = _planning(scene, _digest(raw_scene), replay, _json(snapshots[-1][2]))
        baseline, planning = verified['baseline'], verified['planning']
        planning['fileSha256'] = _digest(snapshots[-1][2])
    else:
        baseline = _baseline(scene, _digest(raw_scene), replay)
    model = ifcopenshell.file.from_string(raw_ifc.decode('utf-8-sig'))
    if model.schema != 'IFC4':
        raise ValueError('Use an IFC4 building handoff from the scene compiler.')
    project, products = _products(model, baseline['binding']['sourceSha256'])
    original_entities = {e.id(): e.to_string() for e in model}
    original_hash = _digest(raw_ifc)
    schedule_id = _write_schedule(model, baseline, original_hash, project, products)
    planned_id = _write_planned_schedule(model, baseline, planning, original_hash, project, products) if planning else None
    with tempfile.TemporaryDirectory(dir=output.parent) as staging:
        staged = Path(staging) / 'scheduled.ifc'
        model.write(str(staged))
        reopened = ifcopenshell.open(str(staged))
        _verify(reopened, schedule_id, baseline, original_entities)
        if planning:
            _verify_planning(reopened, planned_id, baseline, planning, original_hash)
        data_hash = _digest(staged.read_bytes())
        for path, limit, raw in snapshots:
            if _read(path, limit) != raw:
                raise ValueError('An input changed during schedule export; no IFC was published.')
        os.link(staged, output)  # Atomic publish and refuse to overwrite even on concurrent exports.
    receipt = {'file': str(output), 'sha256': data_hash, 'sourceIfcSha256': original_hash,
            'sceneSha256': baseline['binding']['sceneSha256'], 'activities': len(baseline['activities']),
            'verifiedOriginalEntities': len(original_entities), 'workScheduleGlobalId': schedule_id,
            'physicalProgressVerified': False}
    if planning:
        receipt.update(plannedWorkScheduleGlobalId=planned_id, planningFileSha256=planning['fileSha256'],
                       planningReplaySha256=planning['replaySha256'], planningResultSha256=planning['resultSha256'],
                       scheduleReplaySha256=planning['scheduleReplaySha256'], scenarioId=planning['scenarioId'],
                       asOf=planning['asOf'], eventCount=planning['eventCount'],
                       forecastResolved=True, resourcesExported=False, quantitiesExported=False)
        receipt['nativeCpmFieldsPopulated'] = _native_cpm(planning)
    return receipt


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    for name in ('scene', 'handoff', 'ifc', 'replay', 'out'):
        parser.add_argument('--' + name, required=True, type=Path)
    parser.add_argument('--planning', type=Path, help='Optional source-bound planning replay; writes a separate PLANNED schedule.')
    args = parser.parse_args()
    try:
        result = export_schedule(args.scene, args.handoff, args.ifc, args.replay, args.out, args.planning)
    except (ImportError, KeyError, ValueError, OSError, RuntimeError, subprocess.SubprocessError) as error:
        parser.exit(1, f'Schedule IFC refused: {error}\n')
    print(json.dumps(result, indent=2))


if __name__ == '__main__':
    main()
