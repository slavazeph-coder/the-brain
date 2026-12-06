/** BrainSNN fixed-base multi-arm coordination. Independent implementation; no third-party planner code.
 * Time is quantized for scheduling, not collision checking: each whole interval is
 * covered by midpoint capsules inflated using a conservative joint-motion bound.
 * Geometry-only study. Never sends commands or qualifies physical deployment. */
export const TICK_S = .25;
export const SCENE_SCHEMA = 'brainsnn.motion-lab-scene.v1';
export const REPORT_SCHEMA = 'brainsnn.motion-lab-report.v1';
const MAX_TICKS = 96, MAX_DELAY = 24, MAX_ARMS = 4, MAX_CANDIDATES = 5000, SUBSTEPS = 4;
const V = ['x', 'y', 'z'];
const sub = (a,b) => V.map(k=>a[k]-b[k]);
const dot = (a,b) => a.reduce((s,x,i)=>s+x*b[i],0);
const len = p => Math.hypot(...V.map(k=>p[k]));
const clamp = x=>Math.max(0,Math.min(1,x));
function number(v,lo,hi,name) { if(typeof v!=='number'||!Number.isFinite(v)||v<lo||v>hi) throw Error(`${name} must be in [${lo}, ${hi}].`); return v; }
function int(v,lo,hi,name) { number(v,lo,hi,name); if(!Number.isInteger(v)) throw Error(`${name} must be an integer.`); return v; }
function id(v,name) { if(typeof v!=='string'||!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(v)) throw Error(`Invalid ${name}.`); return v; }
// Minimum distance between two finite segments, including parallel and degenerate cases.
export function segmentDistance(a,b,c,d) {
  const u=sub(b,a), v=sub(d,c), w=sub(a,c), A=dot(u,u), B=dot(u,v), C=dot(v,v), D=dot(u,w), E=dot(v,w);
  let s=0,t=0;
  if(A<1e-18 && C<1e-18) return Math.hypot(...w);
  if(A<1e-18) t=clamp(E/C);
  else if(C<1e-18) s=clamp(-D/A);
  else { const det=A*C-B*B; s=det>1e-15*A*C?clamp((B*E-C*D)/det):0; t=(B*s+E)/C;
    if(t<0){t=0;s=clamp(-D/A);} else if(t>1){t=1;s=clamp((B-D)/A);} }
  return Math.hypot(...w.map((x,i)=>x+s*u[i]-t*v[i]));
}
function linkMotionBound(profile,delta) {
  // Every point on a link is within the sum of downstream offsets of each upstream joint.
  return delta.reduce((sum,d,i)=>sum+Math.abs(d)*(len(profile.tool.position)+profile.joints.slice(i+1).reduce((r,j)=>r+len(j.origin.position),0)),0);
}
function intervalCapsules(arm,q0,q1,api) {
  const mid=q0.map((q,i)=>(q+q1[i])/2), inflation=linkMotionBound(arm.profile,q1.map((q,i)=>q-q0[i]))/2;
  const segments=api.forwardArmKinematics(arm.profile,mid).segments;
  if(!segments.length) throw Error('Arm has no supported nonzero links.');
  return segments.map(s=>({...s,radius:s.radius+inflation+arm.uncertaintyM}));
}
function capsuleClear(a,b,margin) {
  let min=Infinity;
  for(const x of a) for(const y of b) min=Math.min(min,segmentDistance(x.a,x.b,y.a,y.b)-x.radius-y.radius-margin-1e-5);
  return min;
}
function pairClear(a,b,margin) { return Math.min(...a.map((part,i)=>capsuleClear(part,b[i],margin))); }
function sweptTick(arm,from,to,api) {
  const lerp=t=>from.map((q,j)=>q+(to[j]-q)*t);
  return Array.from({length:SUBSTEPS},(_,i)=>intervalCapsules(arm,lerp(i/SUBSTEPS),lerp((i+1)/SUBSTEPS),api));
}
function prepareWorld(raw,worldApi) {
  // Reject rather than silently normalizing an unknown footprint or unsupported floor boundary.
  if(!raw || raw.schema!=='brainsnn.world.v1'||!['observed','authored'].includes(raw.provenance)||raw.scaleReviewed!==true||raw.mapReviewed!==true) throw Error('Use an authored or observed metric map with scale and map review.');
  if(!Array.isArray(raw.objects)||raw.objects.some(o=>!o|| (o.kind!==undefined&&!['obstacle','unknown','no-go'].includes(o.kind)))) throw Error('Unknown object category.');
  const world=worldApi.normalizeWorld(raw), reason=worldApi.planningGate(world);
  if(reason) throw Error(reason);
  if(raw.floor!==undefined) {
    const corners=new Set(['0,0',`${world.width},0`,`${world.width},${world.depth}`,`0,${world.depth}`]);
    if(!Array.isArray(raw.floor)||raw.floor.length!==4||raw.floor.some(p=>!Array.isArray(p)||p.length!==2||!corners.delete(p.join(',')))||raw.floor.some((p,i)=>{const q=raw.floor[(i+1)%4];return p[0]!==q[0]&&p[1]!==q[1];})) throw Error('Motion Lab v1 accepts rectangular floors only.');
  }
  const obstacles=world.objects.map(o=>({id:o.id,min:[o.x,-o.z-o.d,0],max:[o.x+o.w,-o.z,o.kind==='obstacle'?Math.max(.001,o.h):100]}));
  // Vertical exclusion at the room perimeter; no floor contact, payload, fixture or base-mount model implied.
  const w=world.width,d=world.depth;
  obstacles.push({id:'boundary-west',min:[-100,-d-100,-100],max:[0,100,100]}, {id:'boundary-east',min:[w,-d-100,-100],max:[w+100,100,100]}, {id:'boundary-south',min:[0,-d-100,-100],max:[w,-d,100]}, {id:'boundary-north',min:[0,0,-100],max:[w,100,100]}, {id:'floor-exclusion',min:[0,-d,-100],max:[w,0,0]});
  return {world,obstacles};
}
function compileArm(raw,world,obstacles,api,margin) {
  const armId=id(raw?.id,'arm ID'), profile=api.normalizeArmProfile(raw.profile);
  const base=profile.basePose;
  if(base.frameId!=='map'||base.childFrameId!==armId||base.timestampSeconds!==null) throw Error('Each fixed base needs a unique arm ID as child frame and static map parent.');
  if(base.position.x<=0||base.position.x>=world.width||base.position.y>=0||base.position.y<=-world.depth||base.position.z<0||base.position.z>10) throw Error('Arm base must be inside the reviewed map.');
  const uncertaintyM=number(raw.uncertaintyM,.001,.2,'Calibration allowance');
  const speed=number(raw.maxJointSpeedRadS,.05,2,'Authored speed ceiling');
  if(!Array.isArray(raw.waypoints)||raw.waypoints.length<2||raw.waypoints.length>8) throw Error('Supply 2–8 ordered joint waypoints per arm.');
  const points=raw.waypoints.map(q=>{api.forwardArmKinematics(profile,q);return [...q];});
  // Static and self checks use the existing BrainSNN arm kernel, with an additional margin.
  const padded={...profile,linkRadiusM:profile.linkRadiusM+uncertaintyM+margin/2};
  const intervals=[], qTicks=[points[0]], failures=[];
  for(let k=1;k<points.length;k++) {
    const from=points[k-1],to=points[k], ticks=Math.max(1,Math.ceil(Math.max(...to.map((q,i)=>Math.abs(q-from[i])))/(speed*TICK_S)));
    if(intervals.length+ticks>MAX_TICKS) throw Error('Motion exceeds 24 second study budget.');
    const path=api.checkArmPath(padded,from,to,{obstacles,maxMotionStepM:.01});
    if(!path.valid) failures.push({waypoint:k,reasons:path.reasons});
    for(let i=1;i<=ticks;i++) {
      const next=from.map((q,j)=>q+(to[j]-q)*i/ticks); intervals.push(sweptTick({profile,uncertaintyM},qTicks.at(-1),next,api));qTicks.push(next);
    }
  }
  return {id:armId,profile,uncertaintyM,speed,waypoints:points,qTicks,intervals,ticks:intervals.length,failures,
    before:sweptTick({profile,uncertaintyM},qTicks[0],qTicks[0],api),after:sweptTick({profile,uncertaintyM},qTicks.at(-1),qTicks.at(-1),api)};
}
const at=(a,t,delay)=>t<delay?a.before:t>=delay+a.ticks?a.after:a.intervals[t-delay];
function comparePair(a,b,delayA,delayB,margin) {
  const end=Math.max(delayA+a.ticks,delayB+b.ticks); let minimum=Infinity, conflict=null;
  for(let t=0;t<end;t++) {
    const gap=pairClear(at(a,t,delayA),at(b,t,delayB),margin); minimum=Math.min(minimum,gap);
    if(gap<=1e-9&&!conflict) conflict={armIds:[a.id,b.id],intervalS:[t*TICK_S,(t+1)*TICK_S],lowerBoundM:gap};
  }
  // Explicitly retain final occupied poses: arms never disappear after completing a task.
  const final=pairClear(a.after,b.after,margin);minimum=Math.min(minimum,final);
  if(final<=1e-9&&!conflict) conflict={armIds:[a.id,b.id],intervalS:[end*TICK_S,end*TICK_S],lowerBoundM:final};
  return {clear:!conflict,minimum,conflict};
}
function evaluate(arms,delays,margin) {
  const conflicts=[], bounds=[];
  for(let i=0;i<arms.length;i++) for(let j=i+1;j<arms.length;j++) {
    const v=comparePair(arms[i],arms[j],delays[i],delays[j],margin);bounds.push(v.minimum);if(v.conflict)conflicts.push(v.conflict);
  }
  return {clear:!conflicts.length,conflicts,lowerBoundM:Math.min(...bounds),makespanS:Math.max(...arms.map((a,i)=>a.ticks+delays[i]))*TICK_S};
}
/** Bounded branch-and-bound over start delays; no claim of completeness outside the specified delay grid. */
export function planMotionLab(scene,armApi,worldApi) {
  if(scene?.schema!==SCENE_SCHEMA||!Array.isArray(scene.arms)||scene.arms.length<2||scene.arms.length>MAX_ARMS) throw Error('Use a Motion Lab v1 scene with 2–4 fixed arms.');
  const margin=number(scene.clearanceM,.01,.2,'Extra inter-arm clearance'),maxDelay=int(scene.maxDelayTicks??MAX_DELAY,0,MAX_DELAY,'Delay ticks');
  const {world,obstacles}=prepareWorld(scene.world,worldApi), arms=scene.arms.map(a=>compileArm(a,world,obstacles,armApi,margin));
  if(new Set(arms.map(a=>a.id)).size!==arms.length) throw Error('Arm IDs must be distinct.');
  const staticFailures=arms.flatMap(a=>a.failures.map(f=>({armId:a.id,...f})));
  const baseline=evaluate(arms,arms.map(()=>0),margin);
  const memo=new Map(), delays=[], counters={candidates:0,pairChecks:0,budgetExhausted:false};let best=null,bestTicks=Infinity;
  function pair(i,j,di,dj){const rel=dj-di,key=`${i},${j},${rel}`; if(!memo.has(key)){counters.pairChecks++;memo.set(key,comparePair(arms[i],arms[j],Math.max(0,-rel),Math.max(0,rel),margin));}return memo.get(key);}
  function visit(i,maxEnd) {
    if(maxEnd>=bestTicks||counters.budgetExhausted)return;
    if(i===arms.length){best=[...delays];bestTicks=maxEnd;return;}
    for(let d=0;d<=maxDelay;d++) {
      if(++counters.candidates>MAX_CANDIDATES){counters.budgetExhausted=true;return;}
      const end=Math.max(maxEnd,d+arms[i].ticks);if(end>=bestTicks) continue;
      if(!delays.every((old,j)=>pair(j,i,old,d).clear))continue;
      delays.push(d);visit(i+1,end);delays.pop();
    }
  }
  if(!staticFailures.length) {
    if(baseline.clear){best=arms.map(()=>0);bestTicks=Math.max(...arms.map(a=>a.ticks));}
    else visit(0,0);
  }
  const result=best?evaluate(arms,best,margin):null;
  if(result&&!result.clear)throw Error('Internal independent schedule replay rejected result.');
  return {schema:REPORT_SCHEMA,status:staticFailures.length?'static-path-rejected':best?'geometric-schedule-found':'no-schedule-within-budget',
    provenance:world.provenance,coordinateFrame:'map-right-handed-z-up-m',tickS:TICK_S,clearanceM:margin,staticFailures,baseline:{...baseline,geometryClear:baseline.clear&&!staticFailures.length},
    schedule:result?{...result,delaysTicks:best,optimalOnDelayGrid:!counters.budgetExhausted}:null,search:counters,
    arms:arms.map((a,i)=>({id:a.id,profile:a.profile,uncertaintyM:a.uncertaintyM,maxJointSpeedRadS:a.speed,waypoints:a.waypoints,jointsByTick:a.qTicks,delayTicks:best?.[i]??null,durationS:a.ticks*TICK_S})),
    simulationOnly:true,physicsExecuted:false,policyTrained:false,physicalValidated:false,hardwareCommandsEnabled:false,
    limitations:['Fixed bases and supplied joint-space waypoints only; no IK search, grasp, payload, dynamic obstacle model. The floor is a solid exclusion zone; mounting contact is not modeled.','Conservative capsule bounds may reject feasible trajectories. No schedule is not proof of infeasibility.','Calibration allowances are supplied assumptions. Speed ceilings are not acceleration, torque or controller qualification.']};
}
export async function sha256Text(text){const b=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));return Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,'0')).join('');}
/** Keep exact scene bytes with the receipt. A review request is not an execution authorization. */
export async function makeMotionReceipt(sourceText,armApi,worldApi) {
  if(typeof sourceText!=='string'||new TextEncoder().encode(sourceText).length>256*1024)throw Error('Scene JSON must be <= 256 KiB.');
  const report=planMotionLab(JSON.parse(sourceText),armApi,worldApi);
  const reportText=JSON.stringify(report),sourceSha256=await sha256Text(sourceText),reportSha256=await sha256Text(reportText);
  return {schema:'brainsnn.motion-lab-bundle.v1',sourceText,sourceSha256,report,reportText,reportSha256,
    graceHandoff:{schema:'brainsnn.grace-motion-review.v1',intent:'review-simulation-study',sourceSha256,reportSha256,status:report.status,requiresHumanReview:true,executionAuthorized:false,physicalQualificationRequired:true},
    demonstration:report.schedule?{schema:'brainsnn.kinematic-demonstration.v1',sourceSha256,reportSha256,provenance:report.provenance,quality:'geometric-only',eligibleForPhysicalSkillReuse:false,arms:report.arms.map(a=>({id:a.id,delayTicks:a.delayTicks,jointsByTick:a.jointsByTick})),tickS:TICK_S}:null};
}

