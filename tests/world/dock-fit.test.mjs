import test from 'node:test';
import assert from 'node:assert/strict';
import {calibrate, fitPose, project, transformPoint} from '../../brainsnn-r3f-app/public/world/dock-fit.mjs';

// Independent synthetic camera at (0,-8,6), aimed at the origin (960 px focal length).
function pixel([x,y,z]) {
  const d=10+0.8*y-0.6*z;
  return [640+960*x/d, 360-960*(0.6*y+0.8*z)/d];
}
const surveyed = [[-3,-2,0],[2,-2,0],[3,2,0],[-3,2,0],[0,-2,2],[-1,2,2],[2,0,1],[-3,0,1]];
const controls = surveyed.map(point => [...point,...pixel(point)]);
const model = [[-.6,-.4,0],[.6,-.4,0],[.6,.4,0],[-.6,.4,0],[-.6,-.4,.4],[.6,-.4,.4],[.6,.4,.4]];
const close = (a,b,tolerance=1e-7) => assert.ok(Math.abs(a-b)<tolerance, `${a} ≠ ${b} ±${tolerance}`);
const landmarks = (pose, points=model) => points.map(point => [...pixel(transformPoint(pose,point)),.95]);

test('six surveyed controls recover unseen pixels with a large metric origin offset', () => {
  const offset = ([x,y,z,...extra]) => [x+250000,y-80000,z,...extra];
  const {matrix,rmsPx,centre} = calibrate(controls.slice(0,6).map(offset));
  assert.ok(rmsPx < 1e-6);
  close(centre[0],250000); close(centre[1],-80008); close(centre[2],6);
  const point = [1.23,-1.1,.7];
  const [u,v] = project(matrix,offset(point));
  close(u,pixel(point)[0]); close(v,pixel(point)[1]);
  assert.equal(project(matrix,offset([1,-10,7])),null);
  const [x,y,z] = transformPoint({x:3,y:4,z:1,yaw:Math.PI/2},[1,2,3]);
  close(x,1); close(y,5); close(z,4);
});

test('invalid, planar, collapsed, affine and mixed-depth camera registrations fail', () => {
  assert.throws(() => calibrate(controls.slice(0,5)),/control points/);
  assert.throws(() => calibrate([...controls,[1,2,3,4,Infinity]]),/control points/);
  assert.throws(() => calibrate(controls.map(([x,y,,u,v]) => [x,y,0,u,v])),/heights/);
  assert.throws(() => calibrate(surveyed.map(p => [...p,100,100])),/heights/);
  assert.throws(() => calibrate(surveyed.map(([x,y,z]) => [x,y,z,100*x,100*(y-z)])),/heights/);
  const behind = [1,-10,7];
  assert.throws(() => calibrate([...controls,[...behind,...pixel(behind)]]),/heights/);
});

test('ground-constrained fit rejects a displaced corner, low scores and occlusions', () => {
  const {matrix} = calibrate(controls);
  const pose = {x:1.1,y:-.8,z:0,yaw:-3.13};
  const keypoints = landmarks(pose);
  keypoints[0] = [500,640,1];
  keypoints[1] = null;
  keypoints[6][2] = .15;
  const fit = fitPose(matrix,model,keypoints);
  assert.deepEqual(fit.inliers,[2,3,4,5]);
  for (const name of ['x','y','z','yaw']) close(fit[name],pose[name]);
  assert.ok(fit.rmsPx < 1e-6);
});

test('pallet pose includes lift with noisy pixels, missing corners and an outlier', () => {
  const {matrix} = calibrate(controls);
  const pose = {x:-1.3,y:-.2,z:.8,yaw:1.8};
  const points = landmarks(pose).map(([u,v,s],i) => [u+Math.cos(i)*1.5,v+Math.sin(i)*1.5,s]);
  points[1] = [500,640,.9];
  points[2] = null;
  const fit = fitPose(matrix,model,points,{lift:true});
  assert.deepEqual(fit.inliers,[0,3,4,5,6]);
  assert.ok(fit.rmsPx < 1.3);
  for (const name of ['x','y','z']) close(fit[name],pose[name],.06);
  close(fit.yaw,pose.yaw,.02);
  const low = fitPose(matrix,model,landmarks({...pose,z:-.01}),{lift:true});
  assert.equal(low.z,0);
});

test('insufficient coverage, ambiguous geometry and malformed observations produce no pose', () => {
  const {matrix} = calibrate(controls);
  const pose = {x:0,y:0,z:0,yaw:0};
  const points = landmarks(pose);
  const line = [[0,0,0],[1,0,0],[2,0,0]];
  assert.equal(fitPose(matrix,line,landmarks(pose,line)),null);
  const flat = model.slice(0,4);
  assert.equal(fitPose(matrix,flat,flat.map(() => [640,-359,1])),null);
  assert.equal(fitPose(matrix,model,points.map((p,i) => i<2 ? p : null)),null);
  assert.equal(fitPose(matrix,model,points.map((p,i) => i<3 ? p : [10,10,1])),null);
  assert.equal(fitPose(matrix,model,points.slice(1)),null);
  assert.equal(fitPose(matrix,model,points,{thresholdPx:NaN}),null);
  assert.equal(fitPose(Array(12).fill(0),model,points),null);
  points[0][0] = Infinity;
  assert.equal(fitPose(matrix,model,points),null);
});

test('paired 15 and 7 landmark trajectories recover motion across yaw wrap with no prior', () => {
  const {matrix} = calibrate(controls);
  const truck = [...model,...model.map(([x,y,z]) => [1.5*x,y,z+1]),[0,1,2]];
  for (let i=0; i<24; i++) {
    const yaw = i*Math.PI/12;
    for (const lift of [true,false]) {
      const shape = lift ? model : truck;
      const pose = {x:1.3*Math.cos(yaw),y:1.8*Math.sin(yaw),z:lift ? .7*(Math.sin(yaw)+1) : 0,yaw};
      const points = landmarks(pose,shape).map(([u,v,s],j) =>
        [u+Math.cos(j+i)*1.5,v+Math.sin(j+i)*1.5,s]);
      points[1] = [500,640,.9];
      points[2] = null;
      const fit = fitPose(matrix,shape,points,{lift});
      assert.ok(fit);
      assert.ok(Math.hypot(fit.x-pose.x,fit.y-pose.y,fit.z-pose.z) < .2);
      close(Math.cos(fit.yaw),Math.cos(yaw),.05);
      close(Math.sin(fit.yaw),Math.sin(yaw),.05);
    }
  }
});
