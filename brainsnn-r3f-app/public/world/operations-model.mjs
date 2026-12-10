/** Bounded, first-party operational equipment templates. Distances in metres, time in seconds. */
export const OPERATIONS_SCHEMA = 'brainsnn.operations-scenario/v1';
export const ENGINE_VERSION = 'operations-des/1';
const check = (ok, message) => { if (!ok) throw new Error(message); };
const finite = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
const integer = (v, lo, hi) => Number.isSafeInteger(v) && v >= lo && v <= hi;
const identifier = v => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/.test(v);
const title = v => typeof v === 'string' && v.length > 0 && v.length <= 200 && !/[\u0000-\u001f]/.test(v);
const clone = value => JSON.parse(JSON.stringify(value));

export function normalizeScenario(raw) {
  check(raw && raw.schema === OPERATIONS_SCHEMA, 'Unsupported operations scenario schema.');
  check(identifier(raw.id) && title(raw.name), 'Invalid operations scenario identity.');
  check(['warehouse', 'service-delivery'].includes(raw.kind), 'Unsupported operations template.');
  check(['authored', 'operator-declared'].includes(raw.origin), 'Declare authored or operator-declared inputs.');
  const r = raw.rack, e = raw.equipment, d = raw.demand, c = raw.costs;
  check(r && integer(r.lanes, 1, 8) && integer(r.levels, 1, 6) && integer(r.depth, 1, 20) && r.lanes * r.levels * r.depth <= 600,
    'Rack must have 1–8 lanes, 1–6 levels, 1–20 positions deep and at most 600 positions.');
  check(finite(r.laneSpacingM, 1.5, 10) && finite(r.bayDepthM, 1, 10) && finite(r.levelHeightM, 1.5, 8), 'Invalid metric rack dimensions.');
  check(['two-way', 'four-way'].includes(r.shuttleType), 'Choose two-way or four-way shuttle movement.');
  check(e && integer(e.shuttles, 1, 16) && integer(e.lifts, 0, 4) && (r.levels === 1 || e.lifts > 0), 'Upper levels require at least one lift.');
  check(finite(e.shuttleSpeedMps, 0.05, 8) && finite(e.liftSpeedMps, 0.05, 5), 'Equipment speeds must be finite positive metres per second.');
  for (const key of ['loadSeconds', 'transferSeconds', 'exitSeconds', 'transferCarSeconds'])
    check(finite(e[key], 0.1, 3600), 'Invalid equipment service time: ' + key);
  check(integer(e.bufferCapacity, 1, 20), 'Buffer capacity must be 1–20 items.');
  check(d && integer(d.jobs, 1, 300) && finite(d.interarrivalSeconds, 0, 3600) && finite(d.jitter, 0, 0.8) && finite(d.storageFraction, 0, 1), 'Invalid bounded demand stream.');
  check(integer(d.initialInventory, 0, r.lanes * r.levels * r.depth), 'Initial inventory exceeds the configured storage capacity.');
  if (raw.kind === 'service-delivery') check(d.initialInventory === 0 && d.storageFraction === 1, 'Service deliveries start at the station; use zero initial inventory and storage fraction 1.');
  check(finite(raw.horizonSeconds, 1, 86400), 'Reporting horizon must be between 1 and 86400 seconds.');
  check(c && typeof c.currency === 'string' && /^[A-Z]{3}$/.test(c.currency), 'Use one three-letter currency code.');
  for (const key of ['shuttle', 'lift', 'station']) check(finite(c[key], 0, 1e8), 'Invalid entered equipment cost: ' + key);
  check(Array.isArray(raw.closures) && raw.closures.length <= 40, 'At most 40 resource closures are supported.');
  const closures = raw.closures.map(a => {
    check(a && identifier(a.resourceId) && finite(a.startSeconds, 0, raw.horizonSeconds) && finite(a.endSeconds, a.startSeconds, raw.horizonSeconds) && a.endSeconds > a.startSeconds, 'Invalid closure interval.');
    return {resourceId: a.resourceId, startSeconds: a.startSeconds, endSeconds: a.endSeconds};
  }).sort((a, b) => a.startSeconds - b.startSeconds || a.resourceId.localeCompare(b.resourceId) || a.endSeconds - b.endSeconds);
  const parameterSources = {};
  check(raw.parameterSources === undefined || (raw.parameterSources && !Array.isArray(raw.parameterSources) && Object.keys(raw.parameterSources).length <= 50), 'Invalid parameter sources.');
  for (const [key, value] of Object.entries(raw.parameterSources ?? {})) {
    check(identifier(key) && value && ['assumed', 'manufacturer', 'measured'].includes(value.kind) && title(value.reference) && typeof value.unit === 'string' && value.unit.length <= 40, 'Invalid parameter source: ' + key);
    check(value.value === undefined || finite(value.value, 0, 1e9), 'Invalid sourced parameter value.');
    check(value.sourceSha256 === undefined || (typeof value.sourceSha256 === 'string' && /^[a-f0-9]{64}$/.test(value.sourceSha256)), 'Invalid parameter evidence digest.');
    check(value.canonicalSourceSha256 === undefined || (typeof value.canonicalSourceSha256 === 'string' && /^[a-f0-9]{64}$/.test(value.canonicalSourceSha256)), 'Invalid canonical parameter evidence digest.');
    check(value.samples === undefined || integer(value.samples, 1, 5000), 'Invalid parameter evidence sample count.');
    const actual = key.split('.').reduce((node, part) => Object.prototype.hasOwnProperty.call(node ?? {}, part) ? node[part] : undefined, raw);
    if (value.kind !== 'assumed') check(value.value !== undefined && typeof actual === 'number' && actual === value.value, 'Sourced parameter changed; review its evidence: ' + key);
    parameterSources[key] = {kind: value.kind, reference: value.reference, unit: value.unit, ...(value.value === undefined ? {} : {value: value.value}),
      ...(value.sourceSha256 === undefined ? {} : {sourceSha256: value.sourceSha256}),
      ...(value.canonicalSourceSha256 === undefined ? {} : {canonicalSourceSha256: value.canonicalSourceSha256}),
      ...(value.samples === undefined ? {} : {samples: value.samples})};
  }
  const scenario = {
    schema: OPERATIONS_SCHEMA, id: raw.id, name: raw.name, kind: raw.kind, origin: raw.origin,
    rack: {lanes: r.lanes, levels: r.levels, depth: r.depth, laneSpacingM: r.laneSpacingM, bayDepthM: r.bayDepthM, levelHeightM: r.levelHeightM, shuttleType: r.shuttleType},
    equipment: {shuttles: e.shuttles, lifts: e.lifts, shuttleSpeedMps: e.shuttleSpeedMps, liftSpeedMps: e.liftSpeedMps, loadSeconds: e.loadSeconds, transferSeconds: e.transferSeconds, exitSeconds: e.exitSeconds, bufferCapacity: e.bufferCapacity, transferCarSeconds: e.transferCarSeconds},
    demand: {jobs: d.jobs, interarrivalSeconds: d.interarrivalSeconds, jitter: d.jitter, storageFraction: d.storageFraction, initialInventory: d.initialInventory},
    horizonSeconds: raw.horizonSeconds, closures,
    costs: {currency: c.currency, shuttle: c.shuttle, lift: c.lift, station: c.station}, parameterSources,
  };
  if (raw.spaceBinding !== undefined) {
    // The review boundary independently authenticates these bytes and checks fit.
    const bytes = JSON.stringify(raw.spaceBinding);
    check(bytes.length <= 2 * 1024 * 1024 && raw.spaceBinding?.schema === 'brainsnn.operations-space/v1', 'Invalid or oversized space reference.');
    scenario.spaceBinding = clone(raw.spaceBinding);
  }
  return scenario;
}

