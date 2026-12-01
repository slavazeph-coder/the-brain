r"""Attach a browser-reviewed original work schedule to a separate compiler IFC4 file.

Run with Python, IfcOpenShell and Node 22+ in the BrainSNN checkout:
    python robotics/scene_compiler/work_schedule_ifc.py --scene scene.json \
        --handoff building-handoff.json --ifc scene.ifc \
        --replay work-schedule-replay.json --out scheduled.ifc

Exports planner baseline dates (inclusive civil days), finish/start precedence and
the existing elements each task uses. Simulated events and reported site status
are retained in the separate replay only.
"""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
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
    return json.loads(raw, object_pairs_hook=unique)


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
        pset = root('IfcPropertySet', Name='BrainSNN_WorkActivity', HasProperties=properties)
        root('IfcRelDefinesByProperties', RelatingPropertyDefinition=pset, RelatedObjects=[task])
    root('IfcRelAssignsToControl', RelatingControl=schedule, RelatedObjects=list(tasks.values()))
    root('IfcRelDeclares', RelatingContext=project, RelatedDefinitions=[schedule, *tasks.values()])
    for a in activities:
        for predecessor in a['predecessors']:
            root('IfcRelSequence', RelatingProcess=tasks[predecessor], RelatedProcess=tasks[a['id']],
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


def export_schedule(scene_path, handoff_path, ifc_path, replay_path, output):
    """Return the readback receipt. Publish a new file only after verification."""
    import ifcopenshell

    output = Path(output)
    if os.path.lexists(output):
        raise ValueError('Choose a new output IFC path. Existing files are preserved.')
    raw_scene = _read(scene_path, MAX_SCENE_BYTES)
    raw_ifc = _read(ifc_path, 64 * MIB)
    scene = _json(raw_scene)
    if 'componentGraph' not in scene:
        raise ValueError('Use the original compiled scene with its component graph.')
    ensure_component_ids(scene)
    _check_handoff(scene, raw_scene, raw_ifc, _json(_read(handoff_path, 16 * MIB)))
    replay = _json(_read(replay_path, 4 * MIB))
    baseline = _baseline(scene, _digest(raw_scene), replay)
    model = ifcopenshell.file.from_string(raw_ifc.decode('utf-8-sig'))
    if model.schema != 'IFC4':
        raise ValueError('Use an IFC4 building handoff from the scene compiler.')
    project, products = _products(model, baseline['binding']['sourceSha256'])
    original_entities = {e.id(): e.to_string() for e in model}
    original_hash = _digest(raw_ifc)
    schedule_id = _write_schedule(model, baseline, original_hash, project, products)
    with tempfile.TemporaryDirectory(dir=output.parent) as staging:
        staged = Path(staging) / 'scheduled.ifc'
        model.write(str(staged))
        _verify(ifcopenshell.open(str(staged)), schedule_id, baseline, original_entities)
        data_hash = _digest(staged.read_bytes())
        os.link(staged, output)  # Atomic publish and refuse to overwrite even on concurrent exports.
    return {'file': str(output), 'sha256': data_hash, 'sourceIfcSha256': original_hash,
            'sceneSha256': baseline['binding']['sceneSha256'], 'activities': len(baseline['activities']),
            'verifiedOriginalEntities': len(original_entities), 'workScheduleGlobalId': schedule_id,
            'physicalProgressVerified': False}


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    for name in ('scene', 'handoff', 'ifc', 'replay', 'out'):
        parser.add_argument('--' + name, required=True, type=Path)
    args = parser.parse_args()
    try:
        result = export_schedule(args.scene, args.handoff, args.ifc, args.replay, args.out)
    except (ImportError, KeyError, ValueError, OSError, RuntimeError, subprocess.SubprocessError) as error:
        parser.exit(1, f'Schedule IFC refused: {error}\n')
    print(json.dumps(result, indent=2))


if __name__ == '__main__':
    main()
