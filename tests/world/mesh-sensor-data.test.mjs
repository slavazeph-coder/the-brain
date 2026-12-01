import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {parseMeshSensors} from '../../brainsnn-r3f-app/public/world/mesh-sensor-data.mjs';

const digest = bytes=>createHash('sha256').update(bytes).digest('hex');
const source={name:'renamed.glb',bytes:123,sha256:digest('authored GLB identity')};
function packed(values,floats) {
  const b=Buffer.alloc(values.length*(floats?4:1));
  values.forEach((v,i)=>floats?b.writeFloatLE(v,4*i):b.writeUInt8(v,i));
  return {encoding:floats?'float32-le-base64':'uint8-base64',sha256:digest(b),data:b.toString('base64')};
}
function fixture() {
  const frame={id:'camera-01',width:2,height:1,fx:1,fy:1,cx:1,cy:0,hitCount:1,worldFromCamera:[[1,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]],
    hitMask:packed([1,0],false),depthM:packed([2,0],true),normalCamera:packed([0,0,-1,0,0,0],true),
    lidar:{kind:'simulated-camera-grid',stridePixels:1,columns:['u','v','x','y','z','rangeM'],points:[[0,0,-2,0,2,Math.sqrt(8)]]}};
  return {schema:'brainsnn.mesh-sensors.v1',source:{...source,name:'original.glb'},viewsSha256:digest('authored views'),poseSource:'Authored view',scaleBasis:'Declared mesh metres',
    coordinateFrame:'right-handed-y-up',cameraAxes:'camera-x-right-y-down-z-forward',poseConvention:'camera-to-world',units:'m',
    synthetic:true,metricAccuracyVerified:false,physicalRobotValidated:false,frames:[frame]};
}
const parse = (doc,identity=source)=>parseMeshSensors(new TextEncoder().encode(JSON.stringify(doc)),identity);

test('verifies GLB bytes across renamed files and recovers distinct camera-Z and range', async()=>{
  const {frames:[f]}=await parse(fixture());
  assert.deepEqual([...f.mask],[1,0]);assert.deepEqual([...f.normals],[0,0,-1,0,0,0]);
  assert.equal(f.depth[0],2);assert.equal(f.lidar.get(0),Math.sqrt(8));assert.equal(f.lidar.has(1),false);
  assert.deepEqual(f.range,{near:2,far:2});
});

test('rejects mismatched GLB, physical-accuracy claim, bad pose or forged raster SHA', async()=>{
  await assert.rejects(parse(fixture(),{...source,sha256:digest('other GLB')}),/open GLB/);
  const doc=fixture();
  doc.metricAccuracyVerified=true;
  await assert.rejects(parse(doc),/origin, units or camera axes/);
  doc.metricAccuracyVerified=false;doc.frames[0].worldFromCamera[0][0]=-1;
  await assert.rejects(parse(doc),/pose/);
  doc.frames[0].worldFromCamera[0][0]=1;doc.frames[0].normalCamera.sha256=digest('unrelated');
  await assert.rejects(parse(doc),/SHA-256/);
});

test('detects invented misses, away-facing normals, missing returns and range/depth confusion',async()=>{
  const doc=fixture(), f=doc.frames[0];
  f.hitMask=packed([0,0],false);
  await assert.rejects(parse(doc),/missing ray/);
  f.hitMask=packed([1,0],false);f.normalCamera=packed([0,0,1,0,0,0],true);
  await assert.rejects(parse(doc),/faces away/);
  f.normalCamera=packed([0,0,-1,0,0,0],true);f.lidar.points[0][5]=2;
  await assert.rejects(parse(doc),/disagrees/);
  f.lidar.points=[];
  await assert.rejects(parse(doc),/omits/);
});

test('refuses duplicate frames and over-budget metadata before decoding rasters',async()=>{
  const doc=fixture();
  doc.frames.push(doc.frames[0]); await assert.rejects(parse(doc),/duplicate/);
  doc.frames.pop(); doc.frames[0].width=doc.frames[0].height=1024;
  await assert.rejects(parse(doc),/pixel budget/);
});
