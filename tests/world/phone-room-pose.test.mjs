import test from 'node:test';
import assert from 'node:assert/strict';
import {
  solvePhonePose, projectPhonePoint, phoneFloorPoint, phoneHeight,
} from '../../brainsnn-r3f-app/public/world/phone-room-pose.mjs';

function near(actual,expected,tolerance=1e-8) {
  assert.ok(Math.abs(actual-expected)<=tolerance,`${actual} differs from ${expected} by more than ${tolerance}`);
}

// Generate optical coordinates independently using camera pan, tilt and roll.
// In Blender the camera instead looks along local -Z with local +Y up.
function scene({width=1280,height=800,focalPx=920,yaw=.37,dip=.54,roll=.12,
  range=4,x0=0,z0=0,w=.85,d=.55,controls=[]}={}) {
  const s=Math.sin, c=Math.cos;
  const forward=[s(yaw)*c(dip),-s(dip),-c(yaw)*c(dip)];
  const across=[c(yaw),0,s(yaw)], vertical=[-s(yaw)*s(dip),-c(dip),c(yaw)*s(dip)];
  const right=across.map((a,i)=>c(roll)*a+s(roll)*vertical[i]);
  const down=across.map((a,i)=>-s(roll)*a+c(roll)*vertical[i]);
  const centre=[x0+w/2,0,z0+d/2].map((a,i)=>a-range*forward[i]);
  const cameraToWorld=[0,1,2].flatMap(i=>[right[i],down[i],forward[i],centre[i]]).concat(0,0,0,1);
  function pixel(x,z,y=0) {
    const relative=[x,y,z].map((n,i)=>n-centre[i]);
    const along=basis=>basis.reduce((total,n,i)=>total+n*relative[i],0);
    return {u:(width-1)/2+focalPx*along(right)/along(forward),
      v:(height-1)/2+focalPx*along(down)/along(forward)};
  }
  const points=[[0,0],[w,0],[w,d],[0,d],...controls].map(([x,z])=>({
    x:x+x0,z:z+z0,...pixel(x+x0,z+z0),
  }));
  return {input:{width,height,focalPx,points},cameraToWorld,pixel};
}

test('recover metric extrinsics, project, intersect the floor and estimate vertical extents from oblique views',()=>{
  for (const params of [{},{width:900,height:1400,yaw:-.62,dip:.87,roll:-.25},
    {width:1601,height:1081,x0:91,z0:-103,yaw:2.2,dip:.35,roll:.07,range:5.2}]) {
    const {input,cameraToWorld,pixel}=scene(params);
    const pose=solvePhonePose(input);
    assert.equal(pose.focalSource,'supplied');
    assert.equal(pose.focalPx,input.focalPx);
    assert.equal(pose.cameraToWorld.length,16);
    cameraToWorld.forEach((n,i)=>near(pose.cameraToWorld[i],n));
    near(pose.cameraHeightM,cameraToWorld[7]);
    near(pose.rmsePx,0);
    near(pose.maxErrorPx,0);
    const x=(params.x0||0)+.37,z=(params.z0||0)-.31,y=1.23;
    const foot=phoneFloorPoint(pose,pixel(x,z));
    near(foot.x,x);
    near(foot.z,z);
    const expected=pixel(x,z,y), projected=projectPhonePoint(pose,{x,y,z});
    near(projected.u,expected.u);
    near(projected.v,expected.v);
    const vertical=phoneHeight(pose,foot,expected);
    near(vertical.heightM,y);
    near(vertical.errorPx,0);
  }
});

test('infer focal length from a rectangle only when perspective constrains the lens',()=>{
  for (const yaw of [0,.32,-.8,Math.PI/4]) {
    const {input,cameraToWorld}=scene({yaw});
    const pose=solvePhonePose({...input,focalPx:null});
    assert.equal(pose.focalSource,'estimated');
    near(pose.focalPx,input.focalPx);
    cameraToWorld.forEach((n,i)=>near(pose.cameraToWorld[i],n));
  }
  for (const dip of [Math.PI/2,Math.PI/2-.01]) {
    const {input}=scene({dip});
    assert.throws(()=>solvePhonePose({...input,focalPx:undefined}),/focal length/);
    near(solvePhonePose(input).cameraHeightM,4*Math.sin(dip));
  }
});

