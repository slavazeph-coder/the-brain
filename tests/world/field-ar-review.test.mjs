import test from 'node:test';
import assert from 'node:assert/strict';
import {demoRoom} from '../../brainsnn-r3f-app/public/world/field-ar-room.mjs';
import {imagePixel} from '../../brainsnn-r3f-app/public/world/field-ar-camera.mjs';
import {coordinationModelSha256} from '../../brainsnn-r3f-app/public/world/trade-coordination-export.mjs';
import {fieldSetup, lens, referenceFace, wallLayers, reviewReadings} from '../../brainsnn-r3f-app/public/world/field-ar-review.mjs';
import {anchorCorners} from '../../brainsnn-r3f-app/public/world/field-ar-pose.mjs';

const {model,anchor,checkPoint,checkName} = await demoRoom();
const hash = coordinationModelSha256(model);
const setup = {schema:'brainsnn.field-setup.v1', modelSha256:hash,anchor,
  checkpoint:{point:checkPoint,name:checkName},fov:65,tolerance:25};

test('revision, separate landmark, signed yaw and setup bounds survive round trip',()=>{
  const a = fieldSetup(setup,hash);
  assert.deepEqual(fieldSetup(JSON.parse(JSON.stringify(a)),hash),a);
  assert.throws(()=>fieldSetup(setup,'0'.repeat(64)),/revision/);
  for (const point of [anchor.center,...anchorCorners(anchor)]) {
    assert.throws(()=>fieldSetup({...setup,checkpoint:{name:'bad control',point}},hash),/away/);
  }
  assert.throws(()=>fieldSetup({...setup,anchor:{...anchor,yaw:Infinity}},hash));
  assert.throws(()=>fieldSetup({...setup,tolerance:-1},hash));
  assert.throws(()=>fieldSetup({...setup,checkpoint:{name:'test',point:[1,NaN,2]}},hash));
});

test('lens preserves principal point and anisotropic focal scales, refuses a new crop',()=>{
  const intrinsics = {width:1920,height:1080,fx:1430,fy:1421,cx:975,cy:540};
  const saved = fieldSetup({...setup,intrinsics},hash);
  assert.deepEqual(lens(960,540,65,saved.intrinsics),{width:960,height:540,fx:715,fy:710.5,cx:487.5,cy:270});
  assert.throws(()=>lens(540,960,65,saved.intrinsics),/aspect/);
  assert.throws(()=>fieldSetup({...setup,intrinsics:{...intrinsics,cy:1081}},hash));
  assert.ok(Math.abs(lens(800,600,90).fx-400)<1e-8);
  assert.equal(lens(800,600,90).cy,300);
});

test('touch coordinates skip letterboxes on portrait and landscape frames',()=>{
  const bounds = {left:10,top:20,width:300,height:300};
  assert.deepEqual(imagePixel(160,170,bounds,1080,1920),[540,960]);
  assert.equal(imagePixel(12,170,bounds,1080,1920),null);
  assert.equal(imagePixel(160,21,bounds,1920,1080),null);
  assert.deepEqual(imagePixel(160,170,bounds,1920,1080),[960,540]);
});

test('box faces and layer thicknesses use the selected room side without stretching',()=>{
  for (const face of ['+X','−X','+Z','−Z']) {
    const box = model.obstacles[0], anchor = referenceFace(box,face);
    const k = face.endsWith('X') ? 0:2, plane = (face.startsWith('+')?box.max:box.min)[k];
    assert.ok(anchorCorners(anchor).every(c=>Math.abs(c[k]-plane)<1e-6));
    const a = wallLayers(model,'partition',face,'Board, 12.5\nStud, 90\nFinish, 12.5');
    assert.ok(a.unassignedMm>0);
    assert.equal(a.layers.length,3);
    assert.equal(a.layers[1].pattern,'stud');
    const end = a.layers.at(-1);
    assert.ok(Math.abs((face.startsWith('+')?end.max:end.min)[k]-plane)<1e-6);
  }
  for (const invalid of ['Board, 126','Board, 0','Board, NaN', 'Missing','',Array(13).fill('x,1').join('\n')])
    assert.throws(()=>wallLayers(model,'partition','+Z',invalid));
});

test('recorded readings bind to exact design and known routes and preserve timestamps',()=>{
  const record = {routeId:'supply',time:'2026-01-05T03:00:00Z',source:'example',metric:'Flow',unit:'L/s',value:42};
  const input = {schema:'brainsnn.field-readings.v1',modelSha256:hash,readings:[record]};
  const now = Date.parse('2026-01-05T04:00:00Z');
  assert.equal(reviewReadings(input,model,now)[0].value,42);
  for (const invalid of [{routeId:'bad'},{value:NaN},{time:'2027-01-01T00:00:00Z'},{source:''},{time:'2026-01-01'}])
    assert.throws(()=>reviewReadings({...input,readings:[{...record,...invalid}]},model,now));
  assert.throws(()=>reviewReadings(input,{...model,name:'new revision'},now),/revision/);
});
