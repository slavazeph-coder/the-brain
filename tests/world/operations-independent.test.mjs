import test from 'node:test';
import assert from 'node:assert/strict';
import {compileScenario, exampleScenario, normalizeScenario} from '../../brainsnn-r3f-app/public/world/operations-model.mjs';
import {simulateScenario} from '../../brainsnn-r3f-app/public/world/operations-simulator.mjs';
import {displayParts, replayState} from '../../brainsnn-r3f-app/public/world/operations-view.mjs';
import {componentRestMatrix} from '../../brainsnn-r3f-app/public/world/operational-twin.mjs';
import {calibrateScenario, createBundle, exportStudy, MAX_STUDY_BYTES, parseObservationCsv, reopenStudy, validateObservations} from '../../brainsnn-r3f-app/public/world/operations-review.mjs';

const close = (actual, expected, message) => assert.ok(Math.abs(actual - expected) <= 1e-6 * Math.max(1, Math.abs(expected)), `${message}: ${actual} != ${expected}`);
const scenario = () => {
  const value = exampleScenario();
  value.demand.jobs = 40;
  value.demand.interarrivalSeconds = 10;
  value.demand.jitter = 0;
  value.horizonSeconds = 1200;
  return value;
};
const fleetKind = {'shuttle-pool':'shuttle','lift-pool':'lift','transfer-car':'transfer'};

/** An independent ledger, built only from emitted ownership/queue events. */
function resourceLedger(run, end = run.horizonSeconds) {
  const ledger = new Map(run.resources.map(resource => [resource.id, {
    id:resource.id, kind:resource.kind, capacity:resource.capacity, owners:new Set(), blocked:new Set(), queued:new Set(), closures:0,
    last:0, busySeconds:0, blockedSeconds:0, queueSeconds:0, unavailableSeconds:0,
  }]));
  function integrate(resource, time) {
    const dt = time - resource.last;
    assert.ok(dt >= 0, 'Resource events cannot move backwards in time.');
    resource.busySeconds += resource.owners.size * dt;
    resource.blockedSeconds += resource.blocked.size * dt;
    resource.queueSeconds += resource.queued.size * dt;
    resource.unavailableSeconds += Number(resource.closures > 0) * resource.capacity * dt;
    resource.last = time;
  }
  let previous = -Infinity, sequence = 0;
  for (const event of run.events) {
    assert.ok(Number.isFinite(event.time) && event.time >= previous && event.time <= run.horizonSeconds);
    assert.ok(event.sequence > sequence, 'Every emitted event has one stable identity.');
    previous = event.time; sequence = event.sequence;
    if (event.time > end) continue;
    if (event.type === 'blocked' || event.type === 'unblocked') {
      for (const id of event.heldResourceIds) {
        const resource = ledger.get(id); assert.ok(resource);
        integrate(resource, event.time);
        assert.ok(resource.owners.has(event.jobId));
        if (event.type === 'blocked') resource.blocked.add(event.jobId);
        else resource.blocked.delete(event.jobId);
      }
      // Pool waiting belongs to the allocation request. Pool blockage belongs
      // to its already acquired physical members, whose IDs the event retains.
      for (const [poolId, kind] of Object.entries(fleetKind)) {
        const pool = ledger.get(poolId);
        if (!pool || !pool.owners.has(event.jobId)) continue;
        const affected = event.heldResourceIds.some(id => ledger.get(id)?.kind === kind);
        if (!affected) continue;
        integrate(pool, event.time);
        if (event.type === 'blocked') pool.blocked.add(event.jobId);
        else pool.blocked.delete(event.jobId);
      }
      continue;
    }
    const resource = ledger.get(event.resourceId);
    if (!resource) continue;
    integrate(resource, event.time);
    if (event.type === 'acquire') {
      assert.ok(!resource.owners.has(event.jobId), 'A resource cannot be acquired twice by the same job.');
      assert.ok(resource.closures === 0, 'A closed resource cannot accept new work.');
      resource.owners.add(event.jobId);
      assert.ok(resource.owners.size <= resource.capacity, 'Declared capacity is never exceeded.');
      assert.equal(event.inUse, resource.owners.size);
    } else if (event.type === 'release') {
      assert.ok(resource.owners.delete(event.jobId), 'Every release matches a retained acquisition.');
      resource.blocked.delete(event.jobId);
      assert.equal(event.inUse, resource.owners.size);
    } else if (event.type === 'queue-enter') {
      assert.ok(!resource.queued.has(event.jobId)); resource.queued.add(event.jobId);
    } else if (event.type === 'queue-leave') {
      assert.ok(resource.queued.delete(event.jobId), 'Every departure matches one waiting job.');
    } else if (event.type === 'closed') resource.closures++;
    else if (event.type === 'opened') { assert.ok(resource.closures > 0); resource.closures--; }
  }
  for (const resource of ledger.values()) integrate(resource, end);
  return ledger;
}

