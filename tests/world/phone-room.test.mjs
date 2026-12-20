import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PHONE_ROOM_INPUT, PHONE_ROOM_REPORT, samplePhoneRoom, solvePhoneRoom,
  verifyPhoneRoom, comparePhoneRooms,
} from '../../brainsnn-r3f-app/public/world/phone-room.mjs';
import { projectPhonePoint } from '../../brainsnn-r3f-app/public/world/phone-room-pose.mjs';
import {
  normalizeWorld, planningGate, planWorld, routeWorld, arenaMap, usdScene,
} from '../../brainsnn-r3f-app/public/world/core.mjs';
import {
  runSpatialEngine, sampleSpatialEngineRequest, spatialEngineHash as hash,
} from '../../brainsnn-r3f-app/public/world/spatial-engine.mjs';

const sample=samplePhoneRoom(), baseline=solvePhoneRoom(sample);
const near=(a,b,tol=1e-5)=>assert.ok(Math.abs(a-b)<=tol,`${a} differs from ${b} by more than ${tol}`);
const mark=(frame,id)=>frame.marks.find(m=>m.id===id);
const dimension=(report,id)=>report.dimensions.find(d=>d.id===id);
const warns=(report,pattern)=>assert.match(report.warnings.join('\n'),pattern);
function transfer(frame,labels){
  delete frame.tile;
  frame.ties=labels;
}
function rejected(change,reason){
  const input=samplePhoneRoom();
  change(input);
  assert.throws(()=>solvePhoneRoom(input),reason);
}

test('five views recover the measured footprint, opening extents and verticals with their evidence',()=>{
  const {room,areaM2,perimeterM,landmarks,cameras,checks}=baseline;
  assert.equal(sample.schema,PHONE_ROOM_INPUT);
  assert.equal(baseline.schema,PHONE_ROOM_REPORT);
  assert.deepEqual(room.outline,[{x:-2.5,z:-2.5},{x:3.5,z:-2.5},{x:3.5,z:1.7},{x:-2.5,z:1.7}]);
  assert.equal(areaM2,25.2);
  assert.equal(perimeterM,20.4);
  assert.equal(room.heightM,2.75);
  assert.equal(room.thicknessM,.12);
  assert.deepEqual(room.openings.map(o=>[o.kind,o.wall,o.offsetM,o.widthM,o.sillM,o.heightM]),[
    ['door',0,.55,1,0,2.1],['window',0,3.15,1.9,.95,1.25],
  ]);
  assert.deepEqual(room.objects.map(o=>[o.id,o.x,o.z,o.w,o.d,o.h]),[['cart',1.1,-1.35,1.15,.8,1.05]]);
  assert.deepEqual(checks,[{...sample.checks[0],estimatedM:6,errorM:0,withinTolerance:true}]);
  assert.deepEqual(dimension(baseline,'wall.0.length'),{
    id:'wall.0.length',valueM:6,basis:'estimated',labels:['A','B'],
    frames:[250,750,1250,1750,2250],spreadM:0,scaleComponentM:.02,
  });
  assert.equal(dimension(baseline,'reference.width').basis,'reference');
  assert.equal(dimension(baseline,'reference.depth').basis,'assumed');
  assert.equal(dimension(baseline,'daylight.sill').basis,'entered');
  assert.equal(landmarks.length,10);
  assert.ok(landmarks.every(l=>l.count===5&&l.observations.length===5));
  assert.deepEqual(cameras.map(c=>c.timeMs),sample.frames.map(f=>f.timeMs));
  for(const [i,c] of cameras.entries()){
    assert.equal(c.control,'tile');
    assert.equal(c.focalSource,'supplied');
    assert.equal(c.exposureBasis,'tile-luminance');
    if(i)assert.ok(c.exposureStops>cameras[i-1].exposureStops);
    near(c.cameraToWorld[7],2.85);
    near(c.cameraToWorld[11],5.8-.06*i);
    near(c.maxMarkErrorPx,0);
  }
});

