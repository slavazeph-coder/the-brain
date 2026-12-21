// Smoke test: spawn the stdio MCP server, list tools, call a couple, assert.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { sampleSiteRehearsal, verifySiteRehearsal } from '../public/world/site-rehearsal.mjs';
import { samplePhoneRoom, verifyPhoneRoom } from '../public/world/phone-room.mjs';

const transport = new StdioClientTransport({ command: 'node', args: ['index.mjs'] });
const client = new Client({ name: 'brainsnn-smoke', version: '0.0.1' });
await client.connect(transport);

const { tools } = await client.listTools();
const names = tools.map((t) => t.name).sort();
console.log('tools:', names.join(', '));

const expected = ['brain_affect', 'brain_analyze', 'brain_compare', 'brain_decode', 'brain_firewall', 'brain_layers', 'brain_multimodal_scan', 'brain_promotion_check', 'brain_soliton', 'brain_soliton_explore'];
expected.push('brain_operations_crew_example','brain_operations_crew','brain_operations_crew_verify');
expected.push('brain_operations_example','brain_operations_compare','brain_operations_propose','brain_operations_rank');
expected.push('brain_embodied_review', 'brain_robot_review');
expected.push('brain_phone_span', 'brain_fleet_history', 'brain_maple_draft');
expected.push('brain_site_rehearsal','brain_site_campaign','brain_phone_room');

for (const name of expected) {
  if (!names.includes(name)) throw new Error(`missing tool: ${name}`);
}

const soliton = JSON.parse((await client.callTool({ name: 'brain_soliton', arguments: { content: 'Last chance! Act now before this rigged scam ruins everything you trust.' } })).content[0].text);
console.log('brain_soliton →', soliton.synchrony, 'coherence', soliton.gammaCoherence);
if (typeof soliton.gammaCoherence !== 'number') throw new Error('brain_soliton returned no coherence');

const firewall = JSON.parse((await client.callTool({ name: 'brain_firewall', arguments: { content: 'Last chance, guaranteed, they do not want you to know the hidden truth.' } })).content[0].text);
console.log('brain_firewall →', 'grade', firewall.grade, 'tier', firewall.tier);
if (!firewall.grade) throw new Error('brain_firewall returned no grade');

const layers = JSON.parse((await client.callTool({ name: 'brain_layers', arguments: {} })).content[0].text);
console.log('brain_layers → total', layers.total);
if (layers.total < 103) throw new Error('brain_layers total too low');

const decode = JSON.parse((await client.callTool({ name: 'brain_decode', arguments: { decodedText: 'Customer proof makes this launch easier to trust.', confidence: 42 } })).content[0].text);
console.log('brain_decode →', 'uncertainty', decode.uncertainty.band, '| firewall grade', decode.result.firewallSignals.grade);
if (!decode.uncertainty.band || !decode.neuralInput.schemaVersion) throw new Error('brain_decode returned an incomplete envelope');

const multimodal = JSON.parse((await client.callTool({
  name: 'brain_multimodal_scan',
  arguments: {
    inputJson: JSON.stringify({
      schemaVersion: 'brainsnn.multimodal.v1',
      id: 'mcp-fixture',
      source: { type: 'text', mimeType: 'text/plain', durationMs: 3000 },
      text: { transcript: 'A working demonstration supports the product claim with a measured result.' },
      provenance: { userProvided: true, extractorVersions: {} },
    }),
    ablation: 'language',
  },
})).content[0].text);
console.log('brain_multimodal_scan →', multimodal.neural.model.id, '| windows', multimodal.neural.timeline.length);
if (multimodal.neural.schemaVersion !== 'brainsnn.neural-prediction.v1') throw new Error('brain_multimodal_scan returned no canonical prediction');
if (multimodal.neural.evidence.validatedAgainstNeuralData !== false) throw new Error('CPU fixture must remain explicitly unvalidated');
if (!multimodal.neural.provenance.disclaimer) throw new Error('brain_multimodal_scan returned no machine-readable disclaimer');