/** Recompute, not just trust hashes. A hash is not an identity signature or safety approval. */
export async function verifyMotionReceipt(bundle,armApi,worldApi) {
  if(bundle?.schema!=='brainsnn.motion-lab-bundle.v1'||typeof bundle.reportText!=='string'||bundle.reportText.length>4*1024*1024) throw Error('Invalid motion review bundle.');
  const regenerated=await makeMotionReceipt(bundle.sourceText,armApi,worldApi);
  if(bundle.sourceSha256!==regenerated.sourceSha256||bundle.reportSha256!==regenerated.reportSha256||bundle.reportText!==regenerated.reportText||JSON.stringify(bundle.report)!==regenerated.reportText||JSON.stringify(bundle.graceHandoff)!==JSON.stringify(regenerated.graceHandoff)||JSON.stringify(bundle.demonstration)!==JSON.stringify(regenerated.demonstration)) throw Error('Motion bundle differs from reproduced result.');
  return regenerated;
}
/** Simulation reference index. Exact reviewed scene and body only; changed geometry demands replanning. */
export async function motionSkillIndex(bundles,armApi,worldApi) {
  if(!Array.isArray(bundles)||bundles.length>24)throw Error('Use at most 24 bundles per local review.');
  const entries=[],seen=new Set();
  for(const b of bundles){const verified=await verifyMotionReceipt(b,armApi,worldApi);if(seen.has(verified.sourceSha256))continue;seen.add(verified.sourceSha256);
    const scene=JSON.parse(verified.sourceText);
    entries.push({sourceSha256:verified.sourceSha256,reportSha256:verified.reportSha256,status:verified.report.status,worldSha256:await sha256Text(JSON.stringify(scene.world)),armProfilesSha256:await sha256Text(JSON.stringify(verified.report.arms.map(a=>({id:a.id,profile:a.profile,maxJointSpeedRadS:a.maxJointSpeedRadS,uncertaintyM:a.uncertaintyM})))),eligibleForSimulationReview:!!verified.demonstration,eligibleForPhysicalReuse:false});
  }
  return {schema:'brainsnn.motion-skill-index.v1',entries,hardwareCommandsEnabled:false};
}
