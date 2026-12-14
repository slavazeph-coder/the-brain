import test from 'node:test';
import assert from 'node:assert/strict';
import {demoRoom, drawRoom} from '../../brainsnn-r3f-app/public/world/field-ar-room.mjs';
import {anchorCorners, checkPoint, projectPoint, solvePose} from '../../brainsnn-r3f-app/public/world/field-ar-pose.mjs';
import {acceptReroute, checkCoordination, proposeReroute} from '../../brainsnn-r3f-app/public/world/trade-coordination.mjs';

test('authored duct actually crosses the fire line and reroutes through the existing planner', async () => {
  const {model,routeId,layers} = await demoRoom();
  assert.equal(model.source.kind,'authored');
  const original = structuredClone(model);
  const {issues} = checkCoordination(model);
  assert.equal(issues.length,1);
  assert.equal(issues[0].kind,'hard-clash');
  assert.equal(issues[0].routeId,routeId);
  assert.equal(model.routes.find(r => r.id === issues[0].otherId).trade,'fire');
  const preview = acceptReroute(model,proposeReroute(model,routeId));
  assert.deepEqual(checkCoordination(preview).issues,[]);
  assert.deepEqual(original,model);
  assert.deepEqual((await demoRoom()).model,model);
  const partition = model.obstacles.find(o => o.id === 'partition');
  assert.deepEqual(layers.map(layer => layer.pattern),['board','stud','insulation','board']);
  for (const layer of layers) {
    assert.ok(layer.min.every((v,i) => v >= partition.min[i] && v < layer.max[i]));
    assert.ok(layer.max.every((v,i) => v <= partition.max[i]));
  }
});

// Record the actual paths passed to the canvas, independent of the pose solver.
function capture(width,height) {
  const shapes = [];
  let path;
  return {
    canvas: {width,height}, shapes,
    save(){}, restore(){}, fillRect(){}, stroke(){}, closePath(){},
    beginPath(){ path=[]; },
    lineTo(x,y){ path.push([x,y]); },
    fill(){ shapes.push(path); },
    createLinearGradient(){ return {addColorStop(){}}; },
  };
}
const near = (a,b) => Math.hypot(a[0]-b[0],a[1]-b[1]) < 1e-6;

test('painted marker and separate window corner align throughout desktop and phone views', async () => {
  const room = await demoRoom();
  for (const [width,height] of [[1100,688],[780,585]]) {
    const views = new Set();
    for (const phase of [0,.25,.5,.75,1]) {
      const ctx = capture(width,height);
      const {pose,camera} = drawRoom(ctx,room,phase);
      const project = point => projectPoint(point,pose,camera);
      const corners = anchorCorners(room.anchor).map(project);
      const target = ctx.shapes.find(path => path.length === 4 && corners.every(c => path.some(v => near(c,v))));
      assert.ok(target, 'all four target corners must be painted in the same polygon');
      const measured = corners.map(c => target.find(v => near(c,v)));
      const windowCorner = ctx.shapes.flat().find(v => near(project(room.checkPoint),v));
      assert.ok(windowCorner,'check point must exist in the rendering');
      const solved = solvePose(measured,camera,room.anchor);
      const residual = checkPoint(room.checkPoint,windowCorner,solved,camera);
      assert.ok(residual.errorPx < 1e-5);
      const offset = [windowCorner[0]+12,windowCorner[1]];
      assert.ok(checkPoint(room.checkPoint,offset,solved,camera).errorPx > 11.99);
      views.add(JSON.stringify(windowCorner));
      const [x,y] = project(checkCoordination(room.model).issues[0].point);
      assert.ok(x>0 && x<width && y>0 && y<height);
    }
    assert.equal(views.size,5,'the camera must move relative to the wall');
  }
});
