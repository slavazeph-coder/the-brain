import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { spatialEngineHash } from '../../brainsnn-r3f-app/public/world/spatial-engine.mjs';
import { exportPhoneRoomBlender } from '../../brainsnn-r3f-app/public/world/phone-room-blender.mjs';

function fixture() {
  return {
    schema:'brainsnn.phone-room.report.v1', sourceSha256:'1'.repeat(64),
    room:{
      name:'Demo 感 · room', heightM:2.8, thicknessM:0.12,
      outline:[{x:-1,z:0},{x:5,z:0},{x:5,z:4},{x:-1,z:4}],
      colors:{floor:'#A0B0B1',wall:'#E5D9BF'},
      openings:[
        {id:'A',wall:0,offsetM:1,widthM:1,heightM:2.1,sillM:0,kind:'door',basis:'estimated'},
        {id:'B',wall:0,offsetM:3,widthM:1.5,heightM:1.2,sillM:0.75,kind:'window',basis:'entered'},
      ],
      objects:[{id:'desk',name:'Desk · bureau',x:-0.8,z:1.2,w:1.4,d:0.65,h:0.72,color:'#aabbcc',basis:'estimated'}],
    },
    cameras:[
      {timeMs:1700,width:640,height:480,focalPx:480,rmsePx:0.5,
        cameraToWorld:[1,0,0,2,0,-1,0,1.5,0,0,-1,3,0,0,0,1]},
      {timeMs:2700,width:640,height:480,focalPx:540,rmsePx:0.9,exposureStops:0.8,
        cameraToWorld:[0,0,-1,3,0,-1,0,1.5,-1,0,0,2,0,0,0,1]},
    ],
    dimensions:[
      {id:'A.width',basis:'estimated',valueM:1},
      {id:'wall.0.length',basis:'estimated',valueM:6},
      {id:'room.height',basis:'entered',valueM:2.8},
      {id:'wall.thickness',basis:'assumed',valueM:0.12},
      {id:'desk.height',basis:'estimated',valueM:0.72},
    ],
  };
}
const bind = data => ({...data,reportSha256:spatialEngineHash(data)});
const attack = '"\\\n); raise Exception("injected") #\u2028😀</script>';
const dataBytes = code => Buffer.from(code.match(/bytes\.fromhex\("([a-f0-9]+)"\)/)[1], 'hex');

