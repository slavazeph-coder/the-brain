/** Deterministic event/resource simulation. Rendering never advances this clock. */
import {compileScenario, normalizeScenario, frozenDemand, ENGINE_VERSION} from './operations-model.mjs';
const EPS = 1e-9;
const check = (ok, message) => { if (!ok) throw new Error(message); };
const distance = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));
const same = (a, b) => distance(a, b) < EPS;
const clone = value => JSON.parse(JSON.stringify(value));
const mean = values => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
const quantile = (values, q) => values.length ? [...values].sort((a, b) => a - b)[Math.max(0, Math.ceil(q * values.length) - 1)] : null;
const physicalKinds = new Set(['shuttle', 'lift', 'station', 'transfer']);

/** Minimal stable priority queue: event time, phase, then monotonically increasing identity. */
class EventQueue {
  constructor() { this.items = []; }
  before(a, b) { return a.time < b.time || (a.time === b.time && (a.phase < b.phase || (a.phase === b.phase && a.sequence < b.sequence))); }
  push(value) { const a = this.items; a.push(value); let i = a.length - 1; while (i) { const p = (i - 1) >> 1; if (!this.before(a[i], a[p])) break; [a[i], a[p]] = [a[p], a[i]]; i = p; } }
  pop() { const a = this.items, first = a[0], last = a.pop(); if (a.length) { a[0] = last; let i = 0; for (;;) { let p = i, l = i * 2 + 1, r = l + 1; if (l < a.length && this.before(a[l], a[p])) p = l; if (r < a.length && this.before(a[r], a[p])) p = r; if (p === i) break; [a[i], a[p]] = [a[p], a[i]]; i = p; } } return first; }
  get first() { return this.items[0]; }
}

