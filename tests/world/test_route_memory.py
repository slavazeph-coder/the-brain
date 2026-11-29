"""Ground remembered goals in an actual Nav2 compiler export; replay grid actions offline."""
import copy

import pytest

from robotics.scene_compiler import nav2_export as nav
from robotics.world_worker import route_memory as memory
from tests.scene_compiler.test_nav2_export import wall_scene, bind_floor


def setup_room(tmp_path, *, yaw=0, closed=False, unknown=False):
    scene = wall_scene(kind='door' if closed else 'opening', yaw=yaw)
    if unknown:
        scene['unknown'] = [[-.25, -.25, .5]]
    cloud = bind_floor(scene)
    scene_path = tmp_path/'scene.json'
    raw = memory.encoded(scene)
    scene_path.write_bytes(raw)
    folder = tmp_path/'nav2'
    nav.export(scene, folder, cloud=cloud, scene_bytes=raw, resolution=.25)
    robot = {'id':'cart','radiusM':.08,'marginM':.02,'heightM':1.}
    goals = [{'id':goal_id,'openingKey':'entry','direction':direction,'approachM':.35}
             for goal_id,direction in [('enter',1),('leave',-1)]]
    spec = {'schema':memory.SPEC,'sceneSha256':memory.digest(raw),'robot':robot,'goals':goals,
            'episodes':[{'id':'first','startCell':[4,12],'goals':['enter','leave']},
                        {'id':'again','startCell':[5,13],'goals':['enter']}]}
    return scene_path,folder,spec


def traces(result, *attempts):
    return {'schema':memory.TRACE,'memorySha256':result['memorySha256'],'traces':list(attempts)}


@pytest.mark.parametrize('yaw',[0,30,90])
def test_ordered_crossings_require_trace_stop_and_complete_footprint(tmp_path,yaw):
    source,folder,spec = setup_room(tmp_path,yaw=yaw)
    out = tmp_path/'goals'
    stored = memory.freeze(source,folder,spec,out)
    result = memory.evaluate(folder,out/'memory.json')
    assert result['summary']=={'scheduled':2,'planned':2,'submittedTraces':0,'successRate':None,'meanSPL':None}
    row = result['episodes'][0]
    assert row['plan']['status']=='planned' and row['plan']['lengthMeters']>1
    assert stored['goals'][0]['entryCell']==memory.goal_approach_cell(source,folder,spec['goals'][0],spec['robot'])
    attempt = {'episodeId':'first','actions':row['plan']['actions'],'stopped':True}
    with_detour = {**attempt,'actions':[[3,12],[4,12]]+attempt['actions']}
    result2 = memory.evaluate(folder,out/'memory.json',traces(result,with_detour))
    score = result2['episodes'][0]['trace']
    assert score['success'] and 0 < score['spl'] < 1 and result2['summary']['successRate']==.5
    assert result2['episodes'][1]['trace']['status']=='missing'
    assert not memory.evaluate(folder,out/'memory.json',traces(result,{**attempt,'stopped':False}))['episodes'][0]['trace']['success']
    assert not memory.evaluate(folder,out/'memory.json',traces(result,{**attempt,'actions':['leave']}))['episodes'][0]['trace']['success']
    assert not result['physicalRobotValidated'] and not result['physicsExecuted']


@pytest.mark.parametrize('condition',['closed','width','unknown','missing'])
def test_closed_unknown_and_invalid_targets_remain_in_denominator(tmp_path,condition):
    src,folder,spec=setup_room(tmp_path,closed=condition=='closed',unknown=condition=='unknown')
    if condition=='missing':
        spec['goals'][0]['openingKey']='no-such-door'
    if condition=='width':
        spec['robot']['radiusM']=.6
    out=tmp_path/'goals'
    memory.freeze(src,folder,spec,out)
    result=memory.evaluate(folder,out/'memory.json')
    scored=memory.evaluate(folder,out/'memory.json',traces(result))
    assert scored['summary']['scheduled']==2 and scored['summary']['meanSPL']==0
    assert scored['summary']['planned']==0
    assert scored['episodes'][0]['plan']['reason']


def test_source_memory_and_reported_trace_bindings(tmp_path):
    src,folder,spec=setup_room(tmp_path)
    with pytest.raises(ValueError,match='Bind'):
        memory.freeze(src,folder,{**spec,'sceneSha256':'0'*64},tmp_path/'bad')
    out=tmp_path/'goals'
    stored=memory.freeze(src,folder,spec,out)
    with pytest.raises(ValueError,match='frozen memory'):
        memory.evaluate(folder,out/'memory.json',{'schema':memory.TRACE,'memorySha256':'a'*64,'traces':[]})
    moved=copy.deepcopy(stored)
    moved['goals'][0]['entryCell']=[0,0]
    (out/'memory.json').write_bytes(memory.encoded(moved))
    with pytest.raises(ValueError,match='geometry'):
        memory.evaluate(folder,out/'memory.json')
    (out/'memory.json').write_bytes(memory.encoded(stored))
    with (folder/'nav2-map.json').open('ab') as f:
        f.write(b' ')
    with pytest.raises(ValueError,match='revision'):
        memory.evaluate(folder,out/'memory.json')


def test_object_approach_is_grounded_and_scored_in_order(tmp_path):
    from robotics.scene_compiler.component_graph import attach_component_ids
    scene = wall_scene()
    scene['objects'].append({'name':'obj_1','label':'chair','kind':'separated','provenance':'observed',
                             'centre':[1.3,.4,1.3],'size':[.3,.8,.3]})
    cloud = bind_floor(scene)
    scene = attach_component_ids(scene, scene['cloudPointsSha256'])
    raw = memory.encoded(scene)
    src = tmp_path/'scene.json'
    src.write_bytes(raw)
    folder = tmp_path/'map'
    nav.export(scene, folder, cloud=cloud, scene_bytes=raw, resolution=.25)
    bundle = memory.load_nav2_map(folder)
    target = list(bundle.cell_from_pose(.75,-1.25))
    obj = scene['objects'][-1]
    spec = {'schema':memory.SPEC, 'sceneSha256':memory.digest(raw),
            'robot':{'id':'small','radiusM':.07,'heightM':.9,'marginM':.01},
            'goals':[{'id':'inspect-chair','componentId':obj['componentId'],'approachCell':target}],
            'episodes':[{'id':'chair-visit','startCell':[5,13],'goals':['inspect-chair']}]}
    scratch = tmp_path/'memory'
    memory.freeze(src,folder,spec,scratch)
    report=memory.evaluate(folder,scratch/'memory.json')
    assert report['goals'][0]['componentId']==obj['componentId'] and report['summary']['planned']==1
    assert report['goals'][0]['sourceLabel']=='chair'
    spec['goals'][0]['approachCell']=[1,1]
    second = memory.freeze(src,folder,spec,tmp_path/'far')
    assert second['goals'][0]['unavailable']=='approach-too-far-from-source-object'
