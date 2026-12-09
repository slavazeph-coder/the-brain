import test from 'node:test';
import assert from 'node:assert/strict';
import {demo,normalizeCapture} from '../../brainsnn-r3f-app/public/world/touch-core.mjs';
import {qualifyBench,reviewRegistration,evaluateDataset,digest} from '../../scripts/world-touch/qualification.mjs';
test('bench binds exact source, independent truth and complete samples',()=>{
 const c=demo(),rows=[25,26,27].map(i=>({seq:c.frames[i].seq,tMs:c.frames[i].tMs,contacts:[{xyzM:[(c.profile.taxels[7].xyzM[0]*5+c.profile.taxels[8].xyzM[0]*4)/9,c.profile.taxels[7].xyzM[1],(c.profile.taxels[7].xyzM[2]*5+c.profile.taxels[8].xyzM[2]*4)/9],forceN:9}],latency:{clockId:c.clockId,referenceId:'instrument-1',acquiredMs:c.frames[i].tMs,displayedMs:c.frames[i].tMs+20}}));
 const t={schema:'brainsnn-touch-bench-truth/v1',captureSha256:digest(c),origin:c.origin,robotId:c.profile.robotId,frameId:c.profile.frameId,clockId:c.clockId,referenceId:'truth-1',instrumentId:'gauge-1',protocolId:'press-1',rows};
 const targets={centroidP95M:.01,forceP95N:.1,latencyP95Ms:50,minCoverage:1,minCountAccuracy:1,minTruthFrames:3};
 const r=qualifyBench(c,t,targets);assert.equal(r.meetsDeclaredTargets,true);assert.equal(r.physicalQualification,'simulation-only');assert.equal(r.metrics.latencyP95Ms,20);
 assert.throws(()=>qualifyBench(c,{...t,captureSha256:'f'.repeat(64)},targets),/exact capture/);
 assert.equal(qualifyBench(c,{...t,rows:rows.map(({latency,...x})=>x)},targets).meetsDeclaredTargets,false);
});
test('registration requires independent noncollinear check points',()=>{
 const c=demo(),p={schema:'brainsnn-touch-registration/v1',origin:c.origin,robotId:c.profile.robotId,profileId:c.profile.id,captureSha256:digest(c),meshSha256:'a'.repeat(64),referenceId:'survey-1',maxResidualM:.01,pose:{frameId:'mesh',childFrameId:c.profile.frameId,position:[1,2,3],orientation:[0,0,0,1]},checkPoints:[[0,0,0],[1,0,0],[0,1,0]].map((bodyM,i)=>({id:'p'+i,bodyM,meshM:bodyM.map((v,j)=>v+[1,2,3][j])}))};
 assert.equal(reviewRegistration(c,p).meetsDeclaredTarget,true);
 assert.equal(reviewRegistration(c,{...p,checkPoints:p.checkPoints.map(x=>({...x,meshM:[0,0,0]}))}).meetsDeclaredTarget,false);
 assert.throws(()=>reviewRegistration(c,{...p,checkPoints:p.checkPoints.map(x=>({...x,bodyM:[0,0,0]}))}),/noncollinear/);
});
test('classifier never shares specimens or captures between splits',()=>{
 const files=new Map(),examples=[];
 for(const split of ['train','validation','test'])for(const label of ['idle','press'])for(let i=0;i<2;i++){
  const base=demo(),name=split+'-'+label+'-'+i+'.json',c=normalizeCapture({...base,clockId:split+'-'+label+'-'+i,context:null});
  files.set(name,c);examples.push({id:name,group:name,split,label,labelReference:'authored-'+label,capture:name,captureSha256:digest(c),start:label==='idle'?0:30,end:label==='idle'?10:40});
 }
 const m={schema:'brainsnn-touch-dataset/v1',origin:'simulated',protocolId:'authored-1',labelReferenceId:'authored-ledger',examples};
 const r=evaluateDataset(m,name=>files.get(name));assert.equal(r.heldOut.accuracyAll,1);assert.equal(r.heldOut.coverage,1);assert.equal(r.origin,'simulated');assert.equal(r.dispatchAllowed,false);
 const bad=structuredClone(m);bad.examples.at(-1).group=bad.examples[0].group;assert.throws(()=>evaluateDataset(bad,name=>files.get(name)),/leakage/);
});