export function simulateScenario(input, {seed = 11, orders: suppliedOrders} = {}) {
  const compiled = compileScenario(input), scenario = compiled.scenario, r = scenario.rack, e = scenario.equipment, horizon = scenario.horizonSeconds;
  const orders = frozenDemand(scenario, seed);
  if (suppliedOrders !== undefined) check(JSON.stringify(suppliedOrders) === JSON.stringify(orders), 'Supplied workload differs from the scenario and seed.');
  const events = [], segments = [], scheduled = new EventQueue(), pending = [], inventoryWait = [], actors = new Map();
  let now = 0, serial = 0, eventSerial = 0, requestSerial = 0, steps = 0, deadlock = null;
  const resources = new Map(compiled.resources.map(a => [a.id, {...clone(a), owners: new Map(), queue: new Set(), closed: 0,
    last: 0, busySeconds: 0, blockedSeconds: 0, queueSeconds: 0, unavailableSeconds: 0, maxQueue: 0, maxInUse: 0, acquisitions: 0}]));
  for (const a of compiled.resources) if (['shuttle', 'lift', 'transfer'].includes(a.kind)) actors.set(a.id, [...a.position]);
  const holds = new Map(), tasks = new Map(), slotState = new Map(compiled.slots.map(s => [s.id, {...s, palletId: null, reservedBy: null}]));
  const palletState = new Map(), initialSlots = [];
  // Spread a fixed inventory count across the configured storage; inventory count itself is held fixed in comparisons.
  for (let i = 0; i < scenario.demand.initialInventory; i++) {
    const slot = slotState.get(compiled.slots[Math.floor(i * compiled.slots.length / scenario.demand.initialInventory)].id), palletId = 'initial-' + String(i + 1).padStart(4, '0');
    slot.palletId = palletId; palletState.set(palletId, {id: palletId, state: 'stored', slotId: slot.id}); initialSlots.push({slotId: slot.id, palletId, position: [...slot.position]});
  }
  const jobs = orders.map(order => ({...order, status: 'not-arrived', completedSeconds: null, waitSeconds: 0, position: [...compiled.stationPosition], palletId: null, slotId: null}));
  const byJob = new Map(jobs.map(j => [j.id, j]));
  const emit = (type, job, extra = {}) => {
    check(events.length < 250000, 'Operations event budget exceeded; reduce jobs, geometry or workload.');
    events.push({sequence: ++eventSerial, time: now, type, ...(job ? {jobId: job.id} : {}), ...extra});
  };
  const schedule = (time, phase, fn) => {
    check(Number.isFinite(time) && time >= now - EPS, 'Invalid simulation event time.');
    scheduled.push({time: Math.max(now, time), phase, sequence: ++serial, fn});
  };
  function touch(resource) {
    const dt = now - resource.last;
    resource.busySeconds += resource.owners.size * dt;
    resource.blockedSeconds += [...resource.owners.values()].filter(a => a.blocked).length * dt;
    resource.queueSeconds += resource.queue.size * dt;
    resource.unavailableSeconds += (resource.closed ? resource.capacity : 0) * dt;
    resource.last = now;
  }
  function markBlocked(job, blocked, waitingFor) {
    const heldResourceIds = [];
    for (const id of holds.get(job.id)?.keys() ?? []) {
      const resource = resources.get(id), owner = resource.owners.get(job.id);
      if ((physicalKinds.has(resource.kind) || resource.kind === 'pool') && owner && owner.blocked !== blocked) {
        touch(resource); owner.blocked = blocked; if (physicalKinds.has(resource.kind)) heldResourceIds.push(id);
      }
    }
    if (heldResourceIds.length) emit(blocked ? 'blocked' : 'unblocked', job, {heldResourceIds, waitingFor});
  }
  function release(job, id) {
    const resource = resources.get(id), held = holds.get(job.id)?.get(id);
    check(resource && held && resource.owners.has(job.id), 'Release without ownership: ' + id);
    touch(resource); resource.owners.delete(job.id); holds.get(job.id).delete(id);
    emit('release', job, {resourceId: id, inUse: resource.owners.size, capacity: resource.capacity});
    if (held.pool) {
      const pool = resources.get(held.pool); touch(pool); pool.owners.delete(job.id); holds.get(job.id).delete(pool.id);
      emit('release', job, {resourceId: pool.id, inUse: pool.owners.size, capacity: pool.capacity});
    }
  }
  function finish(job) {
    check((holds.get(job.id)?.size ?? 0) === 0, 'Job completed while still holding equipment or buffer.');
    job.status = 'completed'; job.completedSeconds = now; emit('completed', job, {palletId: job.palletId, position: [...job.position]});
  }
  function advance(task, value) {
    const job = task.job;
    for (;;) {
      check(++steps < 300000, 'Operations step budget exceeded.');
      const next = task.iterator.next(value); value = undefined;
      if (next.done) { finish(job); return; }
      const op = next.value;
      if (op.type === 'release') { release(job, op.id); continue; }
      if (op.type === 'event') { emit(op.name, job, op.data); continue; }
      if (op.type === 'acquire') {
        check(op.ids.length > 0 && op.ids.every(id => resources.has(id) && resources.get(id).kind !== 'pool'), 'Unknown resource request.');
        const queueId = op.pool ?? op.ids[0], queueResource = resources.get(queueId);
        check(queueResource && !holds.get(job.id)?.has(queueId), 'Recursive resource acquisition: ' + queueId);
        touch(queueResource); queueResource.queue.add(job.id); queueResource.maxQueue = Math.max(queueResource.maxQueue, queueResource.queue.size);
        job.status = 'queued';
        const request = {id: ++requestSerial, task, op, queueId, since: now}; pending.push(request);
        emit('queue-enter', job, {resourceId: queueId, resourceIds: [...op.ids], queueLength: queueResource.queue.size});
        markBlocked(job, true, queueId); return;
      }
      if (op.type === 'inventory') {
        job.status = 'queued'; inventoryWait.push({id: ++requestSerial, task, since: now}); emit('inventory-wait', job, {operation: job.type}); return;
      }
      if (op.type === 'delay') {
        check(Number.isFinite(op.seconds) && op.seconds >= 0, 'Invalid operation duration.'); job.status = 'active';
        const end = now + op.seconds;
        if (op.segment) {
          check(segments.length < 40000, 'Operations movement budget exceeded.');
          const segment = {...op.segment, jobId: job.id, palletId: op.segment.loaded ? job.palletId : null, startSeconds: now, endSeconds: end};
          segments.push(segment); emit('move-start', job, {resourceId: segment.resourceId, segment: segments.length - 1, loaded: segment.loaded, from: [...segment.from], to: [...segment.to]});
        }
        schedule(end, 1, () => {
          if (op.segment) {
            const s = op.segment; if (actors.has(s.resourceId)) actors.set(s.resourceId, [...s.to]);
            if (s.loaded) job.position = [...s.to];
            emit('move-end', job, {resourceId: s.resourceId, loaded: s.loaded, position: [...s.to]});
          }
          if (op.done) op.done(); advance(task);
        }); return;
      }
      throw new Error('Unknown operations instruction.');
    }
  }
  function grantPending() {
    let progress = true;
    while (progress) {
      progress = false;
      for (let i = 0; i < inventoryWait.length; i++) {
        const request = inventoryWait[i], job = request.task.job;
        const choices = [...slotState.values()].filter(slot => !slot.reservedBy && (job.type === 'retrieve' ? slot.palletId !== null : slot.palletId === null));
        if (!choices.length) continue;
        const slot = choices[Math.min(choices.length - 1, Math.floor(job.locationFraction * choices.length))]; slot.reservedBy = job.id;
        job.slotId = slot.id;
        if (job.type === 'retrieve') job.palletId = slot.palletId;
        job.waitSeconds += now - request.since; emit('inventory-ready', job, {slotId: slot.id, palletId: job.palletId, position: [...slot.position]});
        inventoryWait.splice(i--, 1); advance(request.task, slot); progress = true;
      }
      for (let i = 0; i < pending.length; i++) {
        const request = pending[i], {task, op, queueId} = request, job = task.job;
        const available = op.ids.filter(id => { const resource = resources.get(id); return !resource.closed && resource.owners.size < resource.capacity; });
        if (!available.length) continue;
        available.sort((a, b) => (op.score ? op.score(a) - op.score(b) : 0) || a.localeCompare(b));
        const id = available[0], resource = resources.get(id), queueResource = resources.get(queueId);
        touch(queueResource); queueResource.queue.delete(job.id);
        job.waitSeconds += now - request.since;
        emit('queue-leave', job, {resourceId: queueId, queueLength: queueResource.queue.size, waitSeconds: now - request.since});
        markBlocked(job, false, queueId);
        touch(resource); check(!resource.owners.has(job.id), 'Duplicate resource ownership.');
        resource.owners.set(job.id, {since: now, blocked: false}); resource.acquisitions++; resource.maxInUse = Math.max(resource.maxInUse, resource.owners.size);
        if (!holds.has(job.id)) holds.set(job.id, new Map()); holds.get(job.id).set(id, {pool: op.pool});
        emit('acquire', job, {resourceId: id, inUse: resource.owners.size, capacity: resource.capacity});
        if (op.pool) {
          const pool = resources.get(op.pool); touch(pool); pool.owners.set(job.id, {since: now, blocked: false}); pool.acquisitions++; pool.maxInUse = Math.max(pool.maxInUse, pool.owners.size);
          holds.get(job.id).set(pool.id, {virtual: true}); emit('acquire', job, {resourceId: pool.id, inUse: pool.owners.size, capacity: pool.capacity});
        }
        pending.splice(i--, 1); job.status = 'active'; advance(task, id); progress = true;
      }
    }
  }
  const acquire = (id, extra = {}) => ({type: 'acquire', ids: [id], ...extra});
  const releaseOp = id => ({type: 'release', id});
  const delay = (seconds, done) => ({type: 'delay', seconds, done});
  const levelOf = point => Math.round(point[1] / r.levelHeightM) + 1;
  const mouth = slot => [slot.position[0], slot.position[1], compiled.frontZ];
  const transfer = level => [6.5, (level - 1) * r.levelHeightM, compiled.frontZ];
  const liftPoint = (level, lift) => [resources.get(lift).position[0], (level - 1) * r.levelHeightM, compiled.frontZ];
  const allShuttles = Array.from({length: e.shuttles}, (_, i) => 'shuttle-' + (i + 1));
  const allLifts = Array.from({length: e.lifts}, (_, i) => 'lift-' + (i + 1));
  const getShuttle = target => ({type: 'acquire', ids: allShuttles, pool: 'shuttle-pool', score: id => distance(actors.get(id), target)});
  const getLift = level => ({type: 'acquire', ids: allLifts, pool: 'lift-pool', score: id => Math.abs(actors.get(id)[1] - (level - 1) * r.levelHeightM)});
  const move = (job, resourceId, to, loaded, speed, kind = 'travel', additional = null, carriedResourceId = null) => {
    const from = [...actors.get(resourceId)], seconds = distance(from, to) / speed;
    return {type: 'delay', seconds, segment: {resourceId, from, to: [...to], loaded, kind, ...(carriedResourceId ? {carriedResourceId} : {})}, done: additional};
  };
  function* horizontal(job, shuttle, to, loaded) {
    const from = actors.get(shuttle); check(Math.abs(from[1] - to[1]) < EPS && Math.abs(from[2] - compiled.frontZ) < EPS && Math.abs(to[2] - compiled.frontZ) < EPS, 'Cross-aisle movement must connect same-level transfer points.');
    if (same(from, to)) return;
    const level = levelOf(from), cross = 'cross-L' + level, carrier = 'transfer-car-L' + level;
    if (r.shuttleType === 'two-way') yield acquire(carrier, {pool: 'transfer-car'});
    yield acquire(cross);
    if (r.shuttleType === 'two-way') {
      // A lane-constrained shuttle is carried, never allowed to drive laterally.
      yield move(job, carrier, from, false, e.shuttleSpeedMps, 'transfer');
      yield delay(e.transferCarSeconds / 2);
      const duration = distance(from, to) / e.shuttleSpeedMps;
      check(segments.length < 40000, 'Operations movement budget exceeded.');
      segments.push({jobId: job.id, palletId: loaded ? job.palletId : null, resourceId: shuttle, startSeconds: now, endSeconds: now + duration, from: [...from], to: [...to], loaded, kind: 'transfer', carrierResourceId: carrier});
      emit('move-start', job, {resourceId: shuttle, segment: segments.length - 1, loaded, from: [...from], to: [...to]});
      yield move(job, carrier, to, false, e.shuttleSpeedMps, 'transfer', () => {
        actors.set(shuttle, [...to]); if (loaded) job.position = [...to]; emit('move-end', job, {resourceId: shuttle, loaded, position: [...to]});
      }, shuttle);
      yield delay(e.transferCarSeconds / 2);
    } else yield move(job, shuttle, to, loaded, e.shuttleSpeedMps, 'travel');
    yield releaseOp(cross);
    if (r.shuttleType === 'two-way') yield releaseOp(carrier);
  }
  function* liftTravel(job, lift, toLevel, loaded, carriedShuttle = null) {
    const destination = liftPoint(toLevel, lift), from = [...actors.get(lift)], duration = distance(from, destination) / e.liftSpeedMps;
    if (same(from, destination)) return;
    if (carriedShuttle) {
      check(segments.length < 40000, 'Operations movement budget exceeded.');
      const shuttleFrom = [...actors.get(carriedShuttle)];
      // A carried vehicle follows the same physical lift movement; the pallet is attributed only to that vehicle.
      segments.push({jobId: job.id, palletId: loaded ? job.palletId : null, resourceId: carriedShuttle, startSeconds: now, endSeconds: now + duration, from: shuttleFrom, to: [...destination], loaded, kind: 'lift', carrierResourceId: lift});
      emit('move-start', job, {resourceId: carriedShuttle, segment: segments.length - 1, loaded, from: shuttleFrom, to: [...destination]});
    }
    yield move(job, lift, destination, carriedShuttle ? false : loaded, e.liftSpeedMps, 'lift', carriedShuttle ? () => {
      actors.set(carriedShuttle, [...destination]); if (loaded) job.position = [...destination]; emit('move-end', job, {resourceId: carriedShuttle, loaded, position: [...destination]});
    } : null, carriedShuttle);
  }
  function* shuttleTo(job, shuttle, to, loaded) {
    const fromLevel = levelOf(actors.get(shuttle)), targetLevel = levelOf(to);
    if (fromLevel !== targetLevel) {
      const lift = yield getLift(fromLevel);
      yield* horizontal(job, shuttle, liftPoint(fromLevel, lift), loaded);
      yield* liftTravel(job, lift, fromLevel, false);
      yield delay(e.transferSeconds); yield* liftTravel(job, lift, targetLevel, loaded, shuttle); yield delay(e.transferSeconds);
      yield releaseOp(lift);
    }
    yield* horizontal(job, shuttle, to, loaded);
  }
  function* looseTransfer(job, from, to, seconds) {
    yield {type: 'delay', seconds, segment: {resourceId: 'payload-' + job.id, from: [...from], to: [...to], loaded: true, kind: 'transfer'}};
  }
  function pickup(job, slot) {
    check(slot.reservedBy === job.id && slot.palletId === job.palletId, 'Inventory pickup has no matching reservation.');
    slot.palletId = null; slot.reservedBy = null; palletState.set(job.palletId, {id: job.palletId, state: 'in-transit', jobId: job.id}); job.position = [...slot.position];
    emit('inventory-pickup', job, {slotId: slot.id, palletId: job.palletId, position: [...slot.position]});
  }
  function store(job, slot) {
    check(slot.reservedBy === job.id && slot.palletId === null, 'Storage completion has no empty reserved position.');
    slot.palletId = job.palletId; slot.reservedBy = null; palletState.set(job.palletId, {id: job.palletId, state: 'stored', slotId: slot.id}); job.position = [...slot.position];
    emit('inventory-store', job, {slotId: slot.id, palletId: job.palletId, position: [...slot.position]});
  }
  function* retrieveJob(job) {
    const slot = yield {type: 'inventory'}, level = slot.level, lane = 'track-L' + level + '-N' + slot.lane;
    const shuttle = yield getShuttle(mouth(slot));
    yield* shuttleTo(job, shuttle, mouth(slot), false);
    yield acquire(lane); yield move(job, shuttle, slot.position, false, e.shuttleSpeedMps); yield delay(e.loadSeconds, () => pickup(job, slot));
    yield move(job, shuttle, mouth(slot), true, e.shuttleSpeedMps); yield releaseOp(lane);
    yield* horizontal(job, shuttle, transfer(level), true);
    const buffer = 'buffer-out-L' + level;
    yield acquire(buffer); yield delay(e.loadSeconds); yield releaseOp(shuttle);
    if (level > 1) {
      // Reserve the destination buffer before occupying the shared lift. This
      // prevents a loaded lift waiting for a shuttle that needs that same lift.
      yield acquire('buffer-out-ground');
      const lift = yield getLift(level); yield* liftTravel(job, lift, level, false);
      yield* looseTransfer(job, transfer(level), liftPoint(level, lift), e.transferSeconds); yield releaseOp(buffer);
      yield* liftTravel(job, lift, 1, true);
      yield* looseTransfer(job, liftPoint(1, lift), compiled.stationPosition, e.transferSeconds); yield releaseOp(lift);
    } else {
      yield acquire('buffer-out-ground'); yield* looseTransfer(job, transfer(1), compiled.stationPosition, e.transferSeconds); yield releaseOp(buffer);
    }
    yield acquire('station'); yield releaseOp('buffer-out-ground'); yield delay(e.exitSeconds);
    palletState.set(job.palletId, {id: job.palletId, state: 'departed', jobId: job.id}); yield releaseOp('station');
  }
  function* storeJob(job) {
    const slot = yield {type: 'inventory'}, level = slot.level, lane = 'track-L' + level + '-N' + slot.lane;
    // Reserve downstream staging before admitting a pallet to the shared station.
    yield acquire('buffer-in-ground'); yield acquire('station'); yield delay(e.exitSeconds); yield releaseOp('station');
    const buffer = 'buffer-in-L' + level;
    if (level > 1) {
      yield acquire(buffer);
      const lift = yield getLift(1); yield* liftTravel(job, lift, 1, false);
      yield* looseTransfer(job, compiled.stationPosition, liftPoint(1, lift), e.transferSeconds); yield releaseOp('buffer-in-ground');
      yield* liftTravel(job, lift, level, true);
      yield* looseTransfer(job, liftPoint(level, lift), transfer(level), e.transferSeconds); yield releaseOp(lift);
    } else {
      yield acquire(buffer); yield* looseTransfer(job, compiled.stationPosition, transfer(1), e.transferSeconds); yield releaseOp('buffer-in-ground');
    }
    palletState.set(job.palletId, {id: job.palletId, state: 'in-transit', jobId: job.id});
    const shuttle = yield getShuttle(transfer(level)); yield* shuttleTo(job, shuttle, transfer(level), false);
    yield delay(e.loadSeconds); yield releaseOp(buffer); yield* horizontal(job, shuttle, mouth(slot), true);
    yield acquire(lane); yield move(job, shuttle, slot.position, true, e.shuttleSpeedMps); yield delay(e.loadSeconds, () => store(job, slot));
    yield move(job, shuttle, mouth(slot), false, e.shuttleSpeedMps); yield releaseOp(lane); yield releaseOp(shuttle);
  }
  function* deliveryJob(job) {
    const slot = compiled.slots[Math.min(compiled.slots.length - 1, Math.floor(job.locationFraction * compiled.slots.length))], lane = 'track-L' + slot.level + '-N' + slot.lane;
    job.slotId = slot.id;
    yield acquire('buffer-in-ground'); yield acquire('station'); yield delay(e.exitSeconds); yield releaseOp('station');
    const start = transfer(1), shuttle = yield getShuttle(start);
    yield* shuttleTo(job, shuttle, start, false); yield* looseTransfer(job, compiled.stationPosition, start, e.loadSeconds); yield releaseOp('buffer-in-ground');
    palletState.set(job.palletId, {id: job.palletId, state: 'in-transit', jobId: job.id});
    yield* shuttleTo(job, shuttle, mouth(slot), true); yield acquire(lane); yield move(job, shuttle, slot.position, true, e.shuttleSpeedMps);
    yield delay(e.loadSeconds, () => { palletState.set(job.palletId, {id: job.palletId, state: 'departed', jobId: job.id}); emit('delivery', job, {slotId: slot.id, palletId: job.palletId, position: [...slot.position]}); });
    yield move(job, shuttle, mouth(slot), false, e.shuttleSpeedMps); yield releaseOp(lane); yield releaseOp(shuttle);
  }
  for (const closure of scenario.closures) {
    schedule(closure.startSeconds, 0, () => { const resource = resources.get(closure.resourceId); touch(resource); resource.closed++; emit('closed', null, {resourceId: resource.id, nonPreemptive: true}); });
    schedule(closure.endSeconds, 0, () => { const resource = resources.get(closure.resourceId); touch(resource); resource.closed--; emit('opened', null, {resourceId: resource.id, available: resource.closed === 0}); });
  }
  for (const job of jobs) schedule(job.arrivalSeconds, 2, () => {
    job.status = 'queued';
    if (job.type !== 'retrieve') { job.palletId = 'in-' + job.id; palletState.set(job.palletId, {id: job.palletId, state: 'arrived', jobId: job.id}); }
    emit('arrival', job, {operation: job.type, palletId: job.palletId, position: [...job.position]});
    const task = {job, iterator: job.type === 'retrieve' ? retrieveJob(job) : job.type === 'store' ? storeJob(job) : deliveryJob(job)}; tasks.set(job.id, task); advance(task);
  });
  while (scheduled.first && scheduled.first.time <= horizon) {
    now = scheduled.first.time;
    // All closures/releases/arrivals at a timestamp precede the resource allocator.
    while (scheduled.first && scheduled.first.time === now) scheduled.pop().fn();
    grantPending();
  }
  if (!scheduled.first && (pending.length || inventoryWait.length)) {
    const type = pending.length ? 'resource-deadlock' : 'inventory-unavailable';
    deadlock = {type, time: now, jobs: [...new Set([...pending.map(p => p.task.job.id), ...inventoryWait.map(p => p.task.job.id)])],
      waiting: pending.map(p => ({jobId: p.task.job.id, resourceIds: [...p.op.ids], holding: [...(holds.get(p.task.job.id)?.keys() ?? [])]}))};
    emit('nonprogress', null, {reason: type, jobIds: deadlock.jobs});
  }
  now = horizon;
  for (const resource of resources.values()) touch(resource);
  for (const request of [...pending, ...inventoryWait]) request.task.job.waitSeconds += horizon - request.since;
  for (const job of jobs) if (job.status !== 'not-arrived' && job.status !== 'completed') {
    if (deadlock?.jobs.includes(job.id)) job.status = 'blocked';
    const motion = segments.filter(s => s.jobId === job.id && s.loaded && s.startSeconds <= horizon && s.endSeconds > horizon).at(-1);
    if (motion) { const t = (horizon - motion.startSeconds) / (motion.endSeconds - motion.startSeconds); job.position = motion.from.map((v, i) => v + (motion.to[i] - v) * t); }
  }
  const completed = jobs.filter(j => j.status === 'completed'), arrived = jobs.filter(j => j.status !== 'not-arrived'), lead = completed.map(j => j.completedSeconds - j.arrivalSeconds);
  const finalActorPositions = new Map(actors);
  for (const motion of segments) if (actors.has(motion.resourceId) && motion.startSeconds <= horizon && motion.endSeconds > horizon) {
    const t = (horizon - motion.startSeconds) / (motion.endSeconds - motion.startSeconds);
    finalActorPositions.set(motion.resourceId, motion.from.map((v, i) => v + (motion.to[i] - v) * t));
  }
  const resourceRows = [...resources.values()].map(a => ({id: a.id, label: a.label, kind: a.kind, capacity: a.capacity,
    busySeconds: a.busySeconds, utilization: a.busySeconds / (horizon * a.capacity), blockedSeconds: a.blockedSeconds,
    productiveUtilization: (a.busySeconds - a.blockedSeconds) / (horizon * a.capacity),
    queueSeconds: a.queueSeconds, meanQueue: a.queueSeconds / horizon, maxQueue: a.maxQueue, maxInUse: a.maxInUse,
    unavailableSeconds: a.unavailableSeconds, acquisitions: a.acquisitions, inUse: a.owners.size, queueLength: a.queue.size,
    ...(a.position ? {initialPosition: [...a.position], position: [...(finalActorPositions.get(a.id) ?? a.position)]} : {})}));
  const travelled = loaded => segments.filter(s => loaded ? s.loaded : !s.loaded && !s.carriedResourceId && actors.has(s.resourceId)).reduce((sum, s) => sum + distance(s.from, s.to) * Math.min(1, Math.max(0, (horizon - s.startSeconds) / Math.max(EPS, s.endSeconds - s.startSeconds))), 0);
  const inventory = {initialSlots, finalSlots: [...slotState.values()].filter(s => s.palletId).map(s => ({slotId: s.id, palletId: s.palletId, position: [...s.position]})),
    capacity: compiled.slots.length, initial: initialSlots.length, incoming: arrived.filter(j => j.type !== 'retrieve').length,
    stored: [...palletState.values()].filter(p => p.state === 'stored').length,
    inTransit: [...palletState.values()].filter(p => p.state === 'in-transit' || p.state === 'arrived').length,
    departed: [...palletState.values()].filter(p => p.state === 'departed').length,
    reservations: [...slotState.values()].filter(s => s.reservedBy).map(s => ({slotId: s.id, jobId: s.reservedBy})), pallets: [...palletState.values()]};
  check(inventory.initial + inventory.incoming === inventory.stored + inventory.inTransit + inventory.departed, 'Pallet conservation failed.');
  check(resourceRows.every(a => a.maxInUse <= a.capacity && a.utilization <= 1 + EPS), 'Resource capacity invariant failed.');
  // Fleet queues belong to the pool, not an arbitrarily chosen future vehicle.
  // Productive occupancy excludes a held vehicle waiting on downstream resources.
  // This is an inspectable pressure indicator; paired intervention runs establish effects.
  const bottlenecks = resourceRows.filter(a => (physicalKinds.has(a.kind) || a.kind === 'pool') && a.busySeconds > 0)
    .sort((a, b) => Math.abs(b.productiveUtilization - a.productiveUtilization) > 1e-12 ? b.productiveUtilization - a.productiveUtilization : b.queueSeconds - a.queueSeconds || a.id.localeCompare(b.id));
  return {schema: 'brainsnn.operations-run/v1', engineVersion: ENGINE_VERSION, scenario, seed, horizonSeconds: horizon, orders,
    geometry: compiled.geometry, events, segments, jobs, resources: resourceRows, inventory, deadlock,
    bottleneckCandidates: bottlenecks.slice(0, 5).map(a => ({id: a.id, productiveUtilization: a.productiveUtilization, queueSeconds: a.queueSeconds, blockedSeconds: a.blockedSeconds})),
    metrics: {arrived: arrived.length, completed: completed.length, unfinished: arrived.length - completed.length, notArrived: jobs.length - arrived.length,
      throughputPerHour: completed.length * 3600 / horizon, meanLeadSeconds: mean(lead), medianLeadSeconds: quantile(lead, 0.5), p95LeadSeconds: quantile(lead, 0.95),
      queueSeconds: arrived.reduce((sum, j) => sum + j.waitSeconds, 0), loadedM: travelled(true), emptyM: travelled(false),
      equipmentCost: e.shuttles * scenario.costs.shuttle + e.lifts * scenario.costs.lift + scenario.costs.station,
      bottleneckResourceId: bottlenecks[0]?.id ?? null},
    assumptions: [
      'Authored or operator-declared finite-horizon experiment; no calibrated operational forecast or physical dispatch.',
      'Shared lane and cross-aisle segments reserve one vehicle. Continuous body clearance, braking and pedestrian interaction are not simulated.',
      'Lift travel includes empty repositioning and declared transfer times. A shuttle changing levels occupies an actual lift resource.',
      r.shuttleType === 'two-way' ? 'Two-way vehicles require a level-specific lane-transfer carrier for lateral moves; timing is declared, not manufacturer-qualified.' : 'Four-way vehicles move laterally on shared level cross aisles.',
      'Buffers have finite reserved capacity. Lift destinations are reserved before lift acquisition; a shuttle holds its load while an outbound transfer buffer is unavailable.',
      'Closures are non-preemptive: an acquired operation finishes; new acquisitions wait until the resource reopens.',
      'A fixed inventory count is distributed across available storage positions. Geometry changes can change placement; demand streams remain identical.',
      'Bottleneck highlight ranks productive equipment occupancy, excluding blocked time; a paired intervention is needed to establish the throughput effect.',
      'No charging, battery degradation, maintenance generation, machine setup or stochastic failures are inferred; entered closures model declared unavailability.',
    ], physicalValidated: false, dispatchAllowed: false};
}