test('the World origin translates a negative room datum without granting review or access to routes',()=>{
  const {world,worldOrigin}=baseline;
  assert.deepEqual(worldOrigin,{x:-2.5,z:-2.5});
  assert.deepEqual(world.floor,[[0,0],[6,0],[6,4.2],[0,4.2]]);
  assert.deepEqual(world.objects.map(o=>[o.id,o.kind,o.x,o.z,o.w,o.d,o.h]),[['cart','obstacle',3.6,1.15,1.15,.8,1.05]]);
  assert.equal(world.geometrySource.kind,'phone-room');
  assert.equal(world.provenance,'generated');
  assert.equal(world.scaleReviewed,false);
  assert.equal(world.mapReviewed,false);
  assert.equal(baseline.simulationOnly,true);
  assert.equal(baseline.hardwareCommands,false);
  assert.equal(baseline.physicalValidated,false);
  assert.equal(baseline.paidModelCalls,0);
  const forced={...world,scaleReviewed:true,mapReviewed:true};
  assert.deepEqual(normalizeWorld(forced),world);
  assert.match(planningGate(forced),/generated/i);
  const request=sampleSpatialEngineRequest();
  for(const run of [arenaMap,usdScene,planWorld,routeWorld])
    assert.throws(()=>run(forced,request.robot,{x:1,z:1}),/generated/i);
  delete request.goal;
  request.input.world=world;
  request.acquisition.calibration.basis='model-estimated';
  request.acquisition.source.sha256=hash(request.input);
  const result=runSpatialEngine(request);
  assert.equal(result.status,'review_required');
  assert.equal(result.route,null);
  assert.deepEqual(result.manifest.omittedExports.map(a=>a.type),['route','usd']);
});

test('a label at a tile corner survives shared refinement without duplicating a camera control',()=>{
  const r=samplePhoneRoom();
  for(const frame of r.frames)frame.marks.push({id:'Origin',...frame.tile[0]});
  const result=solvePhoneRoom(r);
  assert.deepEqual(result.room,baseline.room);
  const origin=result.landmarks.find(l=>l.id==='Origin');
  assert.equal(origin.count,5);
  near(origin.x,0);near(origin.z,0);
  assert.ok(result.cameras.every(c=>c.maxErrorPx<1e-4));
});

test('transfer across two partial views locates new items using previously seen floor marks',()=>{
  const r=samplePhoneRoom();
  r.frames.length=3;
  const [first,second,third]=r.frames;
  first.marks=first.marks.filter(m=>r.outline.includes(m.id));
  second.marks=second.marks.filter(m=>!m.id.startsWith('T'));
  transfer(second,r.outline);
  transfer(third,['J1','W2','C','D']);
  const result=solvePhoneRoom(r);
  assert.deepEqual(result.cameras.map(c=>c.control),['tile','transferred','transferred']);
  assert.deepEqual(result.room,baseline.room);
  assert.deepEqual(dimension(result,'cart.height').frames,[third.timeMs]);
  assert.equal(result.cameras[2].exposureBasis,'assumed');
  warns(result,/1250 ms.*transferred scale/);
  rejected(r=>transfer(r.frames[0],r.outline),/previously located/);
  rejected(r=>transfer(r.frames[1],['A','B','C','C']),/four distinct/);
  rejected(r=>transfer(r.frames[1],['A','B','D','C']),/clockwise/);
  rejected(r=>{transfer(r.frames[1],r.outline);r.frames[1].marks.shift();},/visible/);
  rejected(r=>{r.frames[1].ties=r.outline;},/four distinct/);
});

test('non-overlapping marks and missing tops do not create extra evidence for repeatability',()=>{
  const r=samplePhoneRoom();
  r.frames.forEach((f,i)=>{f.marks=f.marks.filter((m,j)=>j%5===i);});
  const split=solvePhoneRoom(r);
  assert.deepEqual(split.room,baseline.room);
  assert.equal(dimension(split,'wall.0.length').spreadM,null);
  assert.ok(split.landmarks.every(l=>l.count===1));
  warns(split,/marked just once/);
  const sparse=samplePhoneRoom();
  for(const f of sparse.frames.slice(1))delete mark(f,'T1').top;
  const height=dimension(solvePhoneRoom(sparse),'cart.height');
  assert.deepEqual(height.frames,[250]);
  assert.equal(height.spreadM,null);
  assert.equal(height.valueM,1.05);
});