test('resource use and queue metrics equal the independent integral of the event ledger', () => {
  const input = scenario();
  input.closures = [{resourceId:'lift-1',startSeconds:0,endSeconds:150}, {resourceId:'lift-1',startSeconds:100,endSeconds:250}];
  const run = simulateScenario(input, {seed:23}), ledger = resourceLedger(run);
  assert.ok(run.metrics.completed > 0 && run.metrics.unfinished > 0, 'Exercise both completed and still waiting work.');
  for (const actual of run.resources) {
    const expected = ledger.get(actual.id);
    for (const field of ['busySeconds','blockedSeconds','queueSeconds','unavailableSeconds']) close(actual[field], expected[field], `${actual.id}.${field}`);
    close(actual.utilization, expected.busySeconds / (input.horizonSeconds * actual.capacity), `${actual.id} utilization`);
    close(actual.meanQueue, expected.queueSeconds / input.horizonSeconds, `${actual.id} mean queue`);
    assert.equal(actual.inUse, expected.owners.size);
    assert.equal(actual.queueLength, expected.queued.size);
  }
  close(ledger.get('lift-1').unavailableSeconds, 250, 'Overlapping closure intervals count once');
});

test('replay state agrees with actual retained queues and overlapping closures', () => {
  for (const shuttleType of ['two-way','four-way']) {
    const input = scenario(); input.rack.shuttleType = shuttleType;
    input.closures = [{resourceId:'lift-1',startSeconds:0,endSeconds:200}, {resourceId:'lift-1',startSeconds:100,endSeconds:300}];
    const run = simulateScenario(input, {seed:11});
    for (const time of [0,150,250,300,750,input.horizonSeconds]) {
      const expected = resourceLedger(run, time), replay = replayState(run, time);
      for (const [id, resource] of expected) {
        const actual = replay.resources.get(id);
        const members = fleetKind[id] ? [...expected.values()].filter(member => member.kind === fleetKind[id]) : [];
        const closed = members.length ? members.every(member => member.closures > 0) : resource.closures > 0;
        assert.equal(actual.closed, closed, `Closure state at ${time}: ${id}`);
        assert.equal(actual.queue, resource.queued.size, `Queue at ${time}: ${id}`);
        assert.deepEqual([...actual.busy].sort(), [...resource.owners].sort(), `Active jobs at ${time}: ${id}`);
        assert.deepEqual([...actual.blocked].sort(), [...resource.blocked].sort(), `Blocked jobs at ${time}: ${id}`);
      }
    }
  }
});

