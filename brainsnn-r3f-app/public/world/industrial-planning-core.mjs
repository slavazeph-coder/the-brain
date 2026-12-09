// Original first-party bounded industrial planning model and heuristic candidate generator.
const model=(function plantModel(){
 const check=(v,m)=>{if(!v)throw Error(m)},num=(v,a,b)=>typeof v==="number"&&Number.isFinite(v)&&v>=a&&v<=b,int=(v,a,b)=>Number.isSafeInteger(v)&&v>=a&&v<=b,id=v=>typeof v==="string"&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(v),name=v=>typeof v==="string"&&v.length>0&&v.length<=120&&!/[\u0000-\u001f]/.test(v);
 const overlap=(a,b)=>a.x<b.x+b.w&&a.x+a.w>b.x&&a.z<b.z+b.d&&a.z+a.d>b.z;
 const inside=(x,z,a)=>x>=a.x&&z>=a.z&&x<a.x+a.w&&z<a.z+a.d;
 function normalize(raw){
  check(raw?.schema==="brainsnn.industrial-plant/v1"&&["authored","operator-declared"].includes(raw.origin)&&id(raw.id)&&name(raw.name),"Invalid plant identity.");
  const W=raw.columns,H=raw.rows,cell=raw.cellM;check(int(W,4,60)&&int(H,4,60)&&W*H<=3600&&num(cell,.25,6),"Invalid bounded rectangular study grid.");
  const rect=a=>{check(a&&int(a.x,0,W-1)&&int(a.z,0,H-1)&&int(a.w,1,W-a.x)&&int(a.d,1,H-a.z),"Rectangle outside plant.");return {x:a.x,z:a.z,w:a.w,d:a.d};};
  const point=a=>{check(Array.isArray(a)&&a.length===2&&int(a[0],0,W-1)&&int(a[1],0,H-1),"Invalid grid point.");return [...a];};
  const list=(a,n,lo=0)=>{check(Array.isArray(a)&&a.length>=lo&&a.length<=n,"Invalid collection size.");return a;};
  const unique=(a,label)=>{check(a.every(x=>id(x.id))&&new Set(a.map(x=>x.id)).size===a.length,"Duplicate or invalid "+label);};
  const blocks=list(raw.blocks,128).map(a=>{check(id(a.id)&&name(a.label),"Invalid block.");return {id:a.id,label:a.label,...rect(a)};});unique(blocks,"block");
  const slots=list(raw.slots,64,2).map(a=>{const b=rect(a),dock=point(a.dock);check(id(a.id)&&!inside(...dock,b)&&((dock[0]>=b.x&&dock[0]<b.x+b.w&&(dock[1]===b.z-1||dock[1]===b.z+b.d))||(dock[1]>=b.z&&dock[1]<b.z+b.d&&(dock[0]===b.x-1||dock[0]===b.x+b.w))),"Slot requires adjacent access cell.");return {id:a.id,...b,dock};});unique(slots,"slot");
  for(let i=0;i<slots.length;i++){check(!blocks.some(b=>overlap(slots[i],b)),"Slot intersects fixed obstacle.");for(let j=0;j<i;j++)check(!overlap(slots[i],slots[j]),"Overlapping slots.");}
  const aisles=list(raw.protectedAisles,32).map(rect);check(slots.every(s=>!aisles.some(a=>overlap(s,a)))&&blocks.every(b=>!aisles.some(a=>overlap(b,a))),"Protected aisle intersects slot or fixed obstacle.");
  const reserve=rect(raw.reserve);check(!blocks.some(b=>overlap(reserve,b))&&!aisles.some(a=>overlap(reserve,a)),"Reserved new-line envelope intersects fixed obstacle or protected aisle.");
  const bySlot=new Map(slots.map(s=>[s.id,s]));
  const machines=list(raw.machines,32,2).map(m=>{check(id(m.id)&&name(m.label)&&id(m.department)&&bySlot.has(m.slot)&&typeof m.fixed==="boolean"&&int(m.w,1,W)&&int(m.d,1,H)&&num(m.availableMinutes,1,600000)&&int(m.parallel,1,16)&&num(m.moveCost,0,1e8)&&num(m.moveHours,0,1000),"Invalid machine, capacity or relocation data.");const s=bySlot.get(m.slot);check(m.w<=s.w&&m.d<=s.d,"Machine does not fit original slot.");return {id:m.id,label:m.label,department:m.department,slot:m.slot,fixed:m.fixed,w:m.w,d:m.d,availableMinutes:m.availableMinutes,parallel:m.parallel,moveCost:m.moveCost,moveHours:m.moveHours};});unique(machines,"machine");check(new Set(machines.map(m=>m.slot)).size===machines.length,"Baseline assigns more than one machine to a slot.");
  const machineIds=new Set(machines.map(m=>m.id)),departments=list(raw.departments,32,1).map(a=>{check(id(a.id)&&int(a.minRunning,0,32)&&a.minRunning<=machines.filter(m=>m.department===a.id).length,"Invalid department continuity requirement.");return {id:a.id,minRunning:a.minRunning};});unique(departments,"department");check(machines.every(m=>departments.some(d=>d.id===m.department)),"Missing department declaration.");
  const products=list(raw.products,24,1).map(a=>{check(id(a.id)&&name(a.label)&&int(a.annualUnits,1,10000000)&&int(a.batchUnits,1,10000)&&int(a.studyBatches,1,100)&&num(a.arrivalMinutes,1,10080),"Invalid product demand or study stream.");const route=list(a.route,12,2).map(s=>{check(machineIds.has(s.machine)&&num(s.minutesPerUnit,.001,1440),"Invalid process routing.");return {machine:s.machine,minutesPerUnit:s.minutesPerUnit};});check(route.every((s,i)=>i===0||s.machine!==route[i-1].machine),"Consecutive duplicate operation.");return {id:a.id,label:a.label,annualUnits:a.annualUnits,batchUnits:a.batchUnits,studyBatches:a.studyBatches,arrivalMinutes:a.arrivalMinutes,route};});unique(products,"product");check(products.reduce((n,a)=>n+a.studyBatches,0)<=400,"Study order budget exceeds 400 batches.");
  const disruptions=list(raw.disruptions,12).map(a=>{check(id(a.id)&&name(a.label),"Invalid disruption.");return {id:a.id,label:a.label,blocks:list(a.blocks,16,1).map(rect)};});unique(disruptions,"disruption");
  check(num(raw.moveBudget,0,1e9)&&name(raw.currency)&&/^[A-Z]{3}$/.test(raw.currency)&&int(raw.forklifts,1,16)&&num(raw.speedMps,.1,8)&&num(raw.handlingMinutes,0,60),"Invalid economic or fleet parameters.");
  const source=raw.source??null;check(raw.origin==="authored"?source===null:source&&typeof source.mapSha256==="string"&&/^[a-f0-9]{64}$/.test(source.mapSha256)&&name(source.reviewReference),"Operator-declared studies require a source map hash and review reference.");
  return {schema:raw.schema,origin:raw.origin,id:raw.id,name:raw.name,columns:W,rows:H,cellM:cell,source:source?{mapSha256:source.mapSha256,reviewReference:source.reviewReference}:null,blocks,slots,protectedAisles:aisles,reserve,machines,departments,products,disruptions,moveBudget:raw.moveBudget,currency:raw.currency,forklifts:raw.forklifts,speedMps:raw.speedMps,handlingMinutes:raw.handlingMinutes};
 }
 const baseline=p=>Object.fromEntries(p.machines.map(m=>[m.id,m.slot]));
 function flow(p){const by=new Map();for(const a of p.products)for(let i=1;i<a.route.length;i++){const from=a.route[i-1].machine,to=a.route[i].machine,k=from+"|"+to;let v=by.get(k);if(!v){v={from,to,annualTrips:0,annualUnits:0};by.set(k,v);}v.annualTrips+=Math.ceil(a.annualUnits/a.batchUnits);v.annualUnits+=a.annualUnits;}return [...by.values()].sort((a,b)=>a.from.localeCompare(b.from)||a.to.localeCompare(b.to));}
 function capacity(p){return p.machines.map(m=>{const demand=p.products.reduce((n,a)=>n+a.route.filter(v=>v.machine===m.id).reduce((s,v)=>s+v.minutesPerUnit*a.annualUnits,0),0),available=m.availableMinutes*m.parallel;return {machine:m.id,department:m.department,demandMinutes:demand,availableMinutes:available,utilization:demand/available,overloaded:demand>available};});}
 function random(seed){let s=seed>>>0;return ()=>{s=(Math.imul(s,1664525)+1013904223)>>>0;return s/4294967296;};}
 function candidates(input,seed=17,trials=800){
  const p=normalize(input);check(int(trials,1,3000)&&int(seed,0,2147483647),"Invalid search budget.");
  const rnd=random(seed),slots=new Map(p.slots.map(s=>[s.id,s])),before=baseline(p),movable=p.machines.filter(m=>!m.fixed),f=flow(p);
  const eligible=m=>p.slots.filter(s=>m.w<=s.w&&m.d<=s.d&&!overlap(s,p.reserve)).map(s=>s.id);
  const valid=a=>p.machines.every(m=>slots.has(a[m.id])&&eligible(m).includes(a[m.id])&&(!m.fixed||a[m.id]===m.slot))&&new Set(Object.values(a)).size===p.machines.length;
  function proxy(a,costWeight){let d=0,c=0;for(const e of f){const A=slots.get(a[e.from]).dock,B=slots.get(a[e.to]).dock;d+=(Math.abs(A[0]-B[0])+Math.abs(A[1]-B[1]))*p.cellM*e.annualTrips;}for(const m of p.machines)if(a[m.id]!==m.slot)c+=m.moveCost;return {distance:d,cost:c,objective:d+c*costWeight};}
  const results=[],seen=new Set();
  for(const [strategy,w] of [["flow-first",0],["balanced",.5],["low-relocation",2]]){
   let best=[],current=null;
   for(let k=0;k<trials;k++){
    let a;
    if(current&&k%17!==0&&movable.length){a={...current};const m=movable[Math.floor(rnd()*movable.length)],choices=eligible(m);if(!choices.length)continue;const target=choices[Math.floor(rnd()*choices.length)],other=p.machines.find(o=>a[o.id]===target&&o.id!==m.id);if(other){if(other.fixed||!eligible(other).includes(a[m.id]))continue;a[other.id]=a[m.id];}a[m.id]=target;}
    else{a={};const used=new Set();for(const m of p.machines.filter(m=>m.fixed)){a[m.id]=m.slot;used.add(m.slot);}for(const m of [...movable].sort((a,b)=>eligible(a).length-eligible(b).length)){const choices=eligible(m).filter(s=>!used.has(s));if(!choices.length)break;const slot=choices.includes(m.slot)&&rnd()<.55?m.slot:choices[Math.floor(rnd()*choices.length)];a[m.id]=slot;used.add(slot);}}
    if(!valid(a))continue;
    const s=proxy(a,w);if(s.cost>p.moveBudget)continue;
    if(!current||s.objective<=proxy(current,w).objective||k%17===0)current=a;
    const key=JSON.stringify(p.machines.map(m=>a[m.id]));
    if(!best.some(x=>x.key===key)){best.push({key,assignment:{...a},proxy:s,strategy});best.sort((a,b)=>a.proxy.objective-b.proxy.objective||a.key.localeCompare(b.key));best=best.slice(0,8);}
   }
   for(const a of best)if(!seen.has(a.key)){seen.add(a.key);results.push(a);}
  }
  return results.map((a,i)=>({id:"candidate-"+(i+1),strategy:a.strategy,assignment:a.assignment,proxy:a.proxy}));
 }
 function example(){
  const slots=[];for(const z of [2,7,12])for(const x of [1,6,11,16,21,26])slots.push({id:"S"+slots.length,x,z,w:3,d:2,dock:[x+1,z-1]});
  const loc=[5,0,11,2,4,15,10,13],machines=loc.map((s,i)=>({id:"M"+i,label:["Receiving","Cutting","Machining","Drilling","Welding","Inspection","Assembly","Packing"][i],department:"D"+Math.floor(i/2),slot:"S"+s,fixed:i===1,w:3,d:2,availableMinutes:100000,parallel:1,moveCost:12000+i*1000,moveHours:4+i%3}));
  const route=(ids,times)=>ids.map((machine,i)=>({machine:"M"+machine,minutesPerUnit:times[i]}));
  return normalize({schema:"brainsnn.industrial-plant/v1",origin:"authored",id:"industrial-example",name:"Authored metal-products hall",columns:30,rows:16,cellM:2,source:null,blocks:[{id:"pillar",label:"Column envelope",x:14,z:5,w:1,d:1}],slots,protectedAisles:[{x:0,z:4,w:30,d:1},{x:0,z:10,w:30,d:1}],reserve:{x:25,z:0,w:5,d:4},machines,departments:Array.from({length:4},(_,i)=>({id:"D"+i,minRunning:1})),products:[{id:"P1",label:"Frame",annualUnits:24000,batchUnits:60,studyBatches:20,arrivalMinutes:45,route:route([0,1,2,4,6,7],[.4,1.5,2.5,2,.8,.5])},{id:"P2",label:"Bracket",annualUnits:18000,batchUnits:45,studyBatches:20,arrivalMinutes:55,route:route([0,1,3,5,7],[.3,1.2,1.7,.6,.5])},{id:"P3",label:"Housing",annualUnits:12000,batchUnits:40,studyBatches:20,arrivalMinutes:70,route:route([0,2,3,4,5,6,7],[.4,2,1.4,1,.5,.8,.4])}],disruptions:[{id:"aisle-A",label:"Upper cross-aisle obstruction",blocks:[{x:12,z:4,w:5,d:1}]},{id:"aisle-B",label:"Lower cross-aisle obstruction",blocks:[{x:12,z:10,w:5,d:1}]}],moveBudget:180000,currency:"CAD",forklifts:2,speedMps:1.2,handlingMinutes:1});
 }
 return {normalize,baseline,flow,capacity,candidates,example,random,overlap,inside};
})();
export const {normalize,baseline,flow,capacity,candidates,example,random,overlap,inside}=model;
