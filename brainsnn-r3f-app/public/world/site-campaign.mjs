/** Compare conservative dispatch policies under matched, reproducible shift conditions.
 * The only candidate map changes are user-supplied temporary obstacles.
 * A simulated wait is conditional on clearance. It cannot mark an aisle clear.
 */
import { sha256 } from './projects-sha256.mjs';
const contentHash=value=>Array.from(sha256(new TextEncoder().encode(value)),b=>b.toString(16).padStart(2,'0')).join('');
import { normalizeWorld, planningGate, routeWorld, RouteUnavailableError } from './core.mjs';
import { spatialEngineCanonical as canonical, spatialEngineHash as hash } from './spatial-engine.mjs';
import { runSiteRehearsal, sampleSiteRehearsal } from './site-rehearsal.mjs';

export const SITE_CAMPAIGN_REQUEST='brainsnn.site-campaign.request.v1';
export const SITE_CAMPAIGN_RECEIPT='brainsnn.site-campaign.receipt.v1';
const engine=Object.freeze({id:'brainsnn-site-campaign',version:'1.0.0'});
const fail=message=>{throw Error(message);};
const check=(ok,message)=>{if(!ok)fail(message);};
const round=n=>Math.round(n*1e6)/1e6;
const defaults=Object.freeze({seed:731,trips:24,shifts:128,targetMinutes:60,turnSeconds:2,
  handlingSeconds:24,obstructionPercent:35,clearanceSeconds:90});