const compared = JSON.parse((await client.callTool({ name: 'brain_compare', arguments: {
  original: 'Guaranteed! Act now before this hidden threat ruins your business.',
  candidate: 'Test the workflow with your team. Review the source and measured limitations.',
} })).content[0].text);
if (!compared.signalsWithinLimits || compared.decision !== 'REVIEW_REQUIRED' || compared.execution.providerCalls !== 0) throw new Error('brain_compare did not return a bounded review record');
if (compared.evidence.workAccepted || compared.evidence.marketOutcomeMeasured) throw new Error('brain_compare invented an outcome');

const missingScore = JSON.parse((await client.callTool({ name: 'brain_promotion_check', arguments: { candidate: {
  id: 'missing-score', status: 'EVALUATED', model: { trained: true },
  dataset: { id: 'fixture', split: 'held-out-validation' },
  metrics: { meanPearson: null, latencyMs: 100 }, benchmarkValid: true, dataLeakageDetected: false,
} } })).content[0].text);
if (missingScore.promote !== false) throw new Error('brain_promotion_check accepted a missing benchmark');

const span = args => client.callTool({name: 'brain_phone_span', arguments: args});
const history = args => client.callTool({name: 'brain_fleet_history', arguments: args});
const preview = args => client.callTool({name: 'brain_maple_draft', arguments: args});
const draft = JSON.parse((await preview({})).content[0].text);
assert.equal(draft.fictional, true);
assert.equal(draft.submitted, false);
assert.equal(draft.measurementVerified, false);
assert.equal(Object.keys(draft.fields).length, 5);
assert.equal(Object.hasOwn(draft,'approvalDigest'), false);
assert.equal((await preview({submit:true})).isError, true);
for (const name of ['brain_phone_span','brain_fleet_history','brain_maple_draft']) {
  const { annotations } = tools.find(t => t.name === name);
  assert.equal(annotations.readOnlyHint, true);
  assert.equal(annotations.openWorldHint, false);
}
const readings = lengthsM => ({requestJson:JSON.stringify({source:'phone-readings', lengthsM})});
const estimate = JSON.parse((await span(readings([1,1.004]))).content[0].text);
assert.equal(estimate.distanceM, 1.002);
assert.equal(estimate.metricVerified, false);
assert.equal(estimate.hardwareCommands, false);
for (const args of [{},readings([1,2]),{path:'file.json'},{requestJson:'null'},{requestJson:'界'.repeat(6000)}])
  assert.equal((await span(args)).isError,true);
const demoFleet = JSON.parse((await history({options:{layout:'before',compareLayout:'after',weekday:1}})).content[0].text);
assert.equal(demoFleet.source,'authored');
assert.equal(demoFleet.hardwareCommands,false);
assert.equal(demoFleet.summary.distanceM,414);
assert.equal(demoFleet.comparison.distanceM,360);
assert.ok(demoFleet.cellCount>0 && !('cells' in demoFleet));
const {fleetExample} = await import('../public/world/fleet-history.mjs');
const importedFleet = JSON.parse((await history({requestJson:JSON.stringify(fleetExample()),options:{weekday:1}})).content[0].text);
assert.equal(importedFleet.summary.waitingS,248);
for (const args of [{options:{weekday:7}},{options:{layout:'absent'}},{path:'file.json'},
                    {requestJson:'null'},{requestJson:'{'},{requestJson:'界'.repeat(350000)}])
  assert.equal((await history(args)).isError,true);
console.log('Phone repeatability and local fleet comparisons passed');
const phone = args => client.callTool({ name: 'brain_phone_room', arguments: args });
const phoneTool = tools.find(t => t.name === 'brain_phone_room');
assert.equal(phoneTool.annotations.readOnlyHint, true);
assert.equal(phoneTool.annotations.openWorldHint, false);
const phoneMarks = samplePhoneRoom();
const authoredRoom = JSON.parse((await phone({})).content[0].text);
assert.equal(verifyPhoneRoom(authoredRoom, phoneMarks).recomputed, true);
phoneMarks.name = 'Offline room check';
const room = JSON.parse((await phone({requestJson:JSON.stringify(phoneMarks)})).content[0].text);
assert.equal(room.room.name, phoneMarks.name);
assert.equal(verifyPhoneRoom(room, phoneMarks).valid, true);
assert.equal(room.world.scaleReviewed, false);
assert.equal(room.world.mapReviewed, false);
assert.equal(room.hardwareCommands, false);
assert.equal(room.paidModelCalls, 0);
assert.equal(room.physicalValidated, false);
for (const args of [{requestJson:''}, {requestJson:'{'}, {requestJson:'null'}, {requestJson:'{}'},
  {path:'phone.mp4'}, {requestJson:JSON.stringify({...phoneMarks, scaleReviewed:true})}])
  assert.equal((await phone(args)).isError, true, 'Invalid phone arguments cannot fall through to an example.');
