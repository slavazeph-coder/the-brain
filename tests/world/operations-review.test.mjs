import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {exampleScenario,compileScenario} from '../../brainsnn-r3f-app/public/world/operations-model.mjs';
import {createBundle,reopenBundle,digest,exportTables,parseObservationCsv,validateObservations,calibrateScenario,bindSpace,validateSpaceBinding,proposeGraceComparison,explainComparison,rankCandidates} from '../../brainsnn-r3f-app/public/world/operations-review.mjs';
import {executeOperationsTool} from '../../brainsnn-r3f-app/public/world/operations-tools.mjs';
import {isWorkbenchPage} from '../../brainsnn-r3f-app/public/world/studio.mjs';
import {siteTools} from '../../brainsnn-r3f-app/public/world/playground-catalog.mjs';

const fixture=()=>{const s=exampleScenario();s.demand.jobs=8;s.demand.interarrivalSeconds=45;s.demand.jitter=0;s.horizonSeconds=3600;return s;};
const world=()=>({schema:'brainsnn.world.v1',name:'Reviewed floor',width:80,depth:80,provenance:'observed',scaleReviewed:true,mapReviewed:true,objects:[],start:{x:1,z:1}});

test('operational review reproduces exact normalized inputs and event results',()=>{
  const base=fixture(),candidate=structuredClone(base);candidate.equipment.lifts=2;
  const original=JSON.stringify({base,candidate}),bundle=createBundle(base,candidate,{seeds:[11,23]});
  assert.equal(JSON.stringify({base,candidate}),original);
  assert.equal(digest(bundle.sourceText),bundle.sourceSha256);
  assert.equal(digest(JSON.stringify(bundle.report)),bundle.reportSha256);
  assert.deepEqual(reopenBundle(bundle),bundle);
  assert.equal(bundle.graceHandoff.executionAuthorized,false);
  for(const side of ['baselineRuns','candidateRuns'])assert.ok(bundle.report[side].every(r=>r.dispatchAllowed===false&&r.physicalValidated===false));
  const altered=structuredClone(bundle);altered.report.candidate.completed+=1;
  assert.throws(()=>reopenBundle(altered),/digest/);
  altered.reportSha256=digest(JSON.stringify(altered.report));
  assert.throws(()=>reopenBundle(altered),/reproduced/);
  const handoff=structuredClone(bundle);handoff.graceHandoff.executionAuthorized=true;
  assert.throws(()=>reopenBundle(handoff),/reproduced/);
  assert.throws(()=>createBundle(base,candidate,{seeds:[11,11]}),/distinct/);
});

test('Grace commands make real bounded changes and source-bound comparisons',()=>{
  const base=fixture();base.equipment.shuttles=2;
  assert.equal(proposeGraceComparison('Compare one lift against two',base).candidate.equipment.lifts,2);
  assert.equal(proposeGraceComparison('Compare two shuttles against four',base).candidate.equipment.shuttles,4);
  assert.throws(()=>proposeGraceComparison('Compare three lifts against two',base),/baseline has/);
  const declared=structuredClone(base);declared.id='x'.repeat(80);declared.parameterSources={'equipment.lifts':{kind:'measured',value:1,unit:'count',reference:'Counted on site'}};
  const revised=proposeGraceComparison('Use two lifts',declared).candidate;
  assert.ok(revised.id.length<=80);assert.equal(revised.parameterSources['equipment.lifts'],undefined);
  assert.equal(proposeGraceComparison('Use four-way shuttles',base).candidate.rack.shuttleType,'four-way');
  const closed=proposeGraceComparison('What happens if lift-1 is unavailable for 600 seconds?',base).candidate;
  assert.deepEqual(closed.closures.at(-1),{resourceId:'lift-1',startSeconds:0,endSeconds:600});
  assert.throws(()=>proposeGraceComparison('Delete the project and dispatch every robot',base),/Try/);
  assert.throws(()=>proposeGraceComparison('Use 999 lifts',base));
  const result=executeOperationsTool('brain_operations_propose',{baseline:base,command:'Compare one lift against two',seeds:[11]});
  assert.equal(result.graceHandoff.hardwareCommandsAllowed,false);
  assert.equal(result.sourceSha256.length,64);
  assert.equal(result.candidate.completed+result.candidate.unfinished,result.candidate.arrived);
  assert.match(result.explanation,/Unfinished work/);
});