export function compareScenarios(baseline, candidate, {seeds = [11, 23, 37]} = {}) {
  const a = normalizeScenario(baseline), b = normalizeScenario(candidate);
  check(a.kind === b.kind && a.horizonSeconds === b.horizonSeconds && JSON.stringify(a.demand) === JSON.stringify(b.demand), 'Comparison requires the same operation, demand, initial inventory and reporting horizon.');
  check(a.costs.currency === b.costs.currency, 'Compared equipment costs must use the same currency.');
  check(Array.isArray(seeds) && seeds.length >= 1 && seeds.length <= 5 && new Set(seeds).size === seeds.length && seeds.every(n => Number.isSafeInteger(n) && n >= 0 && n <= 0x7fffffff), 'Use one to five unique bounded comparison seeds.');
  const baselineRuns = seeds.map(seed => simulateScenario(a, {seed}));
  const candidateRuns = seeds.map((seed, i) => simulateScenario(b, {seed, orders: baselineRuns[i].orders}));
  const keys = ['arrived', 'completed', 'unfinished', 'notArrived', 'throughputPerHour', 'meanLeadSeconds', 'medianLeadSeconds', 'p95LeadSeconds', 'queueSeconds', 'loadedM', 'emptyM', 'equipmentCost'];
  const aggregate = runs => Object.fromEntries(keys.map(key => [key, runs.some(run => run.metrics[key] === null) ? null : mean(runs.map(run => run.metrics[key]))]));
  const before = aggregate(baselineRuns), after = aggregate(candidateRuns), delta = Object.fromEntries(keys.map(key => [key, before[key] === null || after[key] === null ? null : after[key] - before[key]]));
  const spread = runs => Object.fromEntries(['completed', 'throughputPerHour', 'unfinished', 'meanLeadSeconds', 'p95LeadSeconds'].map(key => {
    const values = runs.map(run => run.metrics[key]).filter(v => v !== null); return [key, values.length ? {min: Math.min(...values), max: Math.max(...values)} : null];
  }));
  return {schema: 'brainsnn.operations-comparison/v1', engineVersion: ENGINE_VERSION, seeds: [...seeds], baselineRuns, candidateRuns, baseline: before, candidate: after, delta,
    ranges: {baseline: spread(baselineRuns), candidate: spread(candidateRuns)},
    qualification: 'Paired finite-horizon runs of the same workload. Means across seeds; p95 is the mean of each run’s completed-job p95. Backlog is reported separately.',
    physicalValidated: false, dispatchAllowed: false};
}
