import test from 'node:test';
import assert from 'node:assert/strict';
import { createRenderer } from '../../brainsnn-r3f-app/public/world/renderer.mjs';
import { createDriveWake, aimDriveCamera } from '../../brainsnn-r3f-app/src/world/room-renderer.js';

const THREE = await import(new URL('../../brainsnn-r3f-app/node_modules/three/build/three.module.js', import.meta.url));
const trail = Object.freeze([{x:1,z:3}, {x:1,z:3}, {x:2,z:3}].map(p => Object.freeze(p)));
const pose = Object.freeze({ x:2, z:3, heading:0, speed:1, turn:0, accel:0, cursor:.5, follow:true, trail });

test('the wake tapers behind the robot, brightens on braking and reuses its buffers', () => {
  const { mesh, update } = createDriveWake();
  update(pose, .2);
  assert.ok(mesh.visible);
  const { position, color } = mesh.geometry.attributes;
  assert.ok(position.array.every(Number.isFinite), 'stationary samples must not destabilize the normal');
  const columns = 1 + mesh.geometry.drawRange.count / (6 * (trail.length - 1));
  const last = columns * (trail.length - 1);
  const halfWidth = start => Math.abs(position.getZ(start) - pose.z);
  assert.ok(halfWidth(last) > halfWidth(0));
  assert.equal(position.getX(last), pose.x);
  assert.equal(color.getW(2), 0);
  assert.ok(color.getW(last + 2) > 0);
  const red = color.getX(last);
  update({ ...pose, accel:-1 }, .2);
  assert.equal(mesh.geometry.attributes.position, position);
  assert.equal(mesh.geometry.attributes.color, color);
  assert.ok(color.getX(last) > red);
  update({ ...pose, speed:0 }, .2);
  assert.equal(mesh.visible, false);
  update(pose, .2);
  update(null, .2);
  assert.equal(mesh.geometry.drawRange.count, 0);
  assert.equal(mesh.visible, false);
  mesh.geometry.dispose();
  mesh.material.dispose();
});

test('the chase camera stays behind the robot, widens at speed and banks into turns', () => {
  const camera = new THREE.PerspectiveCamera();
  aimDriveCamera(camera, { ...pose, speed:0, trail:[] }, .2, .75);
  const idleFov = camera.fov;
  aimDriveCamera(camera, pose, .2, .75);
  assert.ok(camera.fov > idleFov);
  assert.ok(camera.position.x < pose.x);
  assert.equal(camera.position.z, pose.z);
  const robot = new THREE.Vector3(pose.x,.15,pose.z).project(camera);
  assert.ok(Math.abs(robot.x) < .01 && robot.y < 0 && robot.y > -.8 && robot.z < 1);
  aimDriveCamera(camera, { ...pose, heading:Math.PI / 2, turn:1 }, .2, .75);
  assert.ok(camera.position.z < pose.z && camera.position.x < pose.x, 'the previous heading eases the turn');
  const side = new THREE.Vector3(1,0,0).applyQuaternion(camera.quaternion);
  assert.ok(side.y < 0 && side.y > -.05, 'modest clockwise bank');
});

test('the flat map follows the sampled pose, preserves top view and restores cursor and picking', t => {
  const cancel = globalThis.cancelAnimationFrame;
  globalThis.cancelAnimationFrame = () => {};
  t.after(() => {
    if (cancel) globalThis.cancelAnimationFrame = cancel;
    else delete globalThis.cancelAnimationFrame;
  });
  let dot;
  const ctx = new Proxy({ arc(x,y) { dot = { x, y }; } }, { get:(obj, key) => obj[key] ?? (() => {}) });
  const canvas = { getContext:() => ctx, getBoundingClientRect:() => ({left:0,top:0}),
    addEventListener(){}, removeEventListener(){} };
  const map = createRenderer(canvas, { fixed:{ width:640, height:420 } });
  const box = { id:'crate', name:'Crate', x:6, z:4, h:1, w:1, d:1 };
  map.setWorld({ width:10, depth:7, start:{x:1,z:3}, objects:[box] });
  map.setResult({ route:[trail[0], {x:4,z:3}] });
  map.setView({ yaw:.1, zoom:1.2 });
  const original = map.getView(), target = map.screenPoint(6.5,.5,4.5);
  map.setMode('top');
  const top = map.screenPoint(pose.x,.18,pose.z);
  map.setMotion(pose);
  assert.deepEqual(dot, top);
  map.setMode('iso');
  map.setCursor(1);
  assert.equal(dot.x, 320);
  assert.deepEqual(dot, map.screenPoint(pose.x,.18,pose.z));
  assert.ok(map.screenPoint(pose.x+1,.18,pose.z).y < dot.y);
  map.setMotion(null);
  assert.deepEqual(map.getView(), original);
  assert.deepEqual(dot, map.screenPoint(4,.18,3));
  assert.deepEqual(map.screenPoint(6.5,.5,4.5), target);
  assert.equal(map.pick(target.x,target.y), 'crate');
  map.destroy();
});
