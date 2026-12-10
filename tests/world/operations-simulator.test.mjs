import test from 'node:test';
import assert from 'node:assert/strict';
import {exampleScenario, normalizeScenario, compileScenario, frozenDemand} from '../../brainsnn-r3f-app/public/world/operations-model.mjs';
import {simulateScenario, compareScenarios} from '../../brainsnn-r3f-app/public/world/operations-simulator.mjs';

const near = (a, b, tolerance = 1e-7) => assert.ok(Math.abs(a - b) <= tolerance, `${a} differs from ${b}`);
function small() {
  const s = exampleScenario(); s.rack = {...s.rack, lanes: 1, levels: 1, depth: 1};
  s.equipment = {...s.equipment, shuttles: 1, lifts: 0};
  s.demand = {...s.demand, jobs: 1, interarrivalSeconds: 0, jitter: 0, storageFraction: 0, initialInventory: 1};
  s.horizonSeconds = 1000; return s;
}

test('one retrieval agrees with a separately calculated travel, load, handoff and station timeline', () => {
  const s = small(), e = s.equipment, run = simulateScenario(s);
  const expected = 2 * s.rack.bayDepthM / e.shuttleSpeedMps + 2 * e.loadSeconds + (9 - 6.5) / e.shuttleSpeedMps + e.transferSeconds + e.exitSeconds;
  near(run.jobs[0].completedSeconds, expected); near(run.metrics.meanLeadSeconds, expected);
  assert.equal(run.metrics.completed, 1); assert.equal(run.metrics.unfinished, 0);
  near(run.metrics.throughputPerHour, 3600 / s.horizonSeconds);
  assert.equal(run.inventory.stored, 0); assert.equal(run.inventory.departed, 1);
  assert.equal(run.deadlock, null);
});

test('resource closure causes the exact independently expected wait and clipped utilization', () => {
  const s = small(); s.closures = [{resourceId: 'track-L1-N1', startSeconds: 0, endSeconds: 40}];
  const baseline = simulateScenario(small()), closed = simulateScenario(s);
  near(closed.jobs[0].completedSeconds - baseline.jobs[0].completedSeconds, 40);
  near(closed.jobs[0].waitSeconds, 40);
  const track = closed.resources.find(a => a.id === 'track-L1-N1');
  near(track.queueSeconds, 40); near(track.unavailableSeconds, 40);
  near(track.busySeconds, 2 * s.rack.bayDepthM / s.equipment.shuttleSpeedMps + s.equipment.loadSeconds);
  near(closed.resources.find(a => a.id === 'shuttle-1').blockedSeconds, 40);
});

test('completed-job statistics cannot hide unfinished work at a reporting boundary', () => {
  const s = small(); s.horizonSeconds = 0.5 + s.rack.bayDepthM / s.equipment.shuttleSpeedMps;
  const run = simulateScenario(s);
  assert.equal(run.metrics.arrived, 1); assert.equal(run.metrics.completed, 0); assert.equal(run.metrics.unfinished, 1);
  assert.equal(run.metrics.meanLeadSeconds, null); assert.equal(run.metrics.p95LeadSeconds, null);
  assert.equal(run.inventory.stored, 1); assert.ok(run.events.every(event => event.time <= s.horizonSeconds));
  for (const resource of run.resources) assert.ok(resource.busySeconds <= s.horizonSeconds * resource.capacity + 1e-8);
  const future = small(); future.demand.interarrivalSeconds = 2000;
  const later = simulateScenario(future); assert.equal(later.metrics.notArrived, 1); assert.equal(later.metrics.arrived, 0);
});

test('same scenario and seed reproduce trace, inventory and metrics without mutating inputs', () => {
  const s = exampleScenario(), copy = structuredClone(s), first = simulateScenario(s, {seed: 23}), second = simulateScenario(s, {seed: 23});
  assert.deepEqual(first, second); assert.deepEqual(s, copy);
  assert.notDeepEqual(frozenDemand(s, 23), frozenDemand(s, 37));
  assert.equal(first.dispatchAllowed, false); assert.equal(first.physicalValidated, false);
});

