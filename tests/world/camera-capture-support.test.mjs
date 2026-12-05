import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createCameraPath} from '../../brainsnn-r3f-app/public/world/camera-path.mjs';
import {evaluateCaptureSupport,parseCaptureLedger,MAX_CAPTURE_LEDGER_BYTES} from '../../brainsnn-r3f-app/public/world/camera-capture-support.mjs';

const source = {name:'scan.ply',sha256:'a'.repeat(64),bytes:900};
const file = {bytes:50,sha256:'b'.repeat(64),name:'photo.png'};
const identity = [[1,0,0,0],[0,1,0,0],[0,0,1,0]];
function cloud(poses) {
  return {schema:'brainsnn.camera-frames.v1', metric_verified:false,sources:[{kind:'video',sha256:file.sha256,name:'walk.mp4'}],
    reconstruction:{...file,name:'output/reconstruction.json'}, clouds:[{...source,name:'output/scan.ply',coordinate_frame:'colmap'}],
    frames:poses.map((pose,i) => ({frame_id:i.toString(16).padStart(64,'0'),image:{...file,width:640,height:480},origin:{sourceIndex:0},
      camera:{model:'PINHOLE',params:[320,320,320,240]},cam_from_world:pose,timestamp:i}))};
}
function mesh() {
  return {schema:'brainsnn.mesh-camera-views.v1',sourceGlbSha256:source.sha256,coordinateFrame:'right-handed-y-up',
    cameraAxes:'camera-x-right-y-down-z-forward',poseConvention:'camera-to-world',translationUnits:'m',
    scaleBasis:'User-entered',poseSource:'Registered depth views',
    frames:[{id:'view1',rgb:{path:'frames/view1.jpg',sha256:file.sha256},width:640,height:480,fx:320,fy:320,cx:320,cy:240,
      worldFromCamera:[[1,0,0,2],[0,1,0,3],[0,0,1,4],[0,0,0,1]]}]};
}
const parse = doc => parseCaptureLedger(JSON.stringify(doc), source);
const pose = (eye,forward,time=0) => ({eye,target:eye.map((v,i)=>v+forward[i]),time,fov:55});
const makePath = (keyframes,props={}) => createCameraPath({source,keyframes,...props});
test('native cloud camera transforms recover center and direction from a rotated OpenCV world-to-camera matrix', () => {
  // Camera at [4,-2,1] looking along +X. Rows are camera right/down/forward.
  const ledger = parse(cloud([[[0,0,-1,1],[0,1,0,2],[1,0,0,-4]]]));
  const report = evaluateCaptureSupport(makePath([pose([4,-2,1],[1,0,0])]),ledger);
  assert.equal(report.status,'supported');
  assert.equal(report.shots[0].worst.distance,0);
  assert.equal(report.shots[0].worst.angleDegrees,0);
});
test('mesh cameras receive the asset translation before display rotation and only rotate the direction', () => {
  const ledger = parse(mesh());
  const path = makePath([pose([4,1,-3],[0,0,-1])],
    {sourcePlacement:'bbox-min-origin',sourceTranslation:[2,-4,-1],displayTransform:'flip-y-z'});
  assert.equal(evaluateCaptureSupport(path,ledger).status,'supported');
  const opposite = makePath([pose([4,1,-3],[0,0,1])],pathOptions(path));
  const report = evaluateCaptureSupport(opposite,ledger);
  assert.equal(report.shots[0].worst.angleDegrees,180);
  assert.match(report.shots[0].advice,/facing/);
});
function pathOptions(path) {
  return {sourcePlacement:path.sourcePlacement,sourceTranslation:path.sourceTranslation,displayTransform:path.displayTransform};
}
test('thresholds must be satisfied by the same capture even when separately close in distance and angle', () => {
  const ledger = parse(cloud([identity,[[-1,0,0,9],[0,1,0,0],[0,0,-1,0]]]));
  const path = makePath([pose([0,0,0],[0,0,-1])]);
  const unsupported = evaluateCaptureSupport(path,ledger,{maxDistance:1,maxAngleDegrees:10});
  assert.equal(unsupported.status,'gap');
  assert.equal(unsupported.supportedSamples,0);
  assert.equal(unsupported.shots[0].worst.distance,9);
  assert.equal(evaluateCaptureSupport(path,ledger,{maxDistance:9,maxAngleDegrees:10}).status,'supported');
});
test('two recorded endpoints leave a gap inside a fast directed move and the final stationary shot is evaluated', () => {
  const ledger = parse(cloud([identity,[[1,0,0,-10],[0,1,0,0],[0,0,1,0]]]));
  const path = makePath([pose([0,0,0],[0,0,1],0),pose([10,0,0],[0,0,1],0.1)]);
  const report = evaluateCaptureSupport(path,ledger);
  assert.equal(report.status,'gap');
  assert.equal(report.shots[1].status,'supported');
  assert.equal(report.shots[0].worst.time,0.05);
  assert.equal(report.shots[0].worst.distance,5);
});
test('unknown remains distinct for missing ledgers, synthetic views and cameras with no captured rasters', () => {
  const path = makePath([pose([0,0,0],[0,0,1])]);
  const doc = mesh();
  for (const ledger of [null,parse({...doc,syntheticFixture:true})]) {
    const report = evaluateCaptureSupport(path,ledger);
    assert.equal(report.status,'unknown');
    assert.equal(report.shots[0].worst,null);
    assert.equal(report.sampleCount,0);
  }
  delete doc.frames[0].rgb;
  assert.equal(evaluateCaptureSupport(path,parse(doc)).status,'unknown');
});
test('invalid precision, raster references, scale/reflection, duplicate IDs and wrong-source ledgers fail closed', () => {
  const wrong = { ...source, sha256:'e'.repeat(64) };
  assert.throws(()=>parseCaptureLedger(JSON.stringify(mesh()),wrong),/different/);
  assert.throws(()=>parseCaptureLedger(JSON.stringify(cloud([identity])),{...source,bytes:1}),/different/);
  assert.throws(()=>evaluateCaptureSupport(createCameraPath({source:wrong,keyframes:[pose([0,0,0],[0,0,1])]}),parse(mesh())),/different/);
  const doc=mesh(); doc.frames[0].rgb.sha256='invalid';
  assert.throws(()=>parse(doc),/descriptor/);
  assert.throws(()=>parse(cloud([[[-1,0,0,0],[0,1,0,0],[0,0,1,0]]])),/reflection/);
  const dupe=cloud([identity,identity]); dupe.frames[1].frame_id=dupe.frames[0].frame_id;
  assert.throws(()=>parse(dupe),/Duplicate/);
  const path=makePath([pose([0,0,0],[0,0,1])]);
  for (const options of [{maxDistance:0},{maxAngleDegrees:NaN},{maxAngleDegrees:190}]) {
    assert.throws(()=>evaluateCaptureSupport(path,parse(mesh()),options),/positive distance/);
  }
  assert.throws(()=>parseCaptureLedger('😄'.repeat(MAX_CAPTURE_LEDGER_BYTES/4+1),source),/1 MiB/);
});