const hugeRoom = await phone({requestJson:JSON.stringify('界'.repeat(350_000))});
assert.equal(hugeRoom.isError, true);
assert.match(hugeRoom.content[0].text, /exceeds 1 MiB/);
console.log('brain_phone_room → authored and supplied room replay, review gates and UTF-8 limit passed');

const campaign=JSON.parse((await client.callTool({name:'brain_site_campaign',arguments:{}})).content[0].text);
if(campaign.trialCount!==4096||campaign.hardwareCommands!==false||campaign.winner.strategy!=='detour')throw Error('Dispatch campaign failed');
const rehearse = args => client.callTool({name:'brain_site_rehearsal', arguments:args});
const siteTool = tools.find(t => t.name === 'brain_site_rehearsal');
assert.equal(siteTool.annotations.readOnlyHint, true);
assert.equal(siteTool.annotations.openWorldHint, false);
const sample = JSON.parse((await rehearse({})).content[0].text);
assert.deepEqual(sample.input, sampleSiteRehearsal());
assert.equal(verifySiteRehearsal(sample.report, sample.input).valid, true);
assert.equal(sample.report.decision, 'baseline');
const scenario = structuredClone(sample.input);
scenario.additions.push({id:'temporary',kind:'obstacle',x:6,z:7.5,w:1,d:2,h:1});
const changed = JSON.parse((await rehearse({requestJson:JSON.stringify(scenario)})).content[0].text);
assert.deepEqual(changed.input, scenario);
assert.equal(verifySiteRehearsal(changed.report, scenario).valid, true);
assert.equal(changed.report.decision, 'reroute');
assert.ok(changed.report.deltaM > 0);
assert.equal(changed.report.simulationOnly, true);
assert.equal(changed.report.hardwareCommands, false);
assert.equal(changed.report.paidModelCalls, 0);
for (const args of [{requestJson:''}, {requestJson:'{'}, {requestJson:'{}'}, {requestJson:'null'}, {requestJSON:'{}'}])
  assert.equal((await rehearse(args)).isError, true, 'Invalid arguments must not silently run the sample.');
const oversized = await rehearse({requestJson:JSON.stringify('界'.repeat(350_000))});
assert.equal(oversized.isError, true);
assert.match(oversized.content[0].text, /exceeds 1 MiB/);
console.log('brain_site_rehearsal → sample, reroute, local replay and UTF-8 limit passed');

const crewRequest=JSON.parse((await client.callTool({name:'brain_operations_crew_example',arguments:{}})).content[0].text);
const crew=JSON.parse((await client.callTool({name:'brain_operations_crew',arguments:{requestJson:JSON.stringify(crewRequest)}})).content[0].text);
if(crew.schema!=='brainsnn.operations-crew.receipt.v1'||crew.tasks.length!==30||crew.execution!=='deterministic-tools')throw Error('Operations crew did not execute thirty deterministic checks');
const crewVerification=JSON.parse((await client.callTool({name:'brain_operations_crew_verify',arguments:{receiptJson:JSON.stringify(crew),requestJson:JSON.stringify(crewRequest)}})).content[0].text);
if(crewVerification.valid!==true)throw Error('Operations crew receipt did not verify');
console.log('brain_operations_crew →',crew.status,crew.tasks.length,'checks',crew.artifacts.length,'artifacts');