test('inferred lens, a dark tile and missing dimensions stay distinguishable from entered values',()=>{
  const r=samplePhoneRoom();
  delete r.focalPx;
  delete r.checks;
  delete r.reference.toleranceM;
  r.reference.depthM=.6;
  r.frames[0].tileRgb=[0,0,0];
  r.frames.length=1;
  for(const m of r.frames[0].marks)delete m.top;
  r.objects[0].heightM=.71;
  const result=solvePhoneRoom(r);
  const [camera]=result.cameras;
  near(camera.focalPx,600,.01);
  assert.equal(camera.focalSource,'estimated');
  assert.equal(camera.exposureBasis,'assumed');
  assert.equal(camera.exposureStops,0);
  assert.equal(dimension(result,'reference.depth').basis,'reference');
  assert.equal(dimension(result,'wall.0.length').scaleComponentM,null);
  assert.equal(dimension(result,'room.height').basis,'assumed');
  assert.equal(result.room.heightM,2.7);
  assert.equal(result.room.objects[0].basis,'entered');
  assert.equal(result.room.objects[0].h,.71);
  for(const pattern of [/focal length inferred/i,/one view/i,/no independent distance/i,/assumed dimensions/i])
    warns(result,pattern);
});

test('a rectangular tile supplies one lens across rolled, oblique and near-overhead views',()=>{
  // Project independently around a point five metres down the optical axis.
  function view(timeMs,dip,roll){
    const pixel=(x,z,y=0)=>{
      const v=z*Math.sin(dip)-y*Math.cos(dip);
      const scale=850/(5-z*Math.cos(dip)-y*Math.sin(dip));
      return {u:719.5+scale*(x*Math.cos(roll)+v*Math.sin(roll)),
        v:519.5+scale*(v*Math.cos(roll)-x*Math.sin(roll))};
    };
    return {timeMs,tile:[pixel(0,0),pixel(.95,0),pixel(.95,.5),pixel(0,.5)],
      marks:[{id:'A',...pixel(-1,-1)},{id:'B',...pixel(2,-1)},
        {id:'C',...pixel(2,1)},{id:'D',...pixel(-1,1)},
        {id:'H',...pixel(.6,.6),top:pixel(.6,.6,1)}]};
  }
  const input={schema:PHONE_ROOM_INPUT,source:{kind:'marks'},name:'Tilted phone',width:1440,height:1040,
    reference:{widthM:.95,depthM:.5},outline:['A','B','C','D'],
    frames:[view(0,1.52,.05),view(500,.5,-.2),view(1000,.64,.3)],
    checks:[{from:'A',to:'B',distanceM:3,toleranceM:.001}]};
  const result=solvePhoneRoom(input);
  assert.equal(result.cameras.length,3);
  assert.equal(result.areaM2,6);
  assert.equal(result.landmarks.find(l=>l.id==='H').heightM,1);
  assert.equal(result.checks[0].withinTolerance,true);
  assert.equal(dimension(result,'reference.depth').valueM,.5);
  warns(result,/2 of 3 tile views/);
  for(const camera of result.cameras){
    assert.equal(camera.focalSource,'estimated');
    near(camera.focalPx,850);near(camera.maxErrorPx,0);
  }
  const overhead={...input,frames:[view(0,1.52,.05),view(500,Math.PI/2,-.1)]};
  assert.throws(()=>solvePhoneRoom(overhead),/known focal length/);
  assert.equal(solvePhoneRoom({...overhead,focalPx:850}).areaM2,6);
  input.frames[0].tile.reverse();
  assert.throws(()=>solvePhoneRoom(input),/0 ms.*clockwise/);
});

test('held-out distance catches an incorrect reference despite a subpixel fit and never changes the solve',()=>{
  const r=samplePhoneRoom();
  r.reference.widthM=.66;
  const wrong=solvePhoneRoom(r);
  assert.ok(wrong.cameras.every(c=>c.maxErrorPx<1e-4));
  assert.deepEqual(wrong.checks,[{...r.checks[0],estimatedM:6.6,errorM:.6,withinTolerance:false}]);
  warns(wrong,/outside tolerance/);
  assert.ok(planningGate(wrong.world));
  delete r.checks;
  const unchecked=solvePhoneRoom(r);
  for(const field of ['room','dimensions','landmarks','cameras','world'])
    assert.deepEqual(unchecked[field],wrong[field]);
});

