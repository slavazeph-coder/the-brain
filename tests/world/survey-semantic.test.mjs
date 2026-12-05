import assert from 'node:assert/strict';
import test from 'node:test';
import {bimHash} from '../../brainsnn-r3f-app/public/world/bim-workbench.mjs';
import {validateInstances,semanticReview,validateDecisions,readSemanticFile,semanticArchive,maskPixels,readSemanticMasks} from '../../brainsnn-r3f-app/public/world/survey-semantic.mjs';

const hash='a'.repeat(64), other='b'.repeat(64);
const pts=[[0,0,0],[2,0,0],[1,3,0],[4,4,4]].map(p=>[...p,120,210,200]);
const source={sourceSha256:hash,pointsSha256:hash,pointCount:4,ledgerSha256:hash,sourceArtifactSha256:hash,units:'m',coordinateFrame:'right-handed-y-up'};
const camera={frameId:'left',maskId:'seg1',imageSha256:hash};
const instance={id:'chair1',label:'chair',pointIndices:[0,2,1],bounds:{min:[0,0,0],max:[2,3,0]},views:[camera,{...camera,frameId:'right'}]};
const report={schema:'brainsnn.semantic-instances.v1',source,instances:[instance],maskInput:{producer:'operator masks',sha256:hash},unassignedCount:1,metricVerified:false};
test('membership binds ordered points, exclusive instances, supporting views and bounds',()=>{
  assert.deepEqual([...validateInstances(report,source,pts)],[0,0,0,-1]);
  assert.throws(()=>validateInstances(report,{...source,sourceSha256:other},pts),/different source/);
  assert.throws(()=>validateInstances(report,{...source,pointsSha256:other},pts),/different source/);
  assert.throws(()=>validateInstances({...report,instances:[instance,{...instance,id:'other'}]},source,pts),/exclusive/);
  assert.throws(()=>validateInstances({...report,instances:[{...instance,views:[camera,camera]}]},source,pts),/camera/);
  assert.throws(()=>validateInstances({...report,instances:[{...instance,bounds:{min:[0,0,0],max:[9,3,0]}}]},source,pts),/bounds/);
  assert.throws(()=>validateInstances({...report,unassignedCount:0},source,pts),/inconsistent/);
});
test('review package restores decisions against the exact original receipt bytes',async()=>{
  const raw=JSON.stringify(report,null,2)+'\n';
  const data=await readSemanticFile(new File([raw],'instances.json'),source,pts);
  data.statuses.set('chair1','accepted');
  const loaded=await readSemanticFile(new File([semanticArchive(data,source)],'review.zip'),source,pts);
  assert.deepEqual([...loaded.statuses],[['chair1','accepted']]);
  assert.equal(new TextDecoder().decode(loaded.bytes),raw);
  assert.equal(loaded.receiptSha256,await bimHash(new TextEncoder().encode(raw)));
  const edit=semanticReview(loaded.receiptSha256,source,loaded.statuses);
  assert.throws(()=>validateDecisions({...edit,receiptSha256:other},loaded.receiptSha256,report),/match/);
  assert.throws(()=>validateDecisions({...edit,decisions:[{id:'wrong instance',status:'accepted'}]},loaded.receiptSha256,report),/decision/);
});
test('cross-row binary mask spans retain exact camera image and ledger identity',async()=>{
  const mask={schema:'brainsnn.frame-masks.v1',ledgerSha256:hash,producer:'operator masks',frames:[{...camera,width:3,height:2,instances:[{id:'seg1',runs:[[2,3]]}]}]};
  const file=new File([JSON.stringify(mask)],'frame-masks.json');
  await assert.rejects(readSemanticMasks(file,report),/differs/);
  const frames=await readSemanticMasks(file,{...report,maskInput:{...report.maskInput,sha256:await bimHash(await file.arrayBuffer())}});
  const rgba=maskPixels(frames,camera,[3,2],[1,2,3]);
  assert.deepEqual([...rgba].filter((_,i)=>i%4===3),[0,0,135,135,135,0]);
  assert.throws(()=>maskPixels(frames,{...camera,imageSha256:other},[3,2],[1,2,3]),/does not match/);
  frames.get('left').instances[0].runs=[[5,2]];
  assert.throws(()=>maskPixels(frames,camera,[3,2],[1,2,3]),/pixel run/);
});
