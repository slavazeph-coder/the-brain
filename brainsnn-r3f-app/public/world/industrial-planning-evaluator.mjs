// Frozen evaluation layer: independent grid distances, serial move audit and finite-batch event simulation.
import * as model from './industrial-planning-core.mjs';
const evaluator=(function independentEvaluator(model){
 const check=(v,m)=>{if(!v)throw Error(m)};
 function grid(p,a,reserve=false,extra=[]){
  const W=p.columns,H=p.rows,blocked=new Uint8Array(W*H),slots=new Map(p.slots.map(s=>[s.id,s]));
  function paint(b){for(let z=b.z;z<b.z+b.d;z++)for(let x=b.x;x<b.x+b.w;x++)blocked[z*W+x]=1;}
  for(const b of [...p.blocks,...extra])paint(b);
  if(reserve)paint(p.reserve);
  for(const m of p.machines){const s=slots.get(a[m.id]);check(s,"Unknown assigned slot.");paint({x:s.x,z:s.z,w:m.w,d:m.d});}
  const encode=([x,z])=>z*W+x;
  const cache=new Map();
  function distances(start){
   const at=encode(start);if(cache.has(at))return cache.get(at);
   const d=new Int32Array(W*H).fill(-1);if(!blocked[at]){const q=[at];d[at]=0;for(let i=0;i<q.length;i++){const t=q[i],x=t%W,z=Math.floor(t/W);for(const next of [x>0?t-1:-1,x+1<W?t+1:-1,z>0?t-W:-1,z+1<H?t+W:-1])if(next>=0&&!blocked[next]&&d[next]<0){d[next]=d[t]+1;q.push(next);}}}
   cache.set(at,d);return d;
  }
  return {dist:(a,b)=>{const n=distances(a)[encode(b)];return n<0?null:n*p.cellM;},dock:id=>slots.get(a[id]).dock,blocked};
 }
 function validateAssignment(p,a,reserve){
  check(a&&Object.keys(a).length===p.machines.length,"Assignment missing machines.");const slots=new Map(p.slots.map(s=>[s.id,s])),used=new Set();
  for(const m of p.machines){const s=slots.get(a[m.id]);check(s&&!used.has(s.id)&&m.w<=s.w&&m.d<=s.d&&(!m.fixed||m.slot===s.id),"Invalid or colliding slot assignment.");check(!reserve||!model.overlap(s,p.reserve),"New-line envelope not clear.");used.add(s.id);}
 }
 function routes(p,a,reserve,extra=[]){
  const g=grid(p,a,reserve,extra),flows=model.flow(p),rows=flows.map(e=>({...e,distanceM:g.dist(g.dock(e.from),g.dock(e.to))}));
  const all=p.machines.every(m=>g.dist(g.dock(m.id),g.dock(m.id))!==null);
  // All occupied docks must be in a single reachable component, not merely flow edges.
  const connected=all&&p.machines.every(m=>g.dist(g.dock(p.machines[0].id),g.dock(m.id))!==null);
  const missing=rows.filter(e=>e.distanceM===null);
  return {connected:connected&&missing.length===0,missing:missing.map(e=>[e.from,e.to]),annualLoadedM:connected&&!missing.length?rows.reduce((n,e)=>n+e.distanceM*e.annualTrips,0):null,rows};
 }
 function movePlan(p,target){
  const state=model.baseline(p),slots=new Map(p.slots.map(s=>[s.id,s])),steps=[];let cost=0,hours=0;
  function move(m,to,temporary){
   if(Object.values(state).includes(to))return false;
   const count=p.machines.filter(x=>x.department===m.department).length,dept=p.departments.find(x=>x.id===m.department);
   if(m.fixed||count-1<dept.minRunning||m.w>slots.get(to).w||m.d>slots.get(to).d)return false;
   const old=state[m.id],g=grid(p,state,false),distance=g.dist(slots.get(old).dock,slots.get(to).dock);
   if(distance===null)return false;
   const after={...state,[m.id]:to};
   if(!routes(p,after,false).connected||cost+m.moveCost>p.moveBudget)return false;
   state[m.id]=to;cost+=m.moveCost;hours+=m.moveHours;steps.push({machine:m.id,from:old,to,temporary,cost:m.moveCost,downtimeHours:m.moveHours,departmentRunning:count-1,accessDistanceM:distance});return true;
  }
  for(let round=0;round<p.machines.length*3;round++){
   const pending=p.machines.filter(m=>state[m.id]!==target[m.id]);if(!pending.length)return {complete:true,steps,cost,downtimeMachineHours:hours,reason:null};
   if(pending.some(m=>move(m,target[m.id],false)))continue;
   // Break a swap cycle only via an empty compatible staging slot, never a
   // target slot or the new-line envelope. Recheck access and budget.
   const targets=new Set(Object.values(target));
   let staged=false;
   for(const m of pending){for(const s of p.slots){if(!targets.has(s.id)&&!model.overlap(s,p.reserve)&&move(m,s.id,true)){staged=true;break;}}if(staged)break;}
   if(!staged)break;
  }
  return {complete:false,steps,cost,downtimeMachineHours:hours,reason:"No feasible serial move sequence under declared staging, continuity, access and cost rules."};
 }
 function frozenOrders(p,seed){
  const rnd=model.random(seed),rows=[];for(const a of p.products){let t=0;for(let i=0;i<a.studyBatches;i++){t+=a.arrivalMinutes*(.7+.6*rnd());rows.push({id:a.id+"-"+i,product:a.id,arrival:t});}}return rows.sort((a,b)=>a.arrival-b.arrival||a.id.localeCompare(b.id));
 }
 function simulate(p,a,reserve,orders){
  // Deterministic finite-batch event queue. No future operation reserves
  // capacity ahead of an earlier arrival. FIFO process/transport availability.
  const g=grid(p,a,reserve),machine=new Map(p.machines.map(m=>[m.id,Array(m.parallel).fill(0)])),products=new Map(p.products.map(q=>[q.id,q]));
  const trucks=Array.from({length:p.forklifts},()=>({free:0,at:g.dock(p.machines[0].id)}));
  const queue=orders.map(o=>({time:o.arrival,order:o,op:0,kind:"process"}));let loaded=0,empty=0,processWait=0,truckWait=0,finished=[],transport=0;
  const firstMin=arr=>arr.reduce((k,x,i)=>x<arr[k]?i:k,0);
  while(queue.length){
   queue.sort((a,b)=>a.time-b.time||a.order.id.localeCompare(b.order.id)||a.op-b.op);const e=queue.shift(),prod=products.get(e.order.product),op=prod.route[e.op];
   if(e.kind==="process"){
    const units=machine.get(op.machine),i=firstMin(units),begin=Math.max(e.time,units[i]);processWait+=begin-e.time;const done=begin+op.minutesPerUnit*prod.batchUnits;units[i]=done;
    if(e.op===prod.route.length-1)finished.push({id:e.order.id,leadMinutes:done-e.order.arrival,done});
    else queue.push({time:done,order:e.order,op:e.op,kind:"transport"});
   }else{
    const from=g.dock(op.machine),to=g.dock(prod.route[e.op+1].machine),d=g.dist(from,to);if(d===null)return null;
    const choices=trucks.map(t=>{const q=g.dist(t.at,from);return q===null?Infinity:Math.max(t.free,e.time)+q/(p.speedMps*60);});
    const k=firstMin(choices);if(!Number.isFinite(choices[k]))return null;
    const truck=trucks[k],q=g.dist(truck.at,from);truckWait+=Math.max(0,truck.free-e.time);empty+=q;loaded+=d;transport++;
    truck.free=choices[k]+d/(p.speedMps*60)+p.handlingMinutes;truck.at=to;queue.push({time:truck.free,order:e.order,op:e.op+1,kind:"process"});
   }
  }
  const lead=finished.map(x=>x.leadMinutes).sort((a,b)=>a-b),mean=a=>a.reduce((s,v)=>s+v,0)/a.length;
  return {batches:finished.length,loadedM:loaded,emptyM:empty,transportMoves:transport,meanLeadMinutes:mean(lead),p95LeadMinutes:lead[Math.ceil(.95*lead.length)-1],machineWaitMinutes:processWait,forkliftWaitMinutes:truckWait,lastCompletionMinutes:Math.max(...finished.map(x=>x.done))};
 }
 function verifyMoveSequence(p,target,plan){
  try{
   check(plan.complete===true&&Array.isArray(plan.steps)&&plan.steps.length<=p.machines.length*3,"No complete bounded relocation sequence.");
   const state=model.baseline(p),slots=new Map(p.slots.map(s=>[s.id,s]));let cost=0,hours=0;
   for(const step of plan.steps){
    const m=p.machines.find(x=>x.id===step.machine),to=slots.get(step.to),from=slots.get(step.from);
    check(m&&from&&to&&!m.fixed&&state[m.id]===step.from&&!Object.values(state).includes(step.to),"Move replay has stale or occupied slot.");
    const department=p.departments.find(x=>x.id===m.department),running=p.machines.filter(x=>x.department===m.department).length-1;
    check(running>=department.minRunning&&m.w<=to.w&&m.d<=to.d,"Move replay violates declared fit or continuity.");
    check(typeof step.temporary==="boolean"&&(!step.temporary?target[m.id]===step.to:!Object.values(target).includes(step.to)&&!model.overlap(to,p.reserve)),"Invalid staging or destination.");
    const distance=grid(p,state,false).dist(from.dock,to.dock);
    check(distance!==null&&distance===step.accessDistanceM&&step.cost===m.moveCost&&step.downtimeHours===m.moveHours&&step.departmentRunning===running,"Move receipt values differ from the declared inputs.");
    cost+=m.moveCost;hours+=m.moveHours;check(cost<=p.moveBudget,"Move budget exceeded.");
    state[m.id]=step.to;validateAssignment(p,state,false);check(routes(p,state,false).connected,"Intermediate access disconnected.");
   }
   check(p.machines.every(m=>state[m.id]===target[m.id])&&cost===plan.cost&&hours===plan.downtimeMachineHours,"Move replay differs from final assignment or totals.");
   return {valid:true,reason:null};
  }catch(err){return {valid:false,reason:err.message};}
 }
 function productDistances(p,normal){
  const by=new Map(normal.rows.map(x=>[x.from+"|"+x.to,x.distanceM]));
  return p.products.map(product=>{let perBatch=0;
   for(let i=1;i<product.route.length;i++){const v=by.get(product.route[i-1].machine+"|"+product.route[i].machine);if(v===null||v===undefined){perBatch=null;break;}perBatch+=v;}
   const annualTrips=Math.ceil(product.annualUnits/product.batchUnits);
   return {product:product.id,label:product.label,annualTrips,perBatchM:perBatch,annualLoadedM:perBatch===null?null:perBatch*annualTrips};
  });
 }
 function evaluate(input,proposal,orders){
  const p=model.normalize(input),a=proposal.assignment,isBase=proposal.id==="baseline";validateAssignment(p,a,!isBase);
  const normal=routes(p,a,!isBase),resilience=p.disruptions.map(s=>{const r=routes(p,a,!isBase,s.blocks);return {id:s.id,label:s.label,connected:r.connected,annualLoadedM:r.annualLoadedM,missing:r.missing};});
  const relocation=isBase?{complete:true,steps:[],cost:0,downtimeMachineHours:0,reason:null}:movePlan(p,a);
  const simulations=normal.connected?orders.map(o=>simulate(p,a,!isBase,o)):[],valid=simulations.length>0&&simulations.every(Boolean);
  const aggregate=valid?Object.fromEntries(["loadedM","emptyM","meanLeadMinutes","p95LeadMinutes","machineWaitMinutes","forkliftWaitMinutes","lastCompletionMinutes"].map(k=>[k,simulations.reduce((s,v)=>s+v[k],0)/simulations.length])):null;
  const freeArea=(()=>{let n=0;for(let z=p.reserve.z;z<p.reserve.z+p.reserve.d;z++)for(let x=p.reserve.x;x<p.reserve.x+p.reserve.w;x++){if(!p.machines.some(m=>{const s=p.slots.find(s=>s.id===a[m.id]);return model.inside(x,z,{x:s.x,z:s.z,w:m.w,d:m.d});}))n++;}return n*p.cellM*p.cellM;})();
  const warnings=["Grid-cell access only: turning radius, equipment transport path, utility tie-ins, crane reach, egress and fire code require site engineering.","New line capacity and interactions are not simulated; reserve is only an envelope.","Costs, operating times and continuity counts are input assumptions; machine-hours are not guaranteed site downtime."];
  if(!normal.connected)warnings.push("At least one occupied dock or material flow is disconnected.");
  if(!relocation.complete)warnings.push(relocation.reason);
  for(const s of resilience)if(!s.connected)warnings.push("Declared obstruction disconnects layout: "+s.label);
  for(const m of model.capacity(p))if(m.overloaded)warnings.push("Annual workload exceeds entered capacity at "+m.machine);
  const relocationReplay=isBase?{valid:true,reason:null}:verifyMoveSequence(p,a,relocation);
  if(relocation.complete&&!relocationReplay.valid)warnings.push("Relocation replay rejected: "+relocationReplay.reason);
  const layoutFeasible=normal.connected&&relocation.complete&&relocationReplay.valid&&valid;
  const capacityWithinDemand=model.capacity(p).every(m=>!m.overloaded);
  return {id:proposal.id,strategy:proposal.strategy,assignment:a,normal,resilience,relocation,relocationReplay,productDistances:productDistances(p,normal),freeReserveM2:freeArea,simulation:aggregate,seedResults:valid?simulations:[],warnings,layoutFeasible,capacityWithinDemand,feasible:layoutFeasible&&capacityWithinDemand,safetyCertified:false,dispatchAllowed:false};
 }
 function run(input,{seed=17,trials=800,seeds=[11,23,37,53,79]}={}){
  const p=model.normalize(input);check(Array.isArray(seeds)&&seeds.length>=1&&seeds.length<=8&&seeds.every(s=>Number.isSafeInteger(s)&&s>=0&&s<=2147483647)&&new Set(seeds).size===seeds.length,"Invalid fixed evaluation seeds.");
  // Freeze the exact order streams BEFORE calling the independent generator.
  const orders=seeds.map(s=>frozenOrders(p,s));const proposals=model.candidates(p,seed,trials);
  const baseline=evaluate(p,{id:"baseline",strategy:"as-is",assignment:model.baseline(p)},orders);
  const candidates=proposals.map(a=>evaluate(p,a,orders));
  const byProduct=new Map(baseline.productDistances.map(x=>[x.product,x.annualLoadedM]));
  for(const c of [baseline,...candidates]){
   c.productDistances=c.productDistances.map(x=>{const before=byProduct.get(x.product),delta=before===null||x.annualLoadedM===null?null:x.annualLoadedM-before;return {...x,baselineAnnualLoadedM:before,deltaAnnualLoadedM:delta};});
   for(const x of c.productDistances)if(x.deltaAnnualLoadedM>0)c.warnings.push("Annual loaded travel increases for "+x.label+" by "+(x.deltaAnnualLoadedM/1000).toFixed(1)+" km.");
  }
  const feasible=candidates.filter(x=>x.feasible);
  const dominates=(a,b)=>a.normal.annualLoadedM<=b.normal.annualLoadedM&&a.relocation.cost<=b.relocation.cost&&a.resilience.filter(x=>!x.connected).length<=b.resilience.filter(x=>!x.connected).length&&(a.normal.annualLoadedM<b.normal.annualLoadedM||a.relocation.cost<b.relocation.cost||a.resilience.filter(x=>!x.connected).length<b.resilience.filter(x=>!x.connected).length);
  const frontier=feasible.filter(a=>!feasible.some(b=>b!==a&&dominates(b,a))).map(x=>x.id);
  return {schema:"brainsnn.industrial-study/v1",origin:p.origin,options:{seed,trials,seeds},baseline,candidates,frontier,capacity:model.capacity(p),flow:model.flow(p),reserveTargetM2:p.reserve.w*p.reserve.d*p.cellM*p.cellM,orders,qualification:"Independent fixed-order finite batch/grid simulation of declared assumptions. Not surveyed layout, throughput forecast, certified circulation or physical relocation approval.",physicalValidated:false,dispatchAllowed:false};
 }
 return {grid,routes,validateAssignment,movePlan,verifyMoveSequence,productDistances,frozenOrders,simulate,evaluate,run};
})(model);
export const {grid,routes,validateAssignment,movePlan,verifyMoveSequence,productDistances,frozenOrders,simulate,evaluate,run}=evaluator;