const limits={seed:[1,2147483647,true],trips:[1,256,true],shifts:[8,256,true],targetMinutes:[.1,1440],
  turnSeconds:[0,60],handlingSeconds:[0,3600],obstructionPercent:[0,100],clearanceSeconds:[0,3600]};
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
export function siteCampaignCapabilities(){
  return {schema:'brainsnn.site-campaign.capabilities.v1',engine,request:SITE_CAMPAIGN_REQUEST,receipt:SITE_CAMPAIGN_RECEIPT,
    operation:'compare-dispatch',maxShifts:256,maxTrials:8192,simulationOnly:true,hardwareCommands:false,paidModelCalls:0};
}
export function createSiteCampaign(rehearsal,settings={}){
  // Keep the marked source that binds a phone-derived floor. Raw recordings,
  // process graphs, sensor logs and load history stay outside the campaign.
  const {schema,world,robot,goal,additions,phoneRoom}=rehearsal;
  const site={schema,world,robot,goal,additions,...(phoneRoom===undefined?{}:{phoneRoom})};
  const input=JSON.parse(canonical({site,settings:{...defaults,...settings}}));
  return {schema:SITE_CAMPAIGN_REQUEST,operation:'compare-dispatch',input,
    acquisition:{source:{kind:'input-json',sha256:hash(input)}}};
}
export function sampleSiteCampaign(){
  const site=sampleSiteRehearsal();
  site.additions=[{id:'delivery-1',name:'Delivery pallet',x:6,z:7.6,w:1.3,d:2,h:1.2}];
  return createSiteCampaign(site);
}
function validate(value){
  const raw=canonical(value);
  check(new TextEncoder().encode(raw).length<=1048576,'Use a campaign up to 1 MiB.');
  const r=JSON.parse(raw);
  check(exact(r,['schema','operation','input','acquisition'])&&r.schema===SITE_CAMPAIGN_REQUEST&&r.operation==='compare-dispatch','Use a versioned dispatch campaign.');
  const siteKeys=['schema','world','robot','goal','additions'];
  if(Object.hasOwn(r.input?.site??{},'phoneRoom'))siteKeys.push('phoneRoom');
  check(exact(r.input,['site','settings'])&&exact(r.input.site,siteKeys),'Supply a route-only rehearsal and settings, with optional retained phone room marks.');
  check(exact(r.acquisition,['source'])&&exact(r.acquisition.source,['kind','sha256'])&&r.acquisition.source.kind==='input-json'
    &&r.acquisition.source.sha256===hash(r.input),'Bind the campaign to its exact input.');
  const s=r.input.settings;
  check(exact(s,Object.keys(defaults)),'Use only the documented dispatch settings.');
  for(const [key,[lo,hi,integer]] of Object.entries(limits))check(Number.isFinite(s[key])&&s[key]>=lo&&s[key]<=hi&&(!integer||Number.isSafeInteger(s[key])),
    'Check '+key+' ('+lo+' to '+hi+').');
  return r;
}
function plan(world,robot,goal){
  try{
    const r=routeWorld(world,robot,goal);
    return {distanceM:round(r.distance),turns:r.turns,routeSha256:hash(r.route)};
  }catch(error){
    if(!(error instanceof RouteUnavailableError))throw error;
    return null;
  }
}
// Common random numbers ensure every policy sees the same sequence of events.
function draws(s){
  let seed=s.seed;
  const next=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
  return Array.from({length:s.shifts},()=>{
    let obstructions=0,waiting=0,handling=0;
    for(let i=0;i<s.trips;i++){
      const occupied=next()*100<s.obstructionPercent;
      const delay=s.clearanceSeconds*(.5+next());
      handling+=s.handlingSeconds*(.75+.5*next());
      if(occupied){obstructions++;waiting+=delay;}
    }
    return {obstructions,waiting,handling};
  });
}
function evaluate(s,cases,base,current,hasObstacle,strategy,marginM,speedMps){
  const seconds=r=>r.distanceM/speedMps+r.turns*s.turnSeconds;
  const times=[];
  let sum=0,late=0,blocked=0;
  for(const shift of cases){
    const hits=hasObstacle?shift.obstructions:0;
    const detours=strategy==='detour'?hits:0;
    const normal=s.trips-detours;
    if((normal&&!base)||(detours&&!current)){blocked++;continue;}
    const t=shift.handling+(normal?seconds(base)*normal:0)+(detours?seconds(current)*detours:0)+(strategy==='wait'?shift.waiting:0);
    sum+=t;times.push(t);if(t>s.targetMinutes*60)late++;
  }
  times.sort((a,b)=>a-b);
  const p95=times.length?times[Math.ceil(times.length*.95)-1]:null;
  // A candidate must also cover possible but undrawn conditions. Waiting
  // always requires an observed clearance before the baseline could be used.
  const possible=!!base&&(!hasObstacle||strategy==='wait'||!!current);
  return {strategy,marginM,speedMps,blockedShifts:blocked,lateShifts:late,successfulShifts:cases.length-late-blocked,
    meanSeconds:times.length?round(sum/times.length):null,p95Seconds:p95===null?null:round(p95),
    meetsTarget:possible&&blocked===0&&p95!==null&&p95<=s.targetMinutes*60,
    clearanceRequired:strategy==='wait',base,current};
}
export function runSiteCampaign(value){
  const request=validate(value);
  const {site,settings:s}=request.input;
  const rehearsal=runSiteRehearsal(site);
  const world=normalizeWorld(site.world),hasObstacle=site.additions.length>0;
  const rows=[],cases=draws(s);
  const gate=planningGate(world);
  const minMargin=site.robot.margin,maxSpeed=site.robot.speed;
  // Never narrow below the requested margin or exceed the declared speed.
  const margins=[...new Set([minMargin,...[.05,.1,.15].map(delta=>round(minMargin+delta)).filter(m=>m<=2&&m>minMargin)])];
  const speeds=[...new Set([maxSpeed,...[.85,.7,.55].map(f=>round(maxSpeed*f)).filter(v=>v>=.01&&v<maxSpeed)])];
  if(!gate)for(const marginM of margins){
    const robot={...site.robot,margin:marginM};
    const base=plan(world,robot,site.goal),current=hasObstacle?plan(rehearsal.world,robot,site.goal):base;
    for(const speedMps of speeds)for(const strategy of hasObstacle?['detour','wait']:['direct']){
      rows.push(evaluate(s,cases,base,current,hasObstacle,strategy,marginM,speedMps));
    }
  }
  rows.sort((a,b)=>Number(b.meetsTarget)-Number(a.meetsTarget)||b.successfulShifts-a.successfulShifts||
    Number(a.clearanceRequired)-Number(b.clearanceRequired)||b.marginM-a.marginM||a.speedMps-b.speedMps||
    (a.p95Seconds??Infinity)-(b.p95Seconds??Infinity));
  const winner=rows.find(r=>r.meetsTarget)??null;
  const status=gate?'review_required':!winner?'no_fit':winner.clearanceRequired?'conditional':'ready';
  const csv=['strategy,margin_m,speed_mps,completed_on_time,late,blocked,p95_seconds,mean_seconds,target_met',
    ...rows.map(r=>[r.strategy,r.marginM,r.speedMps,r.successfulShifts,r.lateShifts,r.blockedShifts,r.p95Seconds,r.meanSeconds,r.meetsTarget].join(','))].join('\n')+'\n';
  const result={schema:SITE_CAMPAIGN_RECEIPT,engine,status,requestSha256:hash(request),inputSha256:hash(request.input),
    siteSha256:rehearsal.sourceSha256,worldSha256:rehearsal.worldSha256,robot:site.robot,settings:s,
    ...(rehearsal.phoneRoom?{phoneRoom:{source:rehearsal.phoneRoom.source,
      sourceSha256:rehearsal.phoneRoom.sourceSha256,reportSha256:rehearsal.phoneRoom.reportSha256,
      worldOrigin:rehearsal.phoneRoom.worldOrigin,viewCount:rehearsal.phoneRoom.viewCount,
      checks:rehearsal.phoneRoom.checks,assumedDimensions:rehearsal.phoneRoom.dimensions.filter(d=>d.basis==='assumed').length}}:{}),
    policyCount:rows.length,trialCount:rows.length*s.shifts,shiftsPerPolicy:s.shifts,rows,winner,
    reason:gate||(winner?(winner.clearanceRequired?'Wait for independently confirmed clearance.':'Highest completion rate within the time target, preferring independent routes, larger margins and lower speeds.'):'No candidate completed the shift target at the required reliability.'),
    assumptions:['One-way trips with independent resets. Handling includes repositioning. No return path or live traffic feed.',
      'Uniform handling variation ±25% and clearance delay ±50%. Each trip draws an independent obstruction event.',
      'The 95th percentile must meet the target with no blocked shifts. Simulated results cannot authorize motion.'],
    artifacts:[{name:'dispatch.csv',mediaType:'text/csv',content:csv,sha256:contentHash(csv),bytes:new TextEncoder().encode(csv).length}],
    simulationOnly:true,hardwareCommands:false,physicalValidated:false,paidModelCalls:0};
  const receiptSha256=hash(result);
  return {...result,receiptSha256,receiptId:'campaign_'+receiptSha256.slice(0,32)};
}
export function verifySiteCampaign(receipt,{request}={}){
  check(receipt?.schema===SITE_CAMPAIGN_RECEIPT&&receipt.simulationOnly===true&&receipt.physicalValidated===false&&
    receipt.hardwareCommands===false&&receipt.paidModelCalls===0,'Invalid campaign receipt.');
  const {receiptId,receiptSha256,...result}=receipt;
  check(hash(result)===receiptSha256&&receiptId==='campaign_'+receiptSha256.slice(0,32),'Campaign receipt digest differs.');
  check(result.artifacts?.length===1&&result.artifacts[0].name==='dispatch.csv'&&typeof result.artifacts[0].content==='string'
    &&result.artifacts[0].bytes===new TextEncoder().encode(result.artifacts[0].content).length&&contentHash(result.artifacts[0].content)===result.artifacts[0].sha256,'Invalid campaign artifact.');
  if(request!==undefined)check(hash(runSiteCampaign(request))===hash(receipt),'Campaign differs from the supplied request.');
  return {valid:true,recomputed:request!==undefined,receiptId,authenticatesAuthor:false};
}

