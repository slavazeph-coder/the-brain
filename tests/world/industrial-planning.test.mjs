import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../../brainsnn-r3f-app/public/world/industrial-planning-core.mjs';
import * as E from '../../brainsnn-r3f-app/public/world/industrial-planning-evaluator.mjs';
import {createBundle,reopenBundle,exportTables,exportDxf,mapTemplate} from '../../brainsnn-r3f-app/public/world/industrial-planning-review.mjs';
test('independent authored comparison preserves source, capacity, fixed equipment, area and budget',()=>{
 const p=M.example(),source=JSON.stringify(p),r=E.run(p,{trials:300,seeds:[11,23,37]});
 assert.equal(JSON.stringify(p),source);assert.equal(r.baseline.normal.annualLoadedM,173600);assert.equal(r.baseline.freeReserveM2,56);assert.equal(r.reserveTargetM2,80);
 const good=r.candidates.filter(c=>c.feasible);assert.ok(good.length>0);assert.ok(good.some(c=>c.normal.annualLoadedM<r.baseline.normal.annualLoadedM));
 for(const c of good){assert.equal(c.freeReserveM2,80);assert.equal(c.assignment.M1,p.machines.find(x=>x.id==='M1').slot);assert.ok(c.relocation.cost<=p.moveBudget);assert.equal(c.dispatchAllowed,false);assert.ok(c.seedResults.every(x=>x.batches===60));assert.equal(c.relocation.cost,c.relocation.steps.reduce((s,x)=>s+x.cost,0));}
 assert.ok(r.frontier.every(id=>good.some(c=>c.id===id)));assert.equal(r.physicalValidated,false);
});
test('disruption can disconnect the hall and inadequate budget cannot claim a plan',()=>{
 const p=M.example(),a=M.baseline(p);assert.equal(E.routes(p,a,false,[{x:15,z:0,w:1,d:16}]).connected,false);
 const r=E.run({...p,moveBudget:0},{trials:50,seeds:[11]});assert.equal(r.candidates.length,0);
 const fixed=p.machines.map(m=>m.id==='M0'?{...m,fixed:true}:m);assert.equal(M.candidates({...p,machines:fixed},17,30).length,0);
 assert.throws(()=>M.normalize({...p,slots:[p.slots[0],{...p.slots[0],id:'dup-geometry'}]}),/Overlapping/);
});
test('serial staging and continuity are checked before a move',()=>{
 const p=M.example(),a=M.baseline(p);[a.M2,a.M3]=[a.M3,a.M2];const m=E.movePlan(p,a);assert.ok(m.complete);assert.ok(m.steps.some(x=>x.temporary));
 const blocked={...p,departments:p.departments.map(d=>d.id==='D1'?{...d,minRunning:2}:d)};assert.equal(E.movePlan(blocked,a).complete,false);
});
test('receipts reproduce, tampering fails and Excel-compatible tables / DXF use declared data',()=>{
 const p=M.example(),b=createBundle(p,{trials:60,seeds:[11]}),good=b.report.candidates.find(x=>x.feasible);
 assert.deepEqual(reopenBundle(b),b);assert.throws(()=>reopenBundle({...b,sourceText:b.sourceText+' '}),/digest/);
 const t=structuredClone(b);t.report.dispatchAllowed=true;assert.throws(()=>reopenBundle(t),/differs/);
 const id=good?.id??'baseline',tables=exportTables(b,id);assert.ok(tables.capacity.includes('utilization'));assert.ok(tables.flow.includes('annual_loaded_m'));assert.ok(tables.moves.includes('downtime_machine_hours'));assert.match(exportDxf(b,id),/\$INSUNITS\r\n70\r\n6/);
});
test('map reference keeps unknowns blocked and refuses unreviewed geometry',()=>{
 const world={schema:'brainsnn.world.v1',name:'Reviewed sample',width:20,depth:12,provenance:'observed',scaleReviewed:true,mapReviewed:true,objects:[{id:'unknown',name:'unknown area',x:2.1,z:2.2,w:1,d:1,h:1,kind:'unknown'}],start:{x:1,z:1}};
 const t=mapTemplate(world,2);assert.equal(t.blocks[0].kind,'unknown');assert.equal(t.blocks[0].x,1);assert.equal(t.blocks[0].w,1);assert.equal(t.dispatchAllowed,false);assert.equal(t.sourceMapSha256.length,64);assert.throws(()=>mapTemplate({...world,mapReviewed:false},2),/Review obstacles/);
});

test('independent replay detects forged move records and capacity overloads stay unqualified',()=>{
 const p=M.example(),r=E.run(p,{trials:60,seeds:[11]});
 const c=r.candidates.find(x=>x.feasible);assert.ok(c);assert.equal(c.relocationReplay.valid,true);
 assert.equal(E.verifyMoveSequence(p,c.assignment,c.relocation).valid,true);
 const altered=structuredClone(c.relocation);altered.steps[0].cost+=1;assert.equal(E.verifyMoveSequence(p,c.assignment,altered).valid,false);
 assert.equal(c.productDistances.reduce((n,x)=>n+x.annualLoadedM,0),c.normal.annualLoadedM);
 assert.equal(c.productDistances.reduce((n,x)=>n+x.deltaAnnualLoadedM,0),c.normal.annualLoadedM-r.baseline.normal.annualLoadedM);
 const over=E.run({...p,machines:p.machines.map(m=>({...m,availableMinutes:100}))},{trials:30,seeds:[11]});assert.equal(over.baseline.capacityWithinDemand,false);assert.ok(over.candidates.every(x=>!x.feasible));assert.ok(over.candidates.some(x=>x.layoutFeasible));
});