test('paired comparisons use the same actual jobs and detect an independently meaningful bottleneck shift', () => {
  const s = exampleScenario(); Object.assign(s.demand, {jobs: 60, storageFraction: 0, interarrivalSeconds: 0}); s.equipment.exitSeconds = 25;
  const next = structuredClone(s); next.equipment.lifts = 2;
  const compared = compareScenarios(s, next, {seeds: [11]});
  assert.deepEqual(compared.baselineRuns[0].orders, compared.candidateRuns[0].orders);
  assert.ok(compared.candidate.completed > compared.baseline.completed);
  assert.equal(compared.baselineRuns[0].metrics.bottleneckResourceId, 'lift-pool');
  assert.equal(compared.candidateRuns[0].metrics.bottleneckResourceId, 'station');
  near(compared.delta.completed, compared.candidate.completed - compared.baseline.completed);
  assert.ok(compared.baselineRuns[0].resources.find(r => r.id === 'lift-pool').queueSeconds > 0);
});

test('a station-limited operation does not gain throughput just because lift count increases', () => {
  const s = exampleScenario(); Object.assign(s.demand, {jobs: 60, storageFraction: 0, interarrivalSeconds: 0}); s.equipment.exitSeconds = 100;
  const next = structuredClone(s); next.equipment.lifts = 2;
  const compared = compareScenarios(s, next, {seeds: [11]});
  assert.equal(compared.baselineRuns[0].metrics.bottleneckResourceId, 'station');
  assert.equal(compared.candidateRuns[0].metrics.bottleneckResourceId, 'station');
  assert.equal(compared.baseline.completed, compared.candidate.completed);
  assert.ok(compared.baseline.completed <= Math.floor(s.horizonSeconds / s.equipment.exitSeconds));
});

test('two-way vehicles use a physical lane-transfer carrier and four-way vehicles drive cross aisles', () => {
  const s = exampleScenario(); s.demand.jobs = 12; s.rack.shuttleType = 'two-way';
  const two = simulateScenario(s); s.rack.shuttleType = 'four-way'; const four = simulateScenario(s);
  const lateral = run => run.segments.filter(m => m.resourceId.startsWith('shuttle-') && Math.abs(m.to[0] - m.from[0]) > 1e-8);
  assert.ok(lateral(two).length > 0); assert.ok(lateral(four).length > 0);
  assert.ok(lateral(two).every(m => m.kind === 'transfer' && m.carrierResourceId.startsWith('transfer-car-L')));
  assert.ok(lateral(four).every(m => m.kind === 'travel'));
  for (const movement of lateral(two)) assert.ok(two.segments.some(carrier => carrier.resourceId === movement.carrierResourceId && carrier.carriedResourceId === movement.resourceId && carrier.startSeconds === movement.startSeconds && carrier.endSeconds === movement.endSeconds));
  assert.ok(two.segments.some(m => m.resourceId.startsWith('transfer-car-L') && !m.carriedResourceId && m.endSeconds > m.startSeconds));
  const compiled = compileScenario(s); assert.ok(compiled.edges.some(edge => edge.modes.includes('lift'))); assert.ok(compiled.geometry.some(item => item.kind === 'rack'));
});

function independentlyReplay(run) {
  const stats = new Map(run.resources.map(resource => [resource.id, {capacity: resource.capacity, owners: new Set(), queued: new Set(), busy: 0, queue: 0}]));
  let last = 0;
  const advance = time => { for (const stat of stats.values()) { stat.busy += stat.owners.size * (time - last); stat.queue += stat.queued.size * (time - last); } last = time; };
  const stored = new Map(run.inventory.initialSlots.map(slot => [slot.slotId, slot.palletId]));
  for (const event of run.events) {
    advance(event.time);
    const stat = stats.get(event.resourceId);
    if (event.type === 'acquire') { assert.ok(!stat.owners.has(event.jobId)); stat.owners.add(event.jobId); assert.ok(stat.owners.size <= stat.capacity); }
    if (event.type === 'release') { assert.ok(stat.owners.delete(event.jobId)); }
    if (event.type === 'queue-enter') { assert.ok(!stat.queued.has(event.jobId)); stat.queued.add(event.jobId); }
    if (event.type === 'queue-leave') { assert.ok(stat.queued.delete(event.jobId)); }
    if (event.type === 'inventory-pickup') { assert.equal(stored.get(event.slotId), event.palletId); stored.delete(event.slotId); }
    if (event.type === 'inventory-store') { assert.ok(!stored.has(event.slotId)); assert.ok(![...stored.values()].includes(event.palletId)); stored.set(event.slotId, event.palletId); }
  }
  advance(run.horizonSeconds);
  for (const resource of run.resources) { const stat = stats.get(resource.id); near(stat.busy, resource.busySeconds); near(stat.queue, resource.queueSeconds); assert.equal(stat.owners.size, resource.inUse); assert.equal(stat.queued.size, resource.queueLength); }
  assert.deepEqual([...stored.entries()].sort(), run.inventory.finalSlots.map(slot => [slot.slotId, slot.palletId]).sort());
  assert.equal(run.inventory.initial + run.inventory.incoming, run.inventory.stored + run.inventory.inTransit + run.inventory.departed);
  assert.equal(run.jobs.length, run.metrics.completed + run.metrics.unfinished + run.metrics.notArrived);
}