test('a check between the reference corners can repeat a scale mistake and requires a warning',()=>{
  const r=samplePhoneRoom();
  r.reference.widthM=.66;
  for(const f of r.frames)f.marks.push({id:'Left',...f.tile[0]},{id:'Right',...f.tile[1]});
  r.checks=[{from:'Left',to:'Right',distanceM:.66,toleranceM:.001}];
  const result=solvePhoneRoom(r);
  assert.equal(result.checks[0].withinTolerance,true);
  assert.equal(result.areaM2,30.492);
  warns(result,/repeats the reference tile/);
  // An independent span can share one endpoint with the original tile.
  r.checks[0].to='A';
  r.checks[0].distanceM=Math.hypot(2.75,2.75);
  const independent=solvePhoneRoom(r);
  assert.equal(independent.checks[0].withinTolerance,true);
  assert.doesNotMatch(independent.warnings.join('\n'),/repeats the reference tile/);
});

test('a nearby mismatched corner below the metric spread threshold cannot move the camera',()=>{
  for(const shift of [8,10]){
    const r=samplePhoneRoom();
    mark(r.frames[2],'C').u-=shift;
    const result=solvePhoneRoom(r),camera=result.cameras[2];
    assert.ok(result.landmarks.find(l=>l.id==='C').initialSpreadM<.08);
    near(camera.cameraToWorld[3],.36);
    near(camera.maxErrorPx,0);
    near(camera.maxMarkErrorPx,shift);
    assert.deepEqual(result.room,baseline.room);
    warns(result,/1250 ms.*disagreement/);
  }
});

test('subpixel noise yields nonzero spread and inconsistent observations stay visible after refinement',()=>{
  const r=samplePhoneRoom();
  for(const f of r.frames)for(const [i,m] of f.marks.entries()){
    m.u+=.25*Math.sin(m.v+i);
    m.v+=.25*Math.sin(m.u+i);
  }
  const noisy=solvePhoneRoom(r);
  near(noisy.areaM2,25.2,.05);
  assert.ok(noisy.cameras.every(c=>c.rmsePx>0&&c.maxErrorPx<1));
  assert.ok(dimension(noisy,'wall.0.length').spreadM>0);
  const moved=samplePhoneRoom();
  mark(moved.frames[2],'C').u-=22;
  mark(moved.frames[0],'T1').top.v-=35;
  const result=solvePhoneRoom(moved);
  assert.deepEqual(result.room,baseline.room);
  assert.ok(result.landmarks.find(l=>l.id==='C').initialSpreadM>.08);
  near(result.cameras[2].maxMarkErrorPx,22);
  warns(result,/floor label moved/);
  warns(result,/1250 ms.*disagreement/);
  warns(result,/height estimates disagree for cart.height/i);
});

test('verification recomputes geometry, provenance and flags from canonical inputs after a JSON round trip',()=>{
  const input=Object.fromEntries(Object.entries(sample).reverse());
  const snapshot=structuredClone(input);
  const report=JSON.parse(JSON.stringify(solvePhoneRoom(input)));
  assert.deepEqual(input,snapshot);
  const {reportSha256,...body}=report;
  assert.equal(body.sourceSha256,hash(input));
  assert.equal(reportSha256,hash(body));
  assert.equal(reportSha256,baseline.reportSha256);
  assert.deepEqual(verifyPhoneRoom(report,sample),{
    valid:true,recomputed:true,reportSha256,authenticatesAuthor:false,
  });
  assert.throws(()=>verifyPhoneRoom(report,{...sample,name:'Different room'}),/differs/);
  const edited={...body,physicalValidated:true,world:{...body.world,provenance:'observed'}};
  assert.throws(()=>verifyPhoneRoom({...edited,reportSha256:hash(edited)},sample),/differs/);
  report.cameras[0].cameraToWorld[7]+=.01;
  assert.throws(()=>verifyPhoneRoom(report,sample),/differs/);
  for(const pair of [[report,baseline],[baseline,report]])
    assert.throws(()=>comparePhoneRooms(...pair),/digest/);
});

test('revision deltas include additions, removals and a change in evidence with the same measured value',()=>{
  const r=samplePhoneRoom();
  r.objects[0].id='bench';
  r.heightM=2.75;
  r.thicknessM=.09;
  const updated=solvePhoneRoom(r);
  const changes=comparePhoneRooms(baseline,updated);
  const change=id=>changes.find(d=>d.id===id);
  assert.equal(change('cart.height').state,'removed');
  assert.equal(change('cart.height').to,null);
  assert.equal(change('bench.height').state,'added');
  assert.equal(change('bench.height').from,null);
  assert.equal(change('bench.height').deltaM,null);
  assert.equal(change('wall.0.length').state,'unchanged');
  assert.equal(change('wall.thickness').deltaM,-.03);
  assert.equal(change('room.height').state,'changed');
  assert.equal(change('room.height').deltaM,0);
  assert.equal(change('room.height').from.basis,'estimated');
  assert.equal(change('room.height').to.basis,'entered');
  assert.ok(comparePhoneRooms(updated,updated).every(d=>d.state==='unchanged'&&d.deltaM===0));
});

