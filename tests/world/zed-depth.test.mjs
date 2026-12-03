import assert from 'node:assert/strict';
import test from 'node:test';
import {
  authoredZedDepthSequence, depthRange, depthReviewSummary, exportDepthFramePLY,
  parseDepthSequence, probeDepth, reviewZedDepthFrame, validateDepthSequence,
} from '../../brainsnn-r3f-app/public/world/depth-sequence.mjs';

function sensorFrame() {
  return {
    schema: 'brainsnn.depth-sequence.v1', engine: 'zed-sdk-depth',
    source: {kind:'sensor-frame',name:'row.npz',sha256:'8'.repeat(64)},
    model: {repo:'StereoLabs ZED SDK',license:'External SDK terms',variant:'NEURAL_MAX'},
    units:'m',coordinateFrame:'camera-x-right-y-down-z-forward',depthConvention:'camera-z',
    scale:{basis:'sensor-reported',verified:false},registration:{available:false},
    temporal:{mode:'external-sensor-frame'},provenance:{inferenceExecuted:false},
    zed:{calibration:'sdk-rectified-left',captureOrigin:'recorded',originalUnits:'mm',samplingStride:2},
    frames:[{index:0,timeSeconds:null,timestampBasis:'not-available',
      width:3,height:2,inputWidth:5,inputHeight:4,camera:{fx:2,fy:4,cx:0,cy:0},
      depth:[2,4,6,8,null,1],zedConfidence:[12,50,88,null,1,100]}],
  };
}

test('ZED confidence keeps scores at or below the cutoff and separates unavailable data', () => {
  const sequence=validateDepthSequence(sensorFrame()), original=sequence.frames[0];
  const review=reviewZedDepthFrame(original,50);
  assert.deepEqual(review.stats,{unavailableDepth:1,unavailableConfidence:1,aboveThreshold:2,visible:2});
  assert.deepEqual(review.frame.depth,[2,4,null,null,null,null]);
  assert.deepEqual(original.depth,[2,4,6,8,null,1]);
  assert.equal(probeDepth(review.frame,2,0),null);
  assert.deepEqual(probeDepth(review.frame,1,0).position,[2,0,4]);
  assert.equal(reviewZedDepthFrame(original,100).stats.visible,4);
  assert.throws(()=>reviewZedDepthFrame(original,101),/confidence score/);
});

test('ZED imports fail closed when timing, scale, confidence or calibration is unbound', () => {
  for(const mutate of [
    value=>{value.source.sha256=null;},value=>{value.source.kind='image';},
    value=>{value.zed.originalUnits='ft';},value=>{value.zed.captureOrigin='measured';},
    value=>{value.zed.samplingStride=1;},value=>{value.zed.calibration='uncalibrated';},
    value=>{value.provenance.inferenceExecuted=true;},value=>{value.frames[0].timeSeconds=12;},
    value=>{value.frames[0].zedConfidence[3]=101;},value=>{value.frames[0].zedConfidence.pop();},
    value=>{value.scale.verified=true;},value=>{value.temporal.mode='joint-video';},
  ]){
    const value=sensorFrame();mutate(value);assert.throws(()=>validateDepthSequence(value));
  }
});

test('ZED review exports retain exact declared provenance and masked geometry', () => {
  const value=parseDepthSequence(new TextEncoder().encode(JSON.stringify(sensorFrame())));
  const {frame}=reviewZedDepthFrame(value.frames[0],50);
  const summary=depthReviewSummary(value,{artifactSha256:'a'.repeat(64),zedConfidenceMax:50});
  assert.equal(summary.zed.sampleCounts.visible,2);
  assert.equal(summary.zed.originalUnits,'mm');
  assert.equal(summary.zed.maxConfidence,50);
  assert.equal(summary.sourceIdentity,'producer-declared');
  assert.equal(summary.measured,false);
  assert.equal(summary.collisionReady,false);
  const ply=exportDepthFramePLY(frame,depthRange(value),{sourceSha256:value.source.sha256,zedConfidenceMax:50});
  assert.match(ply,/zed_confidence_max 50/);
  assert.match(ply,/element vertex 2/);
  assert.match(ply,/source_sha256 8{64}/);
  assert.equal(value.frames[0].depth[2],6);
});

test('ZED confidence example stays authored and includes deliberate low confidence and holes', () => {
  const value=authoredZedDepthSequence(),result=reviewZedDepthFrame(value.frames[0],35);
  assert.equal(value.source.sha256,null);
  assert.equal(value.zed.captureOrigin,'authored');
  assert.equal(value.provenance.inferenceExecuted,false);
  for(const count of Object.values(result.stats))assert.ok(count>0);
});