test('an independent trace replay proves finite buffers, resource exclusion, time-weighted metrics and inventory conservation', () => {
  for (const seed of [11, 37]) for (const shuttleType of ['two-way', 'four-way']) {
    const s = exampleScenario(); s.equipment.bufferCapacity = 1; s.rack.shuttleType = shuttleType;
    independentlyReplay(simulateScenario(s, {seed}));
  }
});

test('exhausted inventory produces explicit nonprogress and never fabricated completions', () => {
  const s = small(); s.demand.initialInventory = 0; s.demand.jobs = 3;
  const run = simulateScenario(s);
  assert.equal(run.deadlock.type, 'inventory-unavailable'); assert.equal(run.metrics.completed, 0); assert.equal(run.metrics.unfinished, 3);
  assert.ok(run.jobs.every(job => job.status === 'blocked')); assert.ok(run.events.some(event => event.type === 'nonprogress'));
  independentlyReplay(run);
});

test('service deliveries reuse constrained robot, elevator and station resources with conserved payloads', () => {
  const run = simulateScenario(exampleScenario('service-delivery'));
  assert.ok(run.metrics.completed > 0); assert.ok(run.metrics.unfinished > 0);
  assert.ok(run.jobs.every(job => job.type === 'deliver'));
  assert.ok(run.segments.some(m => m.resourceId.startsWith('shuttle-') && m.kind === 'lift' && m.loaded));
  independentlyReplay(run);
});

test('a reporting boundary inside movement returns matching physical and payload interpolation', () => {
  const s = small(); s.horizonSeconds = 1;
  const run = simulateScenario(s), actor = run.resources.find(a => a.id === 'shuttle-1');
  near(actor.position[2], 3 + s.equipment.shuttleSpeedMps);
  assert.equal(run.jobs[0].status, 'active'); assert.equal(run.metrics.completed, 0);
});

test('invalid topology, excessive bounds, units, closures, nonfinite values and incomparable demand fail clearly', () => {
  const s = exampleScenario();
  const invalid = (mutate, pattern) => { const x = structuredClone(s); mutate(x); assert.throws(() => compileScenario(x), pattern); };
  invalid(x => { x.equipment.lifts = 0; }, /Upper levels/);
  invalid(x => { x.rack.depth = 21; }, /Rack/);
  invalid(x => { x.demand.initialInventory = 10000; }, /inventory/);
  invalid(x => { x.equipment.shuttleSpeedMps = NaN; }, /speeds/);
  invalid(x => { x.horizonSeconds = Infinity; }, /horizon/);
  invalid(x => { x.closures = [{resourceId: 'missing', startSeconds: 0, endSeconds: 1}]; }, /unknown/);
  invalid(x => { x.closures = [{resourceId: 'lift-pool', startSeconds: 0, endSeconds: 1}]; }, /pooled/);
  const changed = structuredClone(s); changed.demand.jobs++;
  assert.throws(() => compareScenarios(s, changed), /same operation, demand/);
  assert.throws(() => compareScenarios(s, s, {seeds: [1, 1]}), /unique/);
  assert.throws(() => simulateScenario(s, {orders: []}), /workload differs/);
  assert.throws(() => simulateScenario(s, {seed: -1}), /Seed/);
});

test('measurement provenance retains evidence digest and rejects stale measured parameter values', () => {
  const s = exampleScenario(); s.parameterSources['equipment.exitSeconds'] = {kind: 'measured', reference: 'Independent input timing', value: s.equipment.exitSeconds, unit: 's', sourceSha256: 'a'.repeat(64), samples: 25};
  const normalized = normalizeScenario(s); assert.equal(normalized.parameterSources['equipment.exitSeconds'].samples, 25); assert.equal(normalized.parameterSources['equipment.exitSeconds'].sourceSha256, 'a'.repeat(64));
  s.equipment.exitSeconds++; assert.throws(() => normalizeScenario(s), /Sourced parameter changed/);
});