test('video inputs require both the original and per-frame digests and bind them to the report',()=>{
  const r=samplePhoneRoom();
  r.source={kind:'video'};
  assert.throws(()=>solvePhoneRoom(r),/video digest/);
  r.source.sha256='a'.repeat(64);
  assert.throws(()=>solvePhoneRoom(r),/frame digest/);
  r.frames.forEach(f=>{f.pixelsSha256=hash(f);});
  const report=solvePhoneRoom(r);
  assert.deepEqual(report.source,r.source);
  assert.equal(report.sourceSha256,hash(r));
  r.frames[3].pixelsSha256='b'.repeat(64);
  assert.throws(()=>verifyPhoneRoom(report,r),/differs/);
  r.frames[3].pixelsSha256='bad';
  assert.throws(()=>solvePhoneRoom(r),/frame digest/);
});

test('invalid fields, malformed samples and invalid view bounds fail before producing a report',()=>{
  for(const [change,reason] of [
    [r=>{r.world={mapReviewed:true};},/room fields/],
    [r=>{r.frames[0].tile[0].x=0;},/corner fields/],
    [r=>{r.frames[0].marks[0].top.y=1;},/top fields/],
    [r=>{r.objects[0].position=[];},/item fields/],
    [r=>{r.checks[0].withinTolerance=true;},/distance check fields/],
    [r=>{r.reference.toleranceM=.2;},/reference tolerance/],
    [r=>{r.width=960.5;},/frame dimensions/],
    [r=>{r.height=NaN;},/finite/],
    [r=>{r.colors={floor:'red'};},/hex colours/],
    [r=>{r.frames[1].timeMs=r.frames[0].timeMs;},/times/],
    [r=>{r.frames=Array(65).fill(r.frames[0]);},/marked views/],
    [r=>{r.frames[0].marks.push(r.frames[0].marks[0]);},/once per frame/],
    [r=>{r.frames[0].marks[0].u=r.width;},/horizontal pixel/],
    [r=>{r.frames[0].tile.reverse();},/250 ms.*clockwise/],
    [r=>{r.frames[0].tile[1].u+=50;},/250 ms.*reprojection/],
    [r=>{r.frames[0].marks[0].top.u+=50;},/250 ms.*above/],
    [r=>{r.frames[0].marks[0].v=0;},/250 ms.*horizon/],
    [r=>{r.outline[2]='missing';},/Mark floor point/],
    [r=>{r.outline.reverse();},/clockwise/],
    [r=>{r.objects[0].id=r.openings[0].id;},/unique item/],
    [r=>{r.openings[0].from='T1';},/jambs/],
    [r=>{r.openings[1].heightM=2;},/exceeds/],
    [r=>{r.openings.push({...r.openings[0],id:'second'});},/overlap/],
    [r=>{r.checks[0].to='A';},/different marked/],
  ])rejected(change,reason);
});

test('reject a self-touching floor and a footprint crossing a concavity even with all four corners inside',()=>{
  rejected(r=>{
    r.objects=[];r.openings=[];
    r.outline=['A','B','C','J1','D'];
  },/cross or touch/);
  const r=samplePhoneRoom();
  r.frames.length=1;
  r.openings=[];
  const notch=[[1.4,-2.5],[1.4,-1.1],[2,-1.1],[2,-2.5]];
  notch.forEach(([x,z],i)=>{
    r.frames[0].marks.push({id:'N'+i,...projectPhonePoint(baseline.cameras[0],{x,z})});
  });
  r.outline.splice(1,0,'N0','N1','N2','N3');
  assert.throws(()=>solvePhoneRoom(r),/cart crosses a wall/);
  r.objects=[];
  const valid=solvePhoneRoom(r);
  assert.equal(valid.world.floor.length,8);
  near(valid.areaM2,25.2-.6*1.4);
});