test('review exports expose reporting-window results, resource queues and actual event history',()=>{
  const s=fixture(),b=createBundle(s,s,{seeds:[11]});
  const tables=exportTables(b);
  assert.ok(tables.metrics.includes('throughputPerHour'));
  assert.ok(tables.resources.includes('queue_seconds'));
  assert.ok(tables.jobs.includes('completed_seconds'));
  assert.ok(tables.events.includes('resource_id'));
  assert.equal(tables.events.split('\r\n').length,b.report.baselineRuns[0].events.length*2+2);
  assert.match(explainComparison(b),/saved geometry/);
});

test('observations retain unmatched work and report independent completion errors',()=>{
  const s=fixture(),b=createBundle(s,s,{seeds:[11]}),run=b.report.candidateRuns[0];
  const finished=run.jobs.filter(j=>j.completedSeconds!==null&&j.completedSeconds!==undefined);
  assert.ok(finished.length>0);
  const j=finished[0],csv=`job_id,arrival_seconds,completed_seconds\n${j.id},${j.arrivalSeconds},${j.completedSeconds}\nunknown-job,0,10\n`;
  const r=validateObservations(csv,b,{reference:'Operator log A',role:'validation'});
  assert.equal(r.matched,1);assert.deepEqual(r.extra,['unknown-job']);assert.ok(r.missing.length>0);
  assert.equal(r.metrics.completionMAESeconds,0);assert.equal(r.metrics.pairedCompletions,1);assert.equal(r.physicalValidated,false);
  assert.equal(r.sourceSha256,digest(csv));
  assert.throws(()=>validateObservations(csv,b,{reference:''}),/reference/);
  assert.throws(()=>validateObservations(`job_id,arrival_seconds,completed_seconds\n${j.id},NaN,5`,b,{reference:'bad'}),/finite/);
  assert.throws(()=>validateObservations(`job_id,arrival_seconds,completed_seconds,status\n${j.id},0,5,queued`,b,{reference:'bad'}),/disagree/);
  assert.throws(()=>validateObservations(`job_id,arrival_seconds,completed_seconds\n${j.id},0,5\n${j.id},0,5`,b,{reference:'bad'}),/unique/);
  assert.throws(()=>validateObservations(`job_id,arrival_seconds,completed_seconds\n${j.id},0,99999`,b,{reference:'bad'}),/finite/);
});

test('timing calibration changes only declared service fields and preserves evidence',()=>{
  const s=fixture(),before=JSON.stringify(s),text='resource_id,service_seconds\nstation,20\nstation,30\nhandling:load,8\n';
  const c=calibrateScenario(s,text,{reference:'Timing study A'});
  assert.equal(JSON.stringify(s),before);assert.equal(c.scenario.equipment.exitSeconds,25);assert.equal(c.scenario.equipment.loadSeconds,8);
  assert.equal(c.scenario.parameterSources['equipment.exitSeconds'].reference,'Timing study A');
  assert.equal(c.scenario.parameterSources['equipment.exitSeconds'].kind,'measured');
  assert.equal(c.physicalValidated,false);
  const b=createBundle(c.scenario,c.scenario,{seeds:[11]});
  const j=b.report.candidateRuns[0].jobs.find(j=>j.completedSeconds!==null&&j.completedSeconds!==undefined);
  assert.throws(()=>validateObservations(`job_id,arrival_seconds,completed_seconds\n${j.id},${j.arrivalSeconds},${j.completedSeconds}`,b,{reference:'Timing study A',role:'validation'}),/calibration/);
  assert.throws(()=>calibrateScenario(s,'resource_id,service_seconds\nlift-1,15',{reference:'Unknown travel'}),/unsupported/);
});

