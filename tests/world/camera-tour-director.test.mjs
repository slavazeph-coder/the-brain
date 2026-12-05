import test from 'node:test';
import assert from 'node:assert/strict';
import {createDirectedShot, draftInspectionShots} from '../../brainsnn-r3f-app/public/world/camera-tour-director.mjs';
import {createCameraPath} from '../../brainsnn-r3f-app/public/world/camera-path.mjs';

const source = {name:'fixture.ply', bytes:31, sha256:'a'.repeat(64)};
const view = {eye:[3, 7, 5], target:[1, 4, -2], fov:48};
const distance = pose => Math.hypot(...pose.eye.map((n, i) => n - pose.target[i]));

test('draft uses the selected subject, closes in and holds the last pose', () => {
  const frames = createCameraPath({source, keyframes:draftInspectionShots(view, 2)}).keyframes;
  assert.deepEqual(frames.map(f => f.time), [0,2,4,6]);
  assert.deepEqual(frames[0].eye, view.eye);
  assert.deepEqual(frames[2].eye, frames[3].eye);
  assert.ok(distance(frames[0]) > distance(frames[1]));
  assert.ok(distance(frames[1]) > distance(frames[2]));
  for (const frame of frames) {
    assert.deepEqual(frame.target, view.target);
    assert.equal(frame.fov, view.fov);
  }
  assert.deepEqual(frames.map(f => f.shot.name), ['Overview','Approach','Inspection detail','End hold']);
});

test('geometry follows scale and translation, including a camera looking straight down', () => {
  const top = {eye:[2, 8, 1], target:[2, 1, 1], fov:42};
  const scaled = {
    eye:top.eye.map(n => 4*n+20),
    target:top.target.map(n => 4*n+20),
    fov:top.fov,
  };
  const first = draftInspectionShots(top, 15);
  const second = draftInspectionShots(scaled, 15);
  assert.equal(createCameraPath({source, keyframes:second}).duration, 45);
  for (const [i, stop] of second.entries()) {
    for (const [j, n] of stop.eye.entries()) assert.ok(Math.abs(n-(4*first[i].eye[j]+20)) < 1e-10);
  }
  assert.throws(() => createDirectedShot(top, 'invalid'));
  assert.throws(() => draftInspectionShots(top, 16));
});
