import * as model from './industrial-planning-core.mjs';
import {run} from './industrial-planning-evaluator.mjs';
import {normalizeWorld,planningGate} from './core.mjs';
import {sha256} from './projects-sha256.mjs';
const hash=text=>Array.from(sha256(new TextEncoder().encode(text)),b=>b.toString(16).padStart(2,'0')).join('');
const check=(v,m)=>{if(!v)throw Error(m)};
export function createBundle(raw,options){
 const plant=model.normalize(raw),sourceText=JSON.stringify(plant);
 return {schema:'brainsnn.industrial-review-bundle/v1',sourceText,sourceSha256:hash(sourceText),report:run(plant,options)};
}
export function reopenBundle(b){
 check(b?.schema==='brainsnn.industrial-review-bundle/v1'&&typeof b.sourceText==='string'&&b.sourceText.length<=2*1024*1024&&hash(b.sourceText)===b.sourceSha256,'Plant source digest mismatch.');
 const p=model.normalize(JSON.parse(b.sourceText)),again=createBundle(p,b.report?.options);
 check(again.sourceText===b.sourceText&&JSON.stringify(again.report)===JSON.stringify(b.report),'Report differs from reproduced study.');
 return again;
}
// A conservative reference template: all existing obstacles are blocked until a
// planner explicitly classifies movable equipment, surveys slots and supplies
// operating data. No map flags, robot commands or machine assumptions are inferred.
export function mapTemplate(raw,cellM){
 check(typeof cellM==='number'&&Number.isFinite(cellM)&&cellM>=.25&&cellM<=6,'Choose grid size 0.25–6 metres.');
 const world=normalizeWorld(raw),reason=planningGate(world);if(reason)throw Error(reason);
 check(!world.floor,'Rectangular reference only; polygon floors need manual surveyed layout conversion.');
 const columns=Math.floor(world.width/cellM),rows=Math.floor(world.depth/cellM);
 check(columns>=4&&rows>=4&&columns<=60&&rows<=60&&columns*rows<=3600,'Choose a grid that fits 4–60 cells per axis.');
 const blocks=[];
 for(const [i,o] of world.objects.entries()){
  const x=Math.max(0,Math.floor(o.x/cellM)),z=Math.max(0,Math.floor(o.z/cellM)),X=Math.min(columns,Math.ceil((o.x+o.w)/cellM)),Z=Math.min(rows,Math.ceil((o.z+o.d)/cellM));
  if(X>x&&Z>z)blocks.push({id:'map-block-'+i,label:o.name||o.kind,x,z,w:X-x,d:Z-z,sourceObjectId:o.id,kind:o.kind});
 }
 const sourceText=JSON.stringify(world);
 return {schema:'brainsnn.industrial-map-template/v1',sourceText,sourceMapSha256:hash(sourceText),sourceProvenance:world.provenance,columns,rows,cellM,blocks,excludedBoundaryM:{x:world.width-columns*cellM,z:world.depth-rows*cellM},requiresOperatorInputs:['Reviewed machine identity and footprints','Allowed slots and access points','Protected aisles and new-line envelope','Material routing, demand, processing time','Fleet, costs, downtime, and continuity assumptions'],metricVerified:false,dispatchAllowed:false};
}
function chosen(bundle,id){const c=id==='baseline'?bundle.report.baseline:bundle.report.candidates.find(x=>x.id===id);check(c,'Unknown alternative.');return c;}
const csvCell=v=>{let s=String(v??'');if(typeof v==='string'&&/^[=+\-@\t\r]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';};
const csv=(header,rows)=>[header,...rows].map(row=>row.map(csvCell).join(',')).join('\r\n')+'\r\n';
export function exportTables(bundle,id){
 const p=model.normalize(JSON.parse(bundle.sourceText)),c=chosen(bundle,id),b=bundle.report;
 const table={capacity:csv(['machine','department','demand_minutes','available_minutes','utilization','overloaded'],b.capacity.map(x=>[x.machine,x.department,x.demandMinutes,x.availableMinutes,x.utilization,x.overloaded])),
 flow:csv(['from','to','annual_units','annual_loaded_trips','route_m','annual_loaded_m'],c.normal.rows.map(x=>[x.from,x.to,x.annualUnits,x.annualTrips,x.distanceM,x.distanceM===null?null:x.distanceM*x.annualTrips])),
 products:csv(['product','label','annual_batches','baseline_annual_loaded_m','candidate_annual_loaded_m','delta_annual_loaded_m'],c.productDistances.map(x=>[x.product,x.label,x.annualTrips,x.baselineAnnualLoadedM,x.annualLoadedM,x.deltaAnnualLoadedM])),
 moves:csv(['step','machine','from','to','temporary','currency','cost','downtime_machine_hours','department_running_count','access_grid_m'],c.relocation.steps.map((x,i)=>[i+1,x.machine,x.from,x.to,x.temporary,p.currency,x.cost,x.downtimeHours,x.departmentRunning,x.accessDistanceM])),
 alternatives:csv(['id','strategy','feasible','frontier','free_reserve_m2','annual_loaded_m','move_cost','currency','downtime_machine_hours','disruption_failures','mean_lead_minutes','mean_loaded_m_study','mean_empty_m_study'],[b.baseline,...b.candidates].map(x=>[x.id,x.strategy,x.feasible,b.frontier.includes(x.id),x.freeReserveM2,x.normal.annualLoadedM,x.relocation.cost,p.currency,x.relocation.downtimeMachineHours,x.resilience.filter(y=>!y.connected).length,x.simulation?.meanLeadMinutes,x.simulation?.loadedM,x.simulation?.emptyM])),
 simulation:csv(['seed','batches','loaded_m','empty_m','mean_lead_minutes','p95_lead_minutes','machine_wait_minutes','forklift_wait_minutes','last_completion_minutes'],c.seedResults.map((x,i)=>[b.options.seeds[i],x.batches,x.loadedM,x.emptyM,x.meanLeadMinutes,x.p95LeadMinutes,x.machineWaitMinutes,x.forkliftWaitMinutes,x.lastCompletionMinutes])),
 risks:csv(['status','risk_or_review_requirement'],c.warnings.map(w=>['review-required',w]))};
 return table;
}
export function exportDxf(bundle,id){
 const p=model.normalize(JSON.parse(bundle.sourceText)),c=chosen(bundle,id);check(id==='baseline'||c.feasible,'Only a feasible study candidate can be exported as a block drawing.');
 const lines=['0','SECTION','2','HEADER','9','$ACADVER','1','AC1015','9','$INSUNITS','70','6','0','ENDSEC','0','SECTION','2','ENTITIES'];
 const emit=(layer,x,z,X,Z)=>lines.push('0','LINE','8',layer,'10',String(x*p.cellM),'20',String(z*p.cellM),'30','0','11',String(X*p.cellM),'21',String(Z*p.cellM),'31','0');
 const rect=(layer,b)=>{const {x,z,w,d}=b;emit(layer,x,z,x+w,z);emit(layer,x+w,z,x+w,z+d);emit(layer,x+w,z+d,x,z+d);emit(layer,x,z+d,x,z);};
 rect('HALL',{x:0,z:0,w:p.columns,d:p.rows});
 p.blocks.forEach(b=>rect('FIXED',b));p.protectedAisles.forEach(b=>rect('AISLE_REVIEW',b));rect('NEW_LINE_ENVELOPE',p.reserve);
 for(const m of p.machines){const s=p.slots.find(x=>x.id===c.assignment[m.id]);rect('MACHINE_'+m.id,{x:s.x,z:s.z,w:m.w,d:m.d});lines.push('0','TEXT','8','LABELS','10',String((s.x+.1)*p.cellM),'20',String((s.z+.3)*p.cellM),'30','0','40',String(p.cellM*.25),'1',m.id);}
 return [...lines,'0','ENDSEC','0','EOF',''].join('\r\n');
}