test('pallet locations reconcile from arrivals, pickups, storage and departures', () => {
  const run = simulateScenario(scenario(), {seed:37});
  const slots = new Map(run.inventory.initialSlots.map(item => [item.slotId,item.palletId]));
  const pallets = new Map(run.inventory.initialSlots.map(item => [item.palletId,'stored']));
  const jobs = new Map(run.jobs.map(job => [job.id,job]));
  for (const event of run.events) {
    if (event.type === 'arrival' && event.palletId) {
      assert.ok(!pallets.has(event.palletId)); pallets.set(event.palletId, 'in-transit');
    } else if (event.type === 'inventory-pickup') {
      assert.equal(slots.get(event.slotId), event.palletId); slots.delete(event.slotId);
      assert.equal(pallets.get(event.palletId), 'stored'); pallets.set(event.palletId,'in-transit');
    } else if (event.type === 'inventory-store') {
      assert.ok(!slots.has(event.slotId));
      assert.equal(pallets.get(event.palletId),'in-transit');
      slots.set(event.slotId,event.palletId); pallets.set(event.palletId,'stored');
    } else if (event.type === 'delivery' || event.type === 'completed' && jobs.get(event.jobId).type === 'retrieve') {
      assert.equal(pallets.get(event.palletId),'in-transit'); pallets.set(event.palletId,'departed');
    }
  }
  assert.deepEqual([...slots].sort(), run.inventory.finalSlots.map(item=>[item.slotId,item.palletId]).sort());
  assert.equal([...pallets.values()].filter(value=>value==='stored').length,run.inventory.stored);
  assert.equal([...pallets.values()].filter(value=>value==='in-transit').length,run.inventory.inTransit);
  assert.equal([...pallets.values()].filter(value=>value==='departed').length,run.inventory.departed);
  assert.equal(pallets.size,run.inventory.initial+run.inventory.incoming);
  const finalReplay=replayState(run,run.horizonSeconds);
  assert.deepEqual([...finalReplay.inventory].map(([id,item])=>[item.slotId,id]).sort(),[...slots].sort());
});

test('no completed jobs means unavailable lead time while unfinished work and time remain explicit', () => {
  const input=scenario();input.horizonSeconds=10;input.demand.interarrivalSeconds=0;
  const run=simulateScenario(input,{seed:11});
  assert.equal(run.metrics.completed,0);
  assert.equal(run.metrics.arrived,input.demand.jobs);
  assert.equal(run.metrics.unfinished,input.demand.jobs);
  assert.equal(run.metrics.meanLeadSeconds,null);
  assert.equal(run.metrics.p95LeadSeconds,null);
  assert.equal(run.metrics.throughputPerHour,0);
  assert.ok(run.segments.some(segment=>segment.endSeconds>input.horizonSeconds),'An active segment may finish after the observation window.');
  assert.ok(run.events.every(event=>event.time<=input.horizonSeconds),'Future completion events must not enter the observed ledger.');
});

test('calibrated parameter provenance survives normalization and rejects edited measured values', () => {
  const input=scenario();
  const calibrated=calibrateScenario(input,'resource_id,service_seconds\nstation:exit,19\nstation:exit,21\n',{reference:'Authored service evidence for validation test'});
  const again=normalizeScenario(calibrated.scenario), source=again.parameterSources['equipment.exitSeconds'];
  assert.equal(source.value,20);assert.equal(source.samples,2);assert.equal(source.sourceSha256,calibrated.sourceSha256);
  again.equipment.exitSeconds=1;
  assert.throws(()=>normalizeScenario(again),/changed|evidence/i);
});

test('incomplete and wholly unmatched observations never produce a false zero error', () => {
  const input=scenario();input.demand.jobs=3;
  const bundle=createBundle(input,input,{seeds:[11]});
  const result=validateObservations('job_id,arrival_seconds,completed_seconds,status\nforeign-id,0,,unfinished\n',bundle,{reference:'Authored unmatched observation fixture'});
  assert.equal(result.matched,0);assert.deepEqual(result.extra,['foreign-id']);
  assert.equal(result.metrics.pairedCompletions,0);
  assert.equal(result.metrics.completionMAESeconds,null);
  assert.equal(result.metrics.leadMAESeconds,null);
  assert.equal(result.physicalValidated,false);
});

test('a dense maximum-job repeated study exports within the same byte budget accepted by reopen', () => {
  const input=exampleScenario();
  Object.assign(input.rack,{lanes:5,levels:6,depth:20});
  Object.assign(input.equipment,{shuttles:16,lifts:4});
  Object.assign(input.demand,{jobs:300,initialInventory:400,interarrivalSeconds:10});
  input.horizonSeconds=7200;
  const bundle=createBundle(input,input,{seeds:[11,23,37,53,79]});
  assert.ok(new TextEncoder().encode(JSON.stringify(bundle.report)).byteLength > MAX_STUDY_BYTES, 'The fixture must exercise a report too large to embed in the saved study.');
  const study=exportStudy(bundle),serialized=JSON.stringify(study);
  assert.equal(study.schema,'brainsnn.operations-study/v1');
  assert.equal(study.report,undefined,'The retained inputs reproduce the full report instead of duplicating all event traces.');
  assert.ok(new TextEncoder().encode(serialized).byteLength<=MAX_STUDY_BYTES);
  const reopened=reopenStudy(serialized);
  assert.equal(reopened.reportSha256,bundle.reportSha256);
  assert.equal(reopened.sourceText,bundle.sourceText);
  assert.deepEqual(reopened.report.candidate,bundle.report.candidate);
});

