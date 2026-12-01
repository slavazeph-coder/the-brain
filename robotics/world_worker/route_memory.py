"""Freeze source-bound semantic goals and evaluate repeated offline Nav2 grid episodes."""
import argparse
import math
from pathlib import Path
import re

from ..scene_compiler import nav2_export
from .fleet_campaign import goal_only_astar
from .fleet_field_trial import encoded, map_identity, publish
from .fleet_learning import Robot
from .fleet_nav2 import digest, json_strict, load_nav2_map, number, read_bound, swept_disc_clear

SPEC = 'brainsnn.route-memory-spec.v1'
MEMORY = 'brainsnn.route-memory.v1'
TRACE = 'brainsnn.route-memory-traces.v1'


def _id(value):
    if not isinstance(value, str) or not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}', value):
        raise ValueError('Provide a bounded goal, episode, robot or component ID.')
    return value


def _cell(bundle, value):
    if (not isinstance(value, (tuple, list)) or len(value) != 2 or any(type(x) is not int for x in value)
            or not (0 <= value[0] < bundle.scene.width and 0 <= value[1] < bundle.scene.height)):
        raise ValueError('Grid cell outside frozen map.')
    return tuple(value)


def _robot(spec):
    if not isinstance(spec, dict) or set(spec) != {'id', 'radiusM', 'heightM', 'marginM'}:
        raise ValueError('Provide robot ID, enclosing footprint radius, height and margin in metres.')
    margin = number(spec['marginM'], 'clearance margin', 0, 1)
    return (Robot(_id(spec['id']), number(spec['radiusM'], 'footprint radius', .01, 5) + margin, 1.),
            number(spec['heightM'], 'robot height', .01, 5) + margin)


def _resolve(goal, scene, bundle, height, radius, projection):
    _id(goal['id'])
    if set(goal) == {'id', 'componentId', 'approachCell'}:
        cid = _id(goal['componentId'])
        component = next((o for o in scene['objects'] if o.get('componentId') == cid
                          and o.get('kind') == 'separated' and 'centre' in o), None)
        if component is None:
            return {**goal, 'unavailable': 'missing-source-object'}
        c = _cell(bundle, goal['approachCell'])
        x,y = bundle.centre(*c)
        angle = math.radians(component.get('yaw_degrees',0))
        dx,dz = x-component['centre'][0], -y-component['centre'][2]
        local_x,local_z = math.cos(angle)*dx + math.sin(angle)*dz, -math.sin(angle)*dx + math.cos(angle)*dz
        if math.hypot(max(0.,abs(local_x)-component['size'][0]/2), max(0.,abs(local_z)-component['size'][2]/2)) > 1 + radius:
            return {**goal, 'unavailable':'approach-too-far-from-source-object'}
        return {**goal, 'sourceLabel': component.get('label'), 'entryCell': list(c), 'exitCell': list(c),
                'goalBasis': 'operator-selected-approach-cell'}
    if set(goal) != {'id', 'openingKey', 'direction', 'approachM'}:
        raise ValueError('Expected a named opening crossing or source component approach.')
    direction = goal['direction']
    if type(direction) is not int or direction not in (-1, 1):
        raise ValueError('Choose +1 or -1 for crossing direction.')
    distance = number(goal['approachM'], 'approach beyond wall face', .01, 5.)
    opening = next((o for o in scene.get('openings', []) if o['id'] == _id(goal['openingKey'])), None)
    if not opening:
        return {**goal, 'unavailable': 'missing-reviewed-opening'}
    wall = next(w for w in scene['walls'] if w['name'] == opening['hostWall'])
    sill = wall['centre'][1] - wall['size'][1]/2 + opening['sillMeters'] - scene['floor_y']
    if opening['kind'] == 'door':
        return {**goal, 'unavailable': 'modeled-closed-door'}
    if sill > .02 or sill + opening['heightMeters'] < height or opening['widthMeters'] <= 2*radius:
        return {**goal, 'unavailable': 'modeled-opening-dimensions'}
    if height > projection:
        return {**goal, 'unavailable': 'robot-exceeds-map-height-band'}
    angle = math.radians(wall.get('yaw_degrees', 0.))
    along = opening['offsetMeters'] + opening['widthMeters']/2 - wall['size'][0]/2
    centre = (wall['centre'][0] + along*math.cos(angle), -wall['centre'][2] - along*math.sin(angle))
    reach = direction * (wall['size'][2]/2 + radius + distance)
    offset = (reach*math.sin(angle), reach*math.cos(angle))
    entry = tuple(p - d for p,d in zip(centre,offset))
    exit_point = tuple(p + d for p,d in zip(centre,offset))
    cells = [bundle.cell_from_pose(*p) for p in (entry, exit_point)]
    if any(not (0 <= x < bundle.scene.width and 0 <= y < bundle.scene.height) for x,y in cells):
        return {**goal, 'unavailable': 'approach-outside-map'}
    # Rounding onto the grid must not let entry and exit land on the same side of the opening.
    if any(sign*sum((v-c)*d for v,c,d in zip(bundle.centre(*cell),centre,offset)) <= 0
           for sign,cell in zip((-1,1),cells)):
        return {**goal, 'unavailable': 'grid-too-coarse-for-crossing'}
    return {**goal, 'componentId': opening.get('componentId'), 'entryCell': list(cells[0]), 'exitCell': list(cells[1]),
            'crossingMapXY': [list(bundle.centre(*cells[0])), list(entry), list(exit_point), list(bundle.centre(*cells[1]))]}


