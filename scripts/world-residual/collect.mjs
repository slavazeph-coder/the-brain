/** Source-bound rollouts from the real World Builder autonomy kernel. Simulation only. */
import {readFileSync,writeFileSync,statSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createEpisode,stepEpisode,episodeResult,scoreFootprint,LOOP_VERSION} from '../../brainsnn-r3f-app/public/world/autonomy.mjs';
import {normalizePolicy,reviewPairedCases} from '../../brainsnn-r3f-app/public/world/residual-policy.mjs';
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const gamma=.99;
function fixture(seed,body){
  const lane=1.5+(seed%5)*.18,offset=(seed%3-1)*.08;
  const world={schema:'brainsnn.world.v1',name:'Authored residual learning corridor',provenance:'authored',scaleReviewed:true,mapReviewed:true,width:6,depth:4,start:{x:1,z:lane},objects:[
    {id:'rack-1',name:'Low rack',kind:'obstacle',x:2.3,z:.3,w:.9,d:.5,h:1},
    {id:'rack-2',name:'Tall rack',kind:'obstacle',x:3.6,z:3.25,w:.8,d:.45,h:1.5}]};
  const options={robot:body,seed,start:world.start,goal:{x:5,z:lane+offset},resolution:.1,samples:16,density:'trial',maxSeconds:42,
    perturbations:{crate:seed%3===1,crateAt:2,mapError:seed%3===2,drift:seed%2===0}};
  return {world,options,body,seed,id:body+'-'+seed};
}
function episode(f,policy,authority,greedy,collect){
  const options={...f.options,...(policy?{residualStudy:{policy,authority,greedy}}:{})};
  const ep=createEpisode(f.world,options),transitions=[];let last=null;
  while(!ep.outcome){
    const before=Math.hypot(ep.truePose.x-ep.goal.x,ep.truePose.z-ep.goal.z);
    stepEpisode(ep);
    const after=Math.hypot(ep.truePose.x-ep.goal.x,ep.truePose.z-ep.goal.z);
    const gap=scoreFootprint(ep.truth,ep.platform,ep.truePose).clearance;
    // Ground truth is used only for reward/scoring, never actor observations.
    let reward=2*(before-after)-.01-.10*Math.max(0,.18-gap);
    if(ep.outcome==='reached')reward+=5;
    else if(['contact','keep-out'].includes(ep.outcome))reward-=15;
    else if(ep.outcome)reward-=3;
    const d=ep.residualStudy?.lastDecision;
    if(collect&&d){last={...d,reward:0,durationTicks:0};transitions.push(last);}
    if(collect&&last){last.reward+=gamma**last.durationTicks*reward;last.durationTicks++;}
  }
  const study=ep.residualStudy;
  return {id:f.id,body:f.body,seed:f.seed,sceneSha256:digest(f),scenario:f,result:episodeResult(ep),
    residual:study?{authority,proposals:study.proposals,accepted:study.accepted,rejected:study.rejected}:null,...(collect?{transitions}:{})};
}
function evaluate(policy){
  // Neither seed nor body belongs to the training set. Stages are study reports, not promotions.
  const fixtures=['cleaner','amr'].flatMap((body,i)=>Array.from({length:6},(_,j)=>fixture(100001+i*100+j,body)));
  const baseline=fixtures.map(f=>episode(f,null,0,true,false));
  const stages=[.25,.5,1].map(authority=>{
    const candidates=fixtures.map(f=>episode(f,policy,authority,true,false));
    const rows=baseline.map((b,i)=>({id:b.id,body:b.body,sceneSha256:b.sceneSha256,baseline:b.result,candidate:candidates[i].result,residual:candidates[i].residual}));
    const gate=reviewPairedCases(rows);
    return {authority,rows,gate,eligibleForPhysicalExecution:false};
  });
  return {schema:'brainsnn.residual-heldout.v1',fixtures,stages,trainingBodies:['vacuum'],evaluationBodies:['cleaner','amr'],automaticPromotion:false};
}
const [input,output]=process.argv.slice(2);
if(!input||!output||statSync(input).size>256*1024)throw Error('Provide a bounded request file and a new result path.');
const req=JSON.parse(readFileSync(input,'utf8')),policy=normalizePolicy(req.policy);
let data;
if(req.mode==='collect'){
  if(req.authority!==.25||!Array.isArray(req.seeds)||req.seeds.length<2||req.seeds.length>16||new Set(req.seeds).size!==req.seeds.length||req.seeds.some(s=>!Number.isInteger(s)||s<1||s>10000))throw Error('Invalid training seed or study authority.');
  data={schema:'brainsnn.residual-rollouts.v1',episodes:req.seeds.map(seed=>episode(fixture(seed,'vacuum'),policy,.25,false,true)),reward:'goal-progress/contact/clearance-v1',gamma};
}else if(req.mode==='evaluate')data=evaluate(policy);
else throw Error('Unknown study mode.');
writeFileSync(output,JSON.stringify({...data,loopVersion:LOOP_VERSION,policySha256:digest(policy),simulationOnly:true,physicalValidated:false,hardwareCommandsEnabled:false}),{flag:'wx'});