export function exampleScenario(kind = 'warehouse') {
  check(['warehouse', 'service-delivery'].includes(kind), 'Unknown operations example.');
  const service = kind === 'service-delivery';
  return normalizeScenario({
    schema: OPERATIONS_SCHEMA, id: service ? 'service-delivery-example' : 'warehouse-example',
    name: service ? 'Authored delivery operation' : 'Authored shuttle warehouse', kind, origin: 'authored',
    rack: {lanes: service ? 3 : 4, levels: 3, depth: service ? 3 : 8, laneSpacingM: service ? 4 : 2.4, bayDepthM: service ? 4 : 1.4, levelHeightM: 3, shuttleType: 'four-way'},
    equipment: {shuttles: 4, lifts: 1, shuttleSpeedMps: 1.2, liftSpeedMps: 0.45, loadSeconds: 4, transferSeconds: 8, exitSeconds: service ? 12 : 10, bufferCapacity: 2, transferCarSeconds: 12},
    demand: {jobs: 80, interarrivalSeconds: 18, jitter: 0.25, storageFraction: service ? 1 : 0.35, initialInventory: service ? 0 : 72},
    horizonSeconds: 1800, closures: [], costs: {currency: 'CAD', shuttle: service ? 25000 : 40000, lift: 90000, station: 18000},
    parameterSources: {'equipment.shuttleSpeedMps': {kind: 'assumed', reference: 'Authored example; replace with measured unloaded/loaded travel evidence.', unit: 'm/s', value: 1.2},
      'equipment.exitSeconds': {kind: 'assumed', reference: 'Authored station service assumption.', unit: 's', value: service ? 12 : 10}},
  });
}

