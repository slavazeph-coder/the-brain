import test from 'node:test';
import assert from 'node:assert/strict';
import {createEpisode,stepEpisode} from '../../brainsnn-r3f-app/public/world/autonomy.mjs';
import {POLICY_SCHEMA,FEATURES,HIDDEN} from '../../brainsnn-r3f-app/public/world/residual-policy.mjs';
const policy={schema:POLICY_SCHEMA,featureContract:'fused-grid-rays-v1',trainingDomain:'brainsnn-autonomy-kinematic-v1',
 w1:Array.from({length:HIDDEN},()=>Array(FEATURES).fill(0)),b1:Array(HIDDEN).fill(0),wa:Array.from({length:9},()=>Array(HIDDEN).fill(0)),ba:[0,0,0,0,4,0,0,0,0],wv:Array(HIDDEN).fill(0),bv:0};
const world={schema:'brainsnn.world.v1',name:'Authored residual integration check',provenance:'authored',scaleReviewed:true,mapReviewed:true,width:5,depth:4,objects:[],start:{x:1,z:2}};
const options={robot:'vacuum',goal:{x:4,z:2},resolution:.1,samples:8,density:'trial',seed:19,maxSeconds:10};
test('shadow policy does not change the real autonomy kernel motion or controller randomness',()=>{
 const baseline=createEpisode(world,options),shadow=createEpisode(world,{...options,residualStudy:{policy,authority:0,greedy:true}});
 for(let i=0;i<8;i++){stepEpisode(baseline);stepEpisode(shadow);assert.deepEqual(shadow.truePose,baseline.truePose);assert.deepEqual(shadow.controller.lastU,baseline.controller.lastU);}
 assert.equal(shadow.residualStudy.proposals,8);assert.equal(shadow.residualStudy.accepted,0);assert.equal(shadow.residualStudy.lastDecision.obs.length,24);
});
test('enabled experiment can select residual but is restricted to explicit study settings',()=>{
 const ep=createEpisode(world,{...options,residualStudy:{policy,authority:.25,greedy:true}});stepEpisode(ep);
 assert.equal(ep.residualStudy.lastDecision.action,4);assert.ok(ep.residualStudy.lastDecision.obs.every(Number.isFinite));
 assert.throws(()=>createEpisode(world,{...options,residualStudy:{policy,authority:2,greedy:true}}),/explicit simulation-only/);
});