test('CSV handles quoted fields and rejects malformed or duplicate headings',()=>{
  assert.deepEqual(parseObservationCsv('job_id,note\r\njob-1,"line one\nline two, ""quoted"""\r\n'),[{job_id:'job-1',note:'line one\nline two, "quoted"'}]);
  assert.throws(()=>parseObservationCsv('job_id,job_id\na,b'),/unique/);
  assert.throws(()=>parseObservationCsv('job_id,note\na,"unclosed'),/unclosed/);
  assert.throws(()=>parseObservationCsv('job_id,note\na,"quoted"junk'),/Unexpected/);
  assert.throws(()=>parseObservationCsv('job_id,note\na,b,c'),/columns/);
});

test('site binding retains original source and conservatively rejects obstacles or insufficient space',()=>{
  const s=fixture(),map=world(),bound=bindSpace(s,map,{offsetX:2,offsetZ:2});
  assert.equal(bound.spaceBinding.sourceSha256,digest(bound.spaceBinding.sourceText));
  assert.ok(validateSpaceBinding(bound).box.w>0);
  const b=createBundle(bound,bound,{seeds:[11]});assert.deepEqual(reopenBundle(b),b);
  assert.throws(()=>bindSpace(s,{...map,width:1,depth:1,start:{x:.5,z:.5}}),/does not fit/);
  assert.throws(()=>bindSpace(s,{...map,mapReviewed:false}),/Review obstacles/);
  assert.throws(()=>bindSpace(s,{...map,objects:[{id:'unknown',x:2,z:2,w:1,d:1,h:1,kind:'unknown'}]},{offsetX:2,offsetZ:2}),/overlaps/);
  const forged=structuredClone(bound);forged.spaceBinding.widthM=81;
  assert.throws(()=>validateSpaceBinding(forged),/dimensions differ/);
  assert.ok(compileScenario(bound).geometry.length>0);
});

test('simulation-driven candidate ranking is bounded and preserves same-demand comparison',()=>{
  const s=fixture(),c=structuredClone(s);c.equipment.lifts=2;
  const ranking=rankCandidates(s,[s,c],{seeds:[11],minimumThroughput:0});
  assert.equal(ranking.rows.length,2);assert.ok(ranking.rows.some(r=>r.nondominated));
  assert.ok(ranking.rows.every(r=>Number.isFinite(r.capitalCost)&&r.sourceSha256.length===64));
  assert.ok(ranking.rows.every(r=>r.study.schema==='brainsnn.operations-study/v1'&&!r.bundle));
  const costed=rankCandidates(s,[c,s],{seeds:[11],minimumThroughput:1});
  assert.equal(costed.rows[0].capitalCost,Math.min(...costed.rows.map(r=>r.capitalCost)));
  const mismatched=structuredClone(c);mismatched.demand.jobs+=1;
  assert.throws(()=>rankCandidates(s,[mismatched],{seeds:[11]}),/demand|workload/i);
  assert.throws(()=>rankCandidates(s,Array(13).fill(s)),/twelve/);
});

test('operations stays inside the shared workspace and is callable through the local CLI',()=>{
  const tool=siteTools.find(t=>t.slug==='operations-simulator');assert.ok(tool);
  assert.equal(isWorkbenchPage(tool.target),true);
  assert.equal(isWorkbenchPage(tool.target+'&token=unrelated'),false);
  const cli=spawnSync(process.execPath,['scripts/world-operations.mjs','example'],{cwd:new URL('../../',import.meta.url),input:'{}',encoding:'utf8'});
  assert.equal(cli.status,0,cli.stderr);assert.equal(JSON.parse(cli.stdout).schema,'brainsnn.operations-scenario/v1');
});