/** One intent per explicit submit. Reuse its run() on network failure to replay
 * both idempotency keys, even when the prior response never reached the client. */
export function prepareSiteCampaignProject(client, projectId, value) {
  const request=validate(value);
  // Reject stale room/map bindings before retaining anything in a project.
  if(request.input.site.phoneRoom!==undefined)runSiteRehearsal(request.input.site);
  const content=canonical(request.input), digest=request.acquisition.source.sha256;
  const name='dispatch-'+digest.slice(0,16)+'.site-campaign.json';
  check(typeof projectId==='string'&&projectId.trim(),'Enter a project ID.');
  let upload, job, source, active;
  async function submit(signal) {
    if(!job){
      let project;
      if(!upload){
        ({project}=await client.getProject(projectId,{signal}));
        source=project.sources.find(row=>row.sha256===digest&&/\.site-campaign\.json$/i.test(row.name));
        if(!source){
          check(new TextEncoder().encode(content).length<=512*1024,'Retain the larger input first as '+name+' using project source upload.');
          upload=client.prepareMutation('addSource',[project.id,{expected_version:project.version,
            name,media_type:'application/json',content_text:content}]);
        }
      }
      if(upload){
        const saved=await upload.run({signal});
        project=saved.project;
        source=project.sources.find(row=>row.id===saved.resource.id);
      }
      check(project.id===projectId&&source?.sha256===digest&&/\.site-campaign\.json$/i.test(source.name),'Unexpected project or campaign source.');
      job=client.prepareMutation('runEngine',[{project_id:projectId,expected_version:project.version,source_ids:[source.id],request}]);
    }
    const response=await job.run({signal});
    const run=response.run;
    check(run.project_id===projectId&&run.source_ids.includes(source.id)&&run.result.inputSha256===digest,'Unexpected campaign binding.');
    verifySiteCampaign(run.result);
    return {run,source};
  }
  return {run:({signal}={})=>active??=submit(signal).finally(()=>{active=undefined;})};
}