test('the Blender script embeds solved data only, never raw names, pixels or executable inputs', () => {
  const body=fixture();
  body.room.objects[0].name=attack;
  body.room.originalPath='/private/movie.mov';
  body.cameras[0].rgba=[1,2,3,4];
  const source=exportPhoneRoomBlender(bind(body));
  const parsed=JSON.parse(dataBytes(source));
  assert.equal(parsed.room.objects[0].name,attack);
  assert.equal(parsed.cameras[0].exposureStops,0);
  assert.equal(parsed.cameras[1].exposureStops,0.8);
  assert.ok(!('rgba' in parsed.cameras[0]));
  assert.ok(!('originalPath' in parsed.room));
  assert.doesNotMatch(source,/injected|<\/script>|\beval\(|\bexec\(|\bopen\(|bpy\.ops\.|\.remove\(|\.unlink\(|subprocess|requests|urllib|socket/);
  assert.equal(exportPhoneRoomBlender(bind(body)),source);
});

test('digest drift and malformed room, cut or camera geometry cannot reach Blender', () => {
  const altered = bind(fixture());
  altered.room.outline[0].x -= 0.1;
  assert.throws(()=>exportPhoneRoomBlender(altered),/intact/);
  for (const edit of [
    data=>data.room.outline[0]=data.room.outline[1],
    data=>data.room.openings[0].wall=4,
    data=>data.room.openings[1].sillM=2.6,
    data=>data.room.openings[1].offsetM=1.5,
    data=>data.room.colors.wall='yellow',
    data=>data.room.objects[0].w=-1,
    data=>data.cameras[0].timeMs=3000,
    data=>data.cameras[0].cameraToWorld[0]=-1,
    data=>data.cameras[1].width=1280,
    data=>data.cameras[1].exposureStops=6,
  ]) {
    const bad=fixture();edit(bad);
    assert.throws(()=>exportPhoneRoomBlender(bind(bad)));
  }
});

const executable=process.env.BRAINSNN_BLENDER || 'blender';
const probe=spawnSync(executable,['--version'],{timeout:10000,encoding:'utf8'});
const skip=probe.error?.code==='ENOENT' && !process.env.BRAINSNN_BLENDER ? 'Blender not installed' : false;
test('Blender reconstructs editable wall openings, camera rays, lighting and evidence in a separate scene',
  {skip,timeout:55000},()=>{
    assert.equal(probe.status,0,probe.stderr);
    const dir=mkdtempSync(join(tmpdir(),'phone-room-'));
    try {
      const body=fixture();
      body.room.objects[0].name=attack;
      const code=exportPhoneRoomBlender(bind(body));
      const source=join(dir,'room.py');
      const second=fixture();
      // A different report with the same room name and a slanted wall.
      second.room.outline[2].x=4.5;
      second.room.objects=[];
      second.room.openings=[];
      second.cameras=second.cameras.slice(0,1);
      second.cameras[0].width=480; second.cameras[0].height=640;
      writeFileSync(source,`
import bpy, json, bmesh
from mathutils import Vector
from bpy_extras.object_utils import world_to_camera_view
original = bpy.context.scene
original["test"] = "preserve this scene"
original_objects = set(original.objects)
original_camera = original.camera
${code}
scene = BRAIN_SNN_SCENE
assert scene != original and len(bpy.data.scenes)==2
assert original["test"] == "preserve this scene" and set(original.objects)==original_objects
assert original.camera == original_camera and not set(scene.objects).intersection(original_objects)
assert scene.unit_settings.system == 'METRIC'
assert scene.frame_start == 1 and scene.frame_end == 31
assert scene["brainsnn_frame_origin_ms"] == 1700
assert scene["brainsnn_report_sha256"] == "${bind(body).reportSha256}"
objects={obj["brainsnn_id"]:obj for obj in scene.objects}
assert len(objects)==11
assert len([obj for obj in scene.objects if obj.type=='LIGHT'])==2
assert all(obj["brainsnn_source_sha256"]==scene["brainsnn_source_sha256"] for obj in scene.objects)
assert objects["floor"].data.polygons[0].normal.z>0.9999
assert abs(objects["floor"].data.polygons[0].area-24)<0.0001
wall=objects["wall.0"]
assert abs(wall["brainsnn_interior_length_m"]-6)<1e-5
assert [r["basis"] for r in json.loads(wall["brainsnn_dimensions"])] == ["estimated","assumed","entered"]
assert objects["A"].type=="EMPTY" and objects["A"]["brainsnn_kind"]=="door"
assert objects["B"]["brainsnn_basis"]=="entered"
def intersects(u,height):
    return wall.ray_cast(Vector((u,-0.5,height)),Vector((0,1,0)))[0]
assert not intersects(1.6,1.0) and intersects(1.6,2.4)
assert not intersects(3.2,1.0) and intersects(3.2,0.5) and intersects(3.2,2.5)
assert intersects(2.25,1.2)
def near(a,b):
    assert abs(a-b)<1e-4, (a,b)
near(min(v.co.y for v in wall.data.vertices),0.0)
near(max(v.co.y for v in wall.data.vertices),0.12)
near(min(v.co.x for v in wall.data.vertices),-0.12)
near(max(v.co.x for v in wall.data.vertices),6.12)
for obj in scene.objects:
    if obj.type=="MESH" and obj!=objects["floor"]:
        bm=bmesh.new()
        bm.from_mesh(obj.data)
        assert all(e.is_manifold for e in bm.edges)
        assert bm.calc_volume(signed=True)>0
        bm.free()
desk=objects["desk"]
near(desk.location.x,-0.1)
near(desk.location.y,-1.525)
near(desk.location.z,0.36)
near(desk.dimensions.x,1.4)
near(desk.dimensions.y,0.65)
near(desk.dimensions.z,0.72)
assert len(desk.modifiers)==1
assert json.loads(desk["brainsnn_dimensions"])[0]["valueM"]==0.72
def project(frame,p,uv):
    scene.frame_set(frame)
    v = world_to_camera_view(scene,scene.camera,Vector(p))
    near(v.x*scene.render.resolution_x-0.5,uv[0])
    near((1-v.y)*scene.render.resolution_y-0.5,uv[1])
    assert v.z > 0
project(1,(2.5,0.0,1.0),(399.5,319.5))
near(scene.view_settings.exposure,0)
scene.frame_set(16)
near(scene.view_settings.exposure,0.4)
near(scene.camera.location.x,2.5)
project(31,(0.0,-1.5,1.0),(409.5,329.5))
near(scene.view_settings.exposure,0.8)
desk.location.x=7.5
count = len(bpy.data.meshes)
${code}
assert BRAIN_SNN_SCENE == scene and len(bpy.data.scenes)==2 and len(bpy.data.meshes)==count
near(desk.location.x,7.5)
${exportPhoneRoomBlender(bind(second))}
assert BRAIN_SNN_SCENE != scene and len(bpy.data.scenes)==3
scene=BRAIN_SNN_SCENE
project(1,(2.5,0.0,1.0),(319.5,399.5))
assert len([o for o in scene.objects if o["brainsnn_kind"]=="wall"])==4
print("EDITABLE_ROOM_VERIFIED")
`);
      const proc=spawnSync(executable,['--factory-startup','--background','--python-exit-code','1','--python',source],
        {cwd:dir,timeout:42000,encoding:'utf8'});
      assert.equal(proc.status,0,proc.stdout+'\n'+proc.stderr);
      assert.match(proc.stdout,/EDITABLE_ROOM_VERIFIED/);
    } finally {rmSync(dir,{recursive:true,force:true});}
  });