def _source(scene_path, map_dir):
    bundle = load_nav2_map(Path(map_dir))
    scene_bytes = read_bound(Path(scene_path), nav2_export.MAX_SCENE_BYTES)
    if digest(scene_bytes) != bundle.source_scene_sha256:
        raise ValueError('Bind the specification and Nav2 map to the same exact scene file.')
    scene = json_strict(scene_bytes)
    nav2_export._scene(scene)
    raw_map = read_bound(Path(map_dir)/'nav2-map.json', 300000)
    if digest(raw_map) != bundle.revision_sha256:
        raise ValueError('Map changed while freezing goals.')
    projection = number(json_strict(raw_map)['policy']['wallProjectionHeightMeters'], 'map height band', .1, 5)
    return scene, bundle, projection, scene_bytes


def goal_approach_cell(scene_path, map_dir, goal_spec, robot):
    """Declared-side approach from geometry alone, independent of floor occupancy."""
    scene, bundle, projection, scene_bytes = _source(scene_path, map_dir)
    footprint, height = _robot(robot)
    goal = _resolve(goal_spec, scene, bundle, height, footprint.footprint_radius_m, projection)
    if 'unavailable' in goal:
        raise ValueError(goal['unavailable'])
    return goal['entryCell']


def freeze(scene_path, map_dir, spec, out):
    scene, bundle, projection, scene_bytes = _source(scene_path, map_dir)
    if spec.get('schema') != SPEC or spec.get('sceneSha256') != bundle.source_scene_sha256:
        raise ValueError('Bind the specification and Nav2 map to the same exact scene file.')
    robot,height = _robot(spec['robot'])
    memory = _memory(scene, bundle, projection, spec, robot, height)
    publish(out, {'memory.json': encoded(memory), 'scene.json': scene_bytes})
    return memory


def _memory(scene, bundle, projection, spec, robot, height):
    goals, episodes = spec.get('goals'), spec.get('episodes')
    if (not isinstance(goals,list) or not 1 <= len(goals) <= 100
            or not isinstance(episodes,list) or not 1 <= len(episodes) <= 100):
        raise ValueError('Freeze 1 to 100 goals and episodes.')
    result = [_resolve(g, scene, bundle, height, robot.footprint_radius_m, projection) for g in goals]
    ids = {g['id'] for g in result}
    if len(ids) != len(goals) or len({_id(e['id']) for e in episodes}) != len(episodes):
        raise ValueError('Use unique goal and episode IDs.')
    for episode in episodes:
        _cell(bundle, episode['startCell'])
        if (set(episode) != {'id', 'startCell', 'goals'} or not isinstance(episode['goals'], list)
                or not 1 <= len(episode['goals']) <= 16 or any(k not in ids for k in episode['goals'])):
            raise ValueError('Episode must name an ordered list of known goals.')
    memory = {'schema': MEMORY, 'map': map_identity(bundle), 'robot': spec['robot'], 'mapHeightBandMeters': projection,
              'goals': result, 'goalSpecifications': goals, 'episodes': episodes, 'physicalRobotValidated': False}
    return memory


def _crossing_length(bundle, goal, radius):
    if goal.get('unavailable'):
        raise ValueError(goal['unavailable'])
    points = goal.get('crossingMapXY', [])
    for a,b in zip(points, points[1:]):
        if not swept_disc_clear(bundle,a,b,radius):
            raise ValueError('Crossing touches unknown or occupied floor, or map boundary.')
    return sum(math.dist(a,b) for a,b in zip(points,points[1:]))


def _plan(bundle, robot, start, targets):
    steps, distance = [], 0.
    for goal in targets:
        crossing = _crossing_length(bundle,goal,robot.footprint_radius_m)
        path = goal_only_astar(bundle.scene,robot,start,tuple(goal['entryCell']))
        steps.extend([list(cell) for cell in path[1:]])
        steps.append(goal['id'])
        distance += (len(path)-1)*bundle.scene.cell_size_m + crossing
        start = tuple(goal['exitCell'])
    return {'status':'planned','lengthMeters':distance,'actions':steps}