export function compileScenario(input) {
  const scenario = normalizeScenario(input), r = scenario.rack, e = scenario.equipment;
  const geometry = [], resources = [], nodes = [], edges = [], slots = [];
  const addResource = (id, label, kind, capacity, position, size) => {
    const value = {id, label, kind, capacity, ...(position ? {position: [...position]} : {})}; resources.push(value);
    if (position && size) geometry.push({id, resourceId: id, label, kind, position: [...position], size: [...size]});
    return value;
  };
  const rackOriginX = 9, frontZ = 3, levelY = level => (level - 1) * r.levelHeightM;
  const node = (id, position) => { nodes.push({id, position}); return id; };
  const lanePoint = (level, lane, depth = 0) => [rackOriginX + (lane - 1) * r.laneSpacingM, levelY(level), frontZ + depth * r.bayDepthM];
  const liftPoint = (level, lift = 1) => [1.5 + (lift - 1) * 1.8, levelY(level), frontZ];
  const widthM = rackOriginX + (r.lanes - 1) * r.laneSpacingM + 1.5, depthM = frontZ + r.depth * r.bayDepthM + 1.5;
  geometry.push({id: 'floor', label: 'Declared operation footprint', kind: 'floor', position: [widthM / 2, -0.15, depthM / 2], size: [widthM, 0.2, depthM]});
  addResource('station', scenario.kind === 'service-delivery' ? 'Dispatch / receiving station' : 'Entry / exit station', 'station', 1, [1.5, 0.5, 0.8], [1.4, 1, 1.2]);
  addResource('buffer-in-ground', 'Ground inbound buffer', 'buffer', e.bufferCapacity, [3.5, 0.2, 0.8], [1.2, 0.4, 1.2]);
  addResource('buffer-out-ground', 'Ground outbound buffer', 'buffer', e.bufferCapacity, [5.2, 0.2, 0.8], [1.2, 0.4, 1.2]);
  addResource('shuttle-pool', scenario.kind === 'service-delivery' ? 'Delivery robot fleet' : 'Shuttle fleet', 'pool', e.shuttles);
  if (e.lifts) addResource('lift-pool', 'Lift fleet', 'pool', e.lifts);
  if (r.shuttleType === 'two-way') addResource('transfer-car', 'Lane-transfer carriers', 'pool', r.levels);
  for (let level = 1; level <= r.levels; level++) {
    addResource('cross-L' + level, 'Shared cross aisle, level ' + level, 'track', 1, [(widthM + 0.5) / 2, levelY(level) - 0.02, frontZ], [widthM - 0.5, 0.06, 0.25]);
    addResource('buffer-in-L' + level, 'Inbound transfer, level ' + level, 'buffer', e.bufferCapacity, [6.5, levelY(level) + 0.2, frontZ - 1.1], [1.2, 0.4, 1.2]);
    addResource('buffer-out-L' + level, 'Outbound transfer, level ' + level, 'buffer', e.bufferCapacity, [6.5, levelY(level) + 0.2, frontZ + 1.1], [1.2, 0.4, 1.2]);
    if (r.shuttleType === 'two-way') addResource('transfer-car-L' + level, 'Lane transfer, level ' + level, 'transfer', 1, [7.6, levelY(level), frontZ], [0.9, 0.3, 1]);
    for (let lift = 1; lift <= e.lifts; lift++) node('lift-stop-L' + level + '-V' + lift, liftPoint(level, lift));
    for (let lane = 1; lane <= r.lanes; lane++) {
      const trackId = 'track-L' + level + '-N' + lane;
      addResource(trackId, 'Lane ' + lane + ', level ' + level, 'track', 1, [lanePoint(level, lane)[0], levelY(level) - 0.02, frontZ + r.depth * r.bayDepthM / 2], [0.25, 0.06, r.depth * r.bayDepthM]);
      node('mouth-L' + level + '-N' + lane, lanePoint(level, lane));
      for (let depth = 1; depth <= r.depth; depth++) {
        const id = 'slot-L' + level + '-N' + lane + '-D' + depth, position = lanePoint(level, lane, depth);
        slots.push({id, level, lane, depth, position}); node(id, position);
        geometry.push({id, label: (scenario.kind === 'service-delivery' ? 'Delivery bay ' : 'Storage position ') + id.slice(5), kind: 'slot', position: [position[0], position[1] - 0.08, position[2]], size: [1.15, 0.12, Math.min(1.2, r.bayDepthM * 0.8)]});
        edges.push({id: 'edge-' + id, from: depth === 1 ? 'mouth-L' + level + '-N' + lane : 'slot-L' + level + '-N' + lane + '-D' + (depth - 1), to: id, resourceId: trackId, distanceM: r.bayDepthM, modes: ['two-way', 'four-way']});
      }
      if (lane > 1) edges.push({id: 'cross-L' + level + '-N' + lane, from: 'mouth-L' + level + '-N' + (lane - 1), to: 'mouth-L' + level + '-N' + lane, resourceId: 'cross-L' + level, distanceM: r.laneSpacingM,
        modes: ['four-way'], transferResourceId: 'transfer-car-L' + level});
    }
    for (let lift = 1; lift <= e.lifts; lift++) {
      edges.push({id: 'lift-access-L' + level + '-V' + lift, from: 'lift-stop-L' + level + '-V' + lift, to: 'mouth-L' + level + '-N1', resourceId: 'cross-L' + level,
        distanceM: Math.abs(liftPoint(level, lift)[0] - rackOriginX), modes: ['four-way'], transferResourceId: 'transfer-car-L' + level});
      if (level > 1) edges.push({id: 'vertical-L' + level + '-V' + lift, from: 'lift-stop-L' + (level - 1) + '-V' + lift, to: 'lift-stop-L' + level + '-V' + lift, resourceId: 'lift-' + lift, distanceM: r.levelHeightM, modes: ['lift']});
    }
  }
  if (scenario.kind === 'warehouse') {
    const height = (r.levels - 1) * r.levelHeightM + 1.1;
    for (let lane = 1; lane <= r.lanes; lane++) for (let depth = 1; depth <= r.depth; depth++) {
      const [x, , z] = lanePoint(1, lane, depth);
      for (const side of [-1, 1]) geometry.push({id: 'upright-N' + lane + '-D' + depth + '-S' + side,
        label: 'Rack upright proxy', kind: 'rack', position: [x + side * 0.66, height / 2, z], size: [0.08, height, 0.08]});
      for (let level = 1; level <= r.levels; level++) geometry.push({id: 'beam-L' + level + '-N' + lane + '-D' + depth,
        label: 'Rack crossbeam proxy', kind: 'rack', position: [x, levelY(level) - 0.05, z], size: [1.4, 0.12, 0.08]});
    }
  }
  for (let i = 1; i <= e.shuttles; i++) {
    const level = (i - 1) % r.levels + 1, lane = Math.floor((i - 1) / r.levels) % r.lanes + 1, position = lanePoint(level, lane);
    addResource('shuttle-' + i, (scenario.kind === 'service-delivery' ? 'Robot ' : 'Shuttle ') + i, 'shuttle', 1, position, [0.9, 0.4, 1.1]);
  }
  for (let i = 1; i <= e.lifts; i++) addResource('lift-' + i, 'Lift ' + i, 'lift', 1, liftPoint(1, i), [1.3, 0.25, 1.3]);
  const resourceIds = new Set(resources.filter(a => a.kind !== 'pool').map(a => a.id));
  for (const closure of scenario.closures) check(resourceIds.has(closure.resourceId), 'Closure references an unknown or pooled resource: ' + closure.resourceId);
  return {scenario, geometry, resources, slots, nodes, edges, bounds: {widthM, depthM, heightM: r.levels * r.levelHeightM},
    rackOriginX, frontZ, stationPosition: [1.5, 0, 0.8]};
}

/** Workload randomness is independent of geometry and dispatch decisions. */
export function frozenDemand(input, seed = 11) {
  const scenario = normalizeScenario(input);
  check(integer(seed, 0, 0x7fffffff), 'Seed must be an integer from 0 to 2147483647.');
  let state = seed >>> 0;
  const random = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 4294967296; };
  let time = 0;
  return Array.from({length: scenario.demand.jobs}, (_, i) => {
    time += scenario.demand.interarrivalSeconds * (1 + (2 * random() - 1) * scenario.demand.jitter);
    return {id: 'job-' + String(i + 1).padStart(4, '0'), type: scenario.kind === 'service-delivery' ? 'deliver' : random() < scenario.demand.storageFraction ? 'store' : 'retrieve',
      arrivalSeconds: time, locationFraction: random()};
  });
}
