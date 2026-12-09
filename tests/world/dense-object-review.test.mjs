import test from 'node:test';
import assert from 'node:assert/strict';
import {authoredFrame,filtered,size,validateEvidence} from '../../brainsnn-r3f-app/public/world/dense-object-review.mjs';
const f={width:100,height:100,frameId:'f',imageSha256:'a'.repeat(64),geometryVerified:false,metricVerified:false,dispatchAllowed:false,calls:[{id:0,box:[0,0,100,100],pixels:10000}],inputPixels:10000,inferenceBudget:{calls:1,pixels:10000},instances:[{id:'1',label:'marker',score:.9,box:[1,1,3,3],area:4,runs:[[0,4]],sourceCall:0,supportingCalls:[0],partial:false,ambiguousLabels:[]}]};
const r={schema:'brainsnn.dense-object-evidence.v1',origin:'registered-camera',ledgerSha256:'b'.repeat(64),geometryVerified:false,metricVerified:false,dispatchAllowed:false,frames:[f]};
test('authored dense example has 441 tiny proposals',()=>{assert.equal(filtered(authoredFrame(),'tiny',.5,false).length,441)});
test('only exact bounded review evidence accepted',()=>{assert.equal(validateEvidence(r),r);const x=structuredClone(r);x.frames[0].instances[0].runs=[[0,5]];assert.throws(()=>validateEvidence(x),/outside/);const y=structuredClone(r);y.frames[0].instances[0].sourceCall=1;assert.throws(()=>validateEvidence(y),/crop/);assert.throws(()=>validateEvidence({...r,dispatchAllowed:true}));});
