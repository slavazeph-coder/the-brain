import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { checkTourFiles } from '../../brainsnn-r3f-app/public/world/camera-tour-review.mjs';
import { createCameraPath, cameraPathReceipt, createCameraPathPlayback } from '../../brainsnn-r3f-app/public/world/camera-path.mjs';

const blob = text => new Blob([text]);
const json = value => blob(JSON.stringify(value));
const hash = text => createHash('sha256').update(text).digest('hex');
const view = {eye:[3,2,4], target:[0,0,0], fov:55};
function example(labelled = true) {
  const path = createCameraPath({
    source:{name:'room.ply',bytes:4,sha256:hash('room')},
    keyframes:[{time:0,...view,...(labelled ? {shot:{name:'Room'}} : {})},{time:3,...view}],
  });
  const receipt = cameraPathReceipt(path);
  receipt.video = {bytes:5,sha256:hash('video')};
  receipt.recording = {method:'local-appearance-canvas',bytes:5,requestedPathSeconds:3};
  if (labelled) receipt.recording.shotCues = [createCameraPathPlayback(path).shotAt(0)];
  return receipt;
}
test('local review binds original bytes and supports older receipts with no labelled shots', async () => {
  const labelled = await checkTourFiles(json(example()),blob('video'),blob('room'));
  assert.equal(labelled.assetChecked,true);
  assert.equal(labelled.shots[0].name,'Room');
  const old = await checkTourFiles(json(example(false)),blob('video'));
  assert.equal(old.assetChecked,false);
  assert.equal(old.shots.length,0);
});
test('local review rejects substituted media of the same size and inconsistent cue claims', async () => {
  const receipt = example();
  await assert.rejects(checkTourFiles(json(receipt),blob('other')),/Video differs/);
  await assert.rejects(checkTourFiles(json(receipt),blob('video'),blob('twin')),/asset differs/);
  receipt.recording.shotCues[0] = {...receipt.recording.shotCues[0],name:'altered'};
  await assert.rejects(checkTourFiles(json(receipt),blob('video')),/cues differ/);
});

test('review recalculates recorded refill decisions before accepting video cues', async () => {
  const receipt = example();
  const frame = receipt.keyframes[0];
  frame.shot.refill = {
    schema:'brainsnn-refill-run/v1', origin:'recorded', site:'Test bench', referenceId:'Fixture', targetBay:'Dock A', atMs:72000,
    references:{fillMin:90, fillMax:130, referenceTempC:22, tempToleranceC:1, vocMaxDelta:25},
    observations:[{id:'load', instrument:'switch', calibration:'Fixture', sense:'touch', source:'dock', bay:'Dock A', atMs:71800, value:{seated:false}}],
  };
  const path = {...receipt, kind:'brainsnn-appearance-camera-path'};
  receipt.recording.shotCues = [createCameraPathPlayback(path).shotAt(0)];
  const result = await checkTourFiles(json(receipt), blob('video'));
  assert.equal(result.shots[0].refill.status, 'retry');
  frame.shot.refill.observations[0].value.seated = true;
  await assert.rejects(checkTourFiles(json(receipt), blob('video')), /cues differ/);
});