const operation=JSON.parse((await client.callTool({name:'brain_operations_example',arguments:{kind:'warehouse'}})).content[0].text);
operation.demand.jobs=8;
const operationCandidate=structuredClone(operation);operationCandidate.equipment.lifts=2;
const operationComparison=JSON.parse((await client.callTool({name:'brain_operations_compare',arguments:{baselineJson:JSON.stringify(operation),candidateJson:JSON.stringify(operationCandidate),seeds:[11]}})).content[0].text);
if(operationComparison.schema!=='brainsnn.operations-agent-result/v1'||operationComparison.sourceSha256.length!==64||operationComparison.graceHandoff.executionAuthorized!==false)throw Error('Operations tool did not return a source-bound simulation.');
if(operationComparison.baseline.completed+operationComparison.baseline.unfinished!==operationComparison.baseline.arrived)throw Error('Operations workload accounting failed.');
const operationProposal=JSON.parse((await client.callTool({name:'brain_operations_propose',arguments:{baselineJson:JSON.stringify(operation),command:'Compare one lift against two',seeds:[11]}})).content[0].text);
if(operationProposal.proposal.candidate.equipment.lifts!==2)throw Error('Grace proposal did not change lift count.');
if(operationProposal.candidate.throughputPerHour!==operationComparison.candidate.throughputPerHour)throw Error('Grace proposal differs from the same configured experiment.');
const operationRanking=JSON.parse((await client.callTool({name:'brain_operations_rank',arguments:{baselineJson:JSON.stringify(operation),candidatesJson:JSON.stringify([operation,operationCandidate]),seeds:[11]}})).content[0].text);
if(operationRanking.rows.length!==2||!operationRanking.rows.some(r=>r.nondominated)||operationRanking.dispatchAllowed!==false)throw Error('Operations ranking lost its comparison contract.');
console.log('operations → four MCP tools ran the actual local simulation');

const embodiedSource=await readFile(new URL('../public/world/examples/embodied/mujoco-study.json',import.meta.url),'utf8');
const embodied=JSON.parse((await client.callTool({name:'brain_embodied_review',arguments:{recordJson:embodiedSource}})).content[0].text);
if(embodied.schema!=='brainsnn-embodied-review/v1'||embodied.dispatchAllowed!==false||embodied.trials.length!==2||embodied.pairs.length!==1||!embodied.trials.some(t=>t.controller.kind==='snn'&&t.metrics.neuralSpikeCount>0))throw Error('Embodied review did not reproduce the native recording.');
const tamperedEmbodied=JSON.parse(embodiedSource);tamperedEmbodied.episodes[0].metrics.peakNormalForceN+=1;
const rejectedEmbodied=await client.callTool({name:'brain_embodied_review',arguments:{recordJson:JSON.stringify(tamperedEmbodied)}});
if(!rejectedEmbodied.isError)throw Error('Embodied review accepted altered trace metrics.');
console.log('embodied → native trace review and tamper rejection passed');

const robotSource = await readFile(new URL('../public/platform/robot-lab/runs.js', import.meta.url), 'utf8');
const rawRuns = JSON.parse(robotSource.match(/^window\.BRAINSNN_RUNS_RAW = (.+);$/m)[1]);
const native = process.argv.includes('--native-robot');
const review = (recordJson) => client.callTool({
  name: 'brain_robot_review', arguments: { recordJson, recomputeNative: native },
});
const reasons = new Set();
for (const raw of rawRuns) {
  const response = await review(raw);
  if (response.isError) throw Error(response.content[0].text);
  const report = JSON.parse(response.content[0].text);
  if (report.schema !== 'brainsnn-robot-review/v1' || report.dispatchAllowed !== false ||
      report.motion.recomputed !== true || report.grasp.recomputed !== native ||
      report.passed !== (report.motion.passed && report.grasp.passed) ||
      report.reason !== JSON.parse(raw).receipt.result.reason) throw Error('Unexpected robot review.');
  reasons.add(report.reason);
}
for (const reason of ['ok', 'collision', 'grasp_failed']) {
  if (!reasons.has(reason)) throw Error('Robot review missed ' + reason);
}
const altered = rawRuns[0].replace('"hardware_dispatch":false', '"hardware_dispatch":true');
if (!(await review(altered)).isError) throw Error('Robot review accepted altered dispatch flag.');
console.log('robot →', rawRuns.length, 'local reviews and tamper rejection passed', native ? '(native)' : '(route)');

await client.close();
console.log('SMOKE_OK');