def _score(bundle, robot, start, targets, attempt, plan):
    """Replay discrete moves and directed crossings. A submitted STOP alone cannot earn success."""
    if attempt is None:
        return {'status':'missing','success':False, 'spl':0.}
    if set(attempt) != {'episodeId','actions','stopped'} or type(attempt['stopped']) is not bool:
        raise ValueError('Each trace needs episodeId, actions and an explicit stopped flag.')
    actions = attempt['actions']
    if not isinstance(actions,list) or len(actions)>100000:
        raise ValueError('Expected a bounded list of grid actions.')
    distance, stage = 0., 0
    try:
        for move in actions:
            if isinstance(move, str):
                if stage >= len(targets) or move != targets[stage]['id']:
                    raise ValueError('Goal visit out of order.')
                goal = targets[stage]
                length = _crossing_length(bundle,goal,robot.footprint_radius_m)
                if start != tuple(goal['entryCell']):
                    raise ValueError('Goal action outside required approach cell.')
                distance += length
                start = tuple(goal['exitCell'])
                stage += 1
            else:
                dest = _cell(bundle,move)
                if sum(abs(a-b) for a,b in zip(dest,start)) != 1:
                    raise ValueError('Trace jumped or used a diagonal grid move.')
                if not swept_disc_clear(bundle,bundle.centre(*start),bundle.centre(*dest),robot.footprint_radius_m):
                    raise ValueError('Move intersects an occupied or unknown cell or map boundary.')
                distance += bundle.scene.cell_size_m
                start = dest
        success = bool(attempt['stopped'] and stage == len(targets) and start == tuple(targets[-1]['exitCell']))
        optimal = plan['lengthMeters']
        return {'status':'scored','success':success,'stagesCompleted':stage,'traveledMeters':distance,
                'spl':(optimal/max(optimal,distance) if distance else 1.) if success else 0.}
    except ValueError as exc:
        return {'status':'invalid-trace','reason':str(exc),'stagesCompleted':stage,'success':False,'spl':0.}


def evaluate(map_dir, memory_path, traces=None):
    bundle = load_nav2_map(Path(map_dir))
    raw = read_bound(Path(memory_path), 2_000_000)
    memory = json_strict(raw)
    if memory.get('schema') != MEMORY or memory['map'] != map_identity(bundle):
        raise ValueError('Saved goals belong to a different map revision.')
    receipt = digest(raw)
    robot,height = _robot(memory['robot'])
    scene, original_map, projection, _ = _source(Path(memory_path).with_name('scene.json'), map_dir)
    expected = _memory(scene,original_map,projection,{'goals':memory['goalSpecifications'],
                       'episodes':memory['episodes'],'robot':memory['robot']},robot,height)
    if expected != memory:
        raise ValueError('Frozen goal geometry or map settings changed.')
    goals = {g['id']:g for g in memory['goals']}
    attempts = {}
    if traces is not None:
        if traces.get('schema') != TRACE or traces.get('memorySha256') != receipt:
            raise ValueError('Traces require the same frozen memory bytes.')
        known = {e['id'] for e in memory['episodes']}
        for entry in traces['traces']:
            key = entry['episodeId']
            if key in attempts or key not in known:
                raise ValueError('Unknown or repeated trace episode.')
            attempts[key] = entry
    rows = []
    for episode in memory['episodes']:
        key, start = episode['id'], _cell(bundle,episode['startCell'])
        targets = [goals[k] for k in episode['goals']]
        try:
            if height > memory['mapHeightBandMeters']:
                raise ValueError('Robot exceeds evaluated map height band.')
            plan = _plan(bundle,robot,start,targets)
            score = _score(bundle,robot,start,targets,attempts.get(key),plan)
        except ValueError as exc:
            plan = {'status':'unavailable','reason':str(exc)}
            score = {'status':'unavailable','success':False,'spl':0.}
        rows.append({**episode,'plan':plan,'trace':score})
    return {'schema':'brainsnn.repeat-route-evaluation.v1','map':memory['map'],'memorySha256':receipt,
            'robot':memory['robot'],'goals':memory['goals'],'episodes':rows,
            'summary':{'scheduled':len(rows),'planned':sum(r['plan']['status']=='planned' for r in rows),
                       'submittedTraces':len(attempts),
                       'successRate':sum(r['trace']['success'] for r in rows)/len(rows) if traces is not None else None,
                       'meanSPL':sum(r['trace']['spl'] for r in rows)/len(rows) if traces is not None else None},
            'scope':'Static grid planning and discrete trajectory replay; enclosing disc and model-derived scale.',
            'physicalRobotValidated':False,'surveyAccuracyValidated':False,'physicsExecuted':False}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest='cmd',required=True)
    f = sub.add_parser('freeze')
    f.add_argument('--scene',type=Path,required=True)
    f.add_argument('--spec',type=Path,required=True)
    e = sub.add_parser('evaluate')
    e.add_argument('--memory',type=Path,required=True)
    e.add_argument('--traces',type=Path)
    for p in (f,e):
        p.add_argument('--map',type=Path,required=True)
        p.add_argument('--out',type=Path,required=True)
    args = parser.parse_args(argv)
    try:
        if args.cmd=='freeze':
            freeze(args.scene,args.map,json_strict(read_bound(args.spec,200000)),args.out)
        else:
            traces = json_strict(read_bound(args.traces,2000000)) if args.traces else None
            publish(args.out,{'route-evaluation.json':encoded(evaluate(args.map,args.memory,traces))})
    except (KeyError, ValueError, OSError, TypeError) as exc:
        parser.exit(2, f'{exc}\n')


if __name__=='__main__':
    main()
