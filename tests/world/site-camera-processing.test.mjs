import test from 'node:test';
import assert from 'node:assert/strict';
import { cameraRequest, verifyReturnedCapture } from '../../brainsnn-r3f-app/public/world/site-camera-processing.mjs';

const input = {cameraId:'north', viewId:'gate-1', visitId:'first', captureStartUtc:'2026-12-01T09:10:11Z', intervalSeconds:2, maxFrames:50};

test('private worker request preserves the operator clock and rejects normalized invalid dates', () => {
  assert.equal(cameraRequest(input).captureStartUtc, '2026-12-01T09:10:11.000Z');
  assert.equal(cameraRequest({...input, captureStartUtc:'2026-12-01T09:10:11.231Z'}).captureStartUtc, '2026-12-01T09:10:11.231Z');
  for (const bad of [{viewId:'../other'}, {captureStartUtc:'2026-02-30T00:00:00Z'},
    {captureStartUtc:'2026-12-01T09:10:11'}, {maxFrames:129}, {intervalSeconds:0}]) {
    assert.throws(() => cameraRequest({...input,...bad}));
  }
});

test('a private download must match the submitted source, clock, visit, view and media kind', () => {
  const request = cameraRequest(input);
  const hash = 'a'.repeat(64);
  const report = {schema:'brainsnn.site-camera-observations.v1',cameraId:'north',viewId:'gate-1',visitId:'first',
    source:{sha256:hash,kind:'video',captureStartUtc:request.captureStartUtc},
    sampling:{intervalSeconds:2,maxFrames:50},model:{id:'MirilAI/WALDO41-YOLOv26'},frames:[{}]};
  assert.doesNotThrow(() => verifyReturnedCapture(report,request,hash,'video'));
  for (const change of [{source:{...report.source,sha256:'b'.repeat(64)}},{source:{...report.source,kind:'image'}},
    {source:{...report.source,captureStartUtc:'2026-12-02T09:10:11.000Z'}},{visitId:'another'},
    {viewId:'other'},{sampling:{intervalSeconds:1,maxFrames:50}},{sampling:{intervalSeconds:2,maxFrames:3}},
    {sampling:undefined},{model:{id:'authored-fixture'}},{frames:[]},{frames:new Array(51).fill({})}]) {
    assert.throws(() => verifyReturnedCapture({...report,...change}, request,hash,'video'));
  }
});