test('observation limits apply to array input and UTF-8 bytes rather than only string length', () => {
  const overLimit='é'.repeat(1100000);
  const csv='resource_id,service_seconds,notes\nstation:exit,20,'+overLimit+'\n';
  assert.ok(csv.length<2*1024*1024);
  assert.throws(()=>parseObservationCsv(csv),/2 MiB/);
  assert.throws(()=>parseObservationCsv([{resource_id:'station:exit',service_seconds:20,notes:overLimit}]),/2 MiB/);
  assert.deepEqual(parseObservationCsv('resource_id,service_seconds,notes\nstation:exit,20,café\n'),[{resource_id:'station:exit',service_seconds:'20',notes:'café'}]);
});

test('routine re-exports of calibration data cannot be presented as independent validation', () => {
  const csv='resource_id,service_seconds,job_id,arrival_seconds,completed_seconds\nstation:exit,19,job-0001,0,100\nstation:exit,21,job-0002,1,120\n';
  const calibrated=calibrateScenario(scenario(),csv,{reference:'Authored calibration period'});
  const source=normalizeScenario(calibrated.scenario).parameterSources['equipment.exitSeconds'];
  assert.match(source.canonicalSourceSha256,/^[a-f0-9]{64}$/);
  const bundle=createBundle(calibrated.scenario,calibrated.scenario,{seeds:[11]});
  const reordered='completed_seconds,arrival_seconds,job_id,service_seconds,resource_id\r\n120.0,1.0,job-0002,21.0,station:exit\r\n100.0,0.0,job-0001,19.0,station:exit\r\n';
  const numericRows=[{completed_seconds:120,arrival_seconds:1,job_id:'job-0002',service_seconds:21,resource_id:'station:exit'},{completed_seconds:100,arrival_seconds:0,job_id:'job-0001',service_seconds:19,resource_id:'station:exit'}];
  for(const input of [csv.replaceAll('\n','\r\n'),reordered,numericRows]) {
    assert.throws(()=>validateObservations(input,bundle,{reference:'Different label on the same period',role:'validation'}),/used for calibration/);
  }
  const reused=validateObservations(reordered,bundle,{reference:'Declared reuse for calibration',role:'calibration'});
  assert.equal(reused.role,'calibration');
  assert.equal(reused.physicalValidated,false);
});

test('every operational display part satisfies the actual shared renderer contract', () => {
  const warehouse=compileScenario(exampleScenario()),delivery=compileScenario(exampleScenario('service-delivery'));
  const contextual={...warehouse,space:{origin:[-12,0,25],world:{width:80,depth:70,objects:[{id:'retained-obstacle',x:40,z:25,w:3,d:4,h:2}]}}};
  const cases=[displayParts(warehouse),displayParts(delivery,['fixture-pallet']),displayParts(contextual,['fixture-pallet']),displayParts(null)];
  for(const parts of cases) {
    assert.ok(parts.length>0);
    assert.equal(new Set(parts.map(part=>part.componentId)).size,parts.length);
    for(const part of parts) {
      const matrix=componentRestMatrix(part);
      assert.equal(matrix.length,16);
      assert.ok(matrix.every(Number.isFinite),`${part.componentId} must be accepted by both real renderer paths.`);
      assert.deepEqual(matrix.slice(12,15),part.centre);
      assert.ok(part.size.length===3&&part.size.every(value=>Number.isFinite(value)&&value>0));
    }
  }
  assert.deepEqual(cases[2][0].centre,warehouse.geometry[0].position.map((value,index)=>value+contextual.space.origin[index]));
  assert.ok(cases[2].some(part=>part.componentId==='context:retained-obstacle'));
  assert.ok(cases[2].some(part=>part.componentId==='cargo:fixture-pallet'));
});