test('uniform errors in reference size scale all distances without increasing pixel error',()=>{
  const {input,pixel}=scene();
  const scale=1.25;
  const pose=solvePhonePose({...input,points:input.points.map(p=>({...p,x:p.x*scale,z:p.z*scale}))});
  const foot=phoneFloorPoint(pose,pixel(.3,.2));
  near(foot.x,.3*scale);
  near(foot.z,.2*scale);
  near(phoneHeight(pose,foot,pixel(.3,.2,1.1)).heightM,1.1*scale);
  near(pose.rmsePx,0);
});

test('noisy extra controls participate in reprojection residuals and constrain a separate check point',()=>{
  const controls=[[-.4,-.6],[1.3,-.5],[-.3,1],[1.5,.8],[.2,1.4]];
  const {input,pixel}=scene({controls});
  input.points.forEach((p,i)=>{p.u+=.8*Math.sin(i*1.39);p.v+=.65*Math.cos(i*1.8);});
  const snapshot=structuredClone(input);
  const pose=solvePhonePose(input);
  assert.deepEqual(input,snapshot);
  assert.deepEqual(pose,solvePhonePose(snapshot));
  assert.ok(pose.rmsePx>.1 && pose.rmsePx<1);
  const errors=input.points.map(p=>{
    const image=projectPhonePoint(pose,p);
    return Math.hypot(image.u-p.u,image.v-p.v);
  });
  assert.equal(pose.errorsPx.length,errors.length);
  errors.forEach((e,i)=>near(pose.errorsPx[i],e));
  near(pose.maxErrorPx,Math.max(...errors));
  near(pose.rmsePx,Math.hypot(...errors)/Math.sqrt(errors.length));
  const check=phoneFloorPoint(pose,pixel(.85,.84));
  near(check.x,.85,.01);
  near(check.z,.84,.01);
  const bad=structuredClone(input);
  bad.points.at(-1).u+=100;
  assert.throws(()=>solvePhonePose(bad),/error|camera|transform/);
});

test('mark competing planar orientations when both explain a distant reference',()=>{
  const {input}=scene({range:15,dip:1.2,w:.6,d:.6,yaw:0,roll:0});
  const pose=solvePhonePose(input);
  assert.ok(pose.ambiguityDeg>20 && pose.ambiguityDeg<90);
  near(pose.rmsePx,0);
});

test('reject crossed, reflected, grazing, too small, duplicate and out-of-frame controls',()=>{
  const {input}=scene();
  const [a,b,c,d]=input.points;
  const swap=(p,q)=>({...p,u:q.u,v:q.v});
  for(const points of [[a,swap(b,c),swap(c,b),d],[a,swap(b,d),c,swap(d,b)],
    [a,b,c,d,a],[a,b,c],[],[a,b,c,{...d,u:-1}],[a,b,c,{...d,v:NaN}],
    [a,b,c,{...d,x:'1'}],Array(129).fill(a),[a,b,,d]]) {
    assert.throws(()=>solvePhonePose({...input,points}));
  }
  for (const args of [{width:0},{height:8.5},{width:16385},{focalPx:-1},{focalPx:Infinity},{focalPx:'920'}])
    assert.throws(()=>solvePhonePose({...input,...args}));
  assert.throws(()=>solvePhonePose(scene({w:.02,d:.02,range:6}).input),/Move closer/);
  assert.throws(()=>solvePhonePose(scene({dip:0}).input),/grazing/);
});

test('reject points behind the lens, near-horizon ground, invalid rotations and degenerate verticals',()=>{
  const {input,pixel}=scene({yaw:0,dip:.2,roll:0});
  const pose=solvePhonePose(input);
  assert.throws(()=>projectPhonePoint(pose,{x:0,y:0,z:12}),/front/);
  assert.throws(()=>phoneFloorPoint(pose,{u:640,v:0}),/horizon/);
  assert.throws(()=>phoneFloorPoint(pose,{u:640,v:800}),/pixel/);
  assert.throws(()=>phoneHeight(pose,{x:.1,z:.1},pixel(.1,.1,-.2)),/above/);
  assert.ok(projectPhonePoint(pose,{x:30,z:1}).u>input.width);
  const shifted=pixel(.425,.5,.5);
  shifted.u+=12;
  const result=phoneHeight(pose,{x:.425,z:.5},shifted);
  near(result.errorPx,12);
  near(result.heightM,.5);
  const overhead=solvePhonePose(scene({dip:Math.PI/2}).input);
  assert.throws(()=>phoneHeight(overhead,{x:.425,z:.275},{u:640,v:400}),/vertical/);
  const invalid=structuredClone(pose);
  invalid.cameraToWorld[0]*=-1;
  assert.throws(()=>phoneFloorPoint(invalid,{u:640,v:410}),/handedness/);
});
