import test from 'node:test';
import assert from 'node:assert/strict';
import { compileShotScript } from '../../brainsnn-r3f-app/public/world/camera-tour-script.mjs';
import { createDirectedShot } from '../../brainsnn-r3f-app/public/world/camera-tour-director.mjs';
import { createCameraPath, createCameraPathPlayback } from '../../brainsnn-r3f-app/public/world/camera-path.mjs';

const view = { eye:[1, 2, 6], target:[0, 1, 0], fov:50 };
const source = {name:'room.ply', bytes:12, sha256:'b'.repeat(64)};
test('a shot list runs on the viewer timeline and keeps holds stationary for their full duration', () => {
  const frames = compileShotScript('Wide 2s | Room\nApproach 2s | Door\nHold 1s | Inspect\nDetail 3s | Cart', view);
  const path = createCameraPath({source, keyframes:frames});
  const playback = createCameraPathPlayback(path);
  assert.deepEqual(frames.map(frame => frame.time), [0, 2, 4, 5, 8]);
  assert.equal(playback.shotAt(4.5).name, 'Inspect');
  assert.deepEqual(playback.sample(4).eye, playback.sample(4.75).eye);
  assert.deepEqual(playback.sample(8).eye, createDirectedShot(view,'detail').eye);
  assert.equal(playback.shotAt(7.99).name, 'Cart');
  assert.equal(compileShotScript('hold',view,1).length,2);
});
test('shot list gives a line number for an unknown move and rejects excessive timing before rendering', () => {
  for (const value of ['Wide 0s', 'Detail 15.1s','Pan left','Wide | ' + 'x'.repeat(73)]) {
    assert.throws(() => compileShotScript('Wide\n' + value,view), /Line 2/);
  }
  assert.throws(() => compileShotScript('Hold 15s\n'.repeat(5),view), /60 seconds/);
  assert.throws(() => compileShotScript('Hold 1s\n'.repeat(32),view), /31 shots/);
});
