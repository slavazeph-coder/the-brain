/** Portable residual policy for BrainSNN's kinematic autonomy simulator only.
 * Observations are from the estimated pose and fused map, not truth collision geometry.
 * A learned correction cannot grant execution authority or qualify a physical robot. */
export const POLICY_SCHEMA='brainsnn.residual-policy.v1';
export const FEATURES=24, HIDDEN=16;
export const ACTIONS=Object.freeze([ [0,0],[-.2,0],[.2,0],[0,-.3],[0,.3],[-.2,-.3],[-.2,.3],[.2,-.3],[.2,.3] ].map(Object.freeze));
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);
const finite=(v,b=100)=>typeof v==='number'&&Number.isFinite(v)&&Math.abs(v)<=b;
function vector(v,n){if(!Array.isArray(v)||v.length!==n||v.some(x=>!finite(x)))throw Error('Invalid residual model vector.');return [...v];}
function matrix(v,r,c){if(!Array.isArray(v)||v.length!==r)throw Error('Invalid residual model matrix.');return v.map(x=>vector(x,c));}
export function normalizePolicy(p){
  if(p?.schema!==POLICY_SCHEMA||p.featureContract!=='fused-grid-rays-v1'||p.trainingDomain!=='brainsnn-autonomy-kinematic-v1')throw Error('Unsupported residual policy contract.');
  return {schema:POLICY_SCHEMA,featureContract:p.featureContract,trainingDomain:p.trainingDomain,w1:matrix(p.w1,HIDDEN,FEATURES),b1:vector(p.b1,HIDDEN),wa:matrix(p.wa,ACTIONS.length,HIDDEN),ba:vector(p.ba,ACTIONS.length),wv:vector(p.wv,HIDDEN),bv:vector([p.bv],1)[0]};
}
export function predict(policy,obs){
  const x=vector(obs,FEATURES);const h=policy.w1.map((w,i)=>Math.tanh(dot(w,x)+policy.b1[i]));
  const logits=policy.wa.map((w,i)=>dot(w,h)+policy.ba[i]),m=Math.max(...logits),exp=logits.map(v=>Math.exp(v-m)),sum=exp.reduce((a,b)=>a+b,0);
  return {probabilities:exp.map(v=>v/sum),value:dot(policy.wv,h)+policy.bv};
}
export function selectAction(p,obs,random,greedy=false){
  const r=predict(p,obs);let action=0;
  if(greedy){for(let i=1;i<r.probabilities.length;i++)if(r.probabilities[i]>r.probabilities[action])action=i;}
  else{let u=random();if(!finite(u,1)||u<0||u>=1)throw Error('Invalid random sample.');for(action=0;action<ACTIONS.length-1;action++){u-=r.probabilities[action];if(u<0)break;}}
  return {action,value:r.value,logp:Math.log(r.probabilities[action])};
}
export function makeObservation({pose,target,goal,base,previous,platform,map,clearanceAt}){
  const reach=3,step=Math.max(.05,map.res/2),rays=[];
  for(let i=0;i<15;i++){
    const angle=pose.th+i*2*Math.PI/15;let d=0;
    for(;d<reach;d+=step)if(clearanceAt(map,pose.x+Math.cos(angle)*d,pose.z+Math.sin(angle)*d)<=map.res)break;
    rays.push(clamp(d/reach,0,1));
  }
  const dx=target.x-pose.x,dz=target.z-pose.z,a=Math.atan2(dz,dx)-pose.th;
  return [...rays,Math.sin(a),Math.cos(a),clamp(Math.hypot(goal.x-pose.x,goal.z-pose.z)/10,0,1),clamp(base.v/platform.speed,-1,1),clamp(base.w/platform.maxYawRate,-1,1),clamp(previous.v/platform.speed,-1,1),clamp(previous.w/platform.maxYawRate,-1,1),clamp(platform.width/2,0,1),clamp(platform.depth/3,0,1)];
}
/** Conservative map-space candidate screen, not a safety controller. Reject correction when map samples
 * are too close, including future braking travel. The baseline is untouched when authority is zero. */
export function screenCorrection({base,previous,pose,platform,controller,map,clearanceAt,action,authority}){
  if(![0,.25,.5,1].includes(authority)||!Number.isInteger(action)||!ACTIONS[action])throw Error('Invalid simulation authority or action.');
  if(!authority||action===0)return {v:base.v,w:base.w,accepted:false,reason:'baseline'};
  const [dv,dw]=ACTIONS[action],dt=.1;
  const v=clamp(clamp(base.v+authority*dv*platform.speed,previous.v-controller.accel*dt,previous.v+controller.accel*dt),-.3*platform.speed,platform.speed);
  const w=clamp(clamp(base.w+authority*dw*platform.maxYawRate,previous.w-controller.alpha*dt,previous.w+controller.alpha*dt),-platform.maxYawRate,platform.maxYawRate);
  const {f,s,r}=controller.circles;let p={...pose};
  const horizon=Math.max(.6,Math.abs(v)/controller.accel+.2),steps=Math.ceil(horizon/.05),h=horizon/steps;
  // Include both ends of each increment and account for between-sample body motion and grid discretization.
  const bound=h*(Math.abs(v)+Math.abs(w)*Math.max(...f.map((x,i)=>Math.hypot(x,s[i]))))/2+map.res*Math.SQRT2+.03;
  for(let k=0;k<=steps;k++){
    const c=Math.cos(p.th),sn=Math.sin(p.th);
    if(f.some((x,i)=>clearanceAt(map,p.x+c*x-sn*s[i],p.z+sn*x+c*s[i])<=r+bound))return {v:base.v,w:base.w,accepted:false,reason:'map-screen-rejected'};
    const mid=p.th+w*h/2;p.x+=v*Math.cos(mid)*h;p.z+=v*Math.sin(mid)*h;p.th+=w*h;
  }
  return {v,w,accepted:true,reason:'simulation-correction'};
}
export function reviewPairedCases(rows){
  if(!Array.isArray(rows)||rows.length<12)return {eligible:false,reason:'At least twelve paired held-out cases required.'};
  const seen=new Set(),bodies=new Set(),byBody=new Map();let baseTime=0,candidateTime=0,success=0;
  for(const row of rows){
    const {id,body,baseline,candidate}=row??{};
    if(typeof id!=='string'||seen.has(id)||typeof body!=='string'||!baseline||!candidate||!['reached','contact','keep-out','timeout','no-route','stuck'].includes(baseline.outcome)||!['reached','contact','keep-out','timeout','no-route','stuck'].includes(candidate.outcome)||![baseline.seconds,candidate.seconds].every(v=>finite(v,600)&&v>0))return {eligible:false,reason:'Invalid or duplicate paired case.'};
    seen.add(id);bodies.add(body);byBody.set(body,(byBody.get(body)||0)+1);
    if(['contact','keep-out'].includes(candidate.outcome))return {eligible:false,reason:'Candidate contact or keep-out violation.'};
    if(baseline.outcome==='reached'&&candidate.outcome!=='reached')return {eligible:false,reason:'Lost baseline success.'};
    if(baseline.outcome==='reached'){success++;baseTime+=baseline.seconds;candidateTime+=candidate.seconds;}
  }
  if(bodies.size<2||[...byBody.values()].some(n=>n<4)||success<8)return {eligible:false,reason:'Insufficient paired body and success coverage.'};
  if(candidateTime>baseTime*1.01)return {eligible:false,reason:'Candidate slower on paired baseline successes.'};
  return {eligible:true,reason:'Simulation review threshold met; no physical execution authority.'};
}
