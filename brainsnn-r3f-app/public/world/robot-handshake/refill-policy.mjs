// Advisory decisions for a single scrubber encounter. Times share the recorder's
// millisecond clock. The caller selects the bay and sampling references for that run.
export const REFILL_FRESHNESS_MS = Object.freeze({
  sight: 15000, hearing: 15000, touch: 5000, smell: 120000, taste: 60000,
});

const sources = {
  sight: ['scrubber', 'courier'],
  hearing: ['dock'],
  touch: ['scrubber', 'dock'],
  smell: ['scrubber', 'courier'],
  taste: ['dock'],
};

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const finite = Number.isFinite;
const timestamp = value => Number.isSafeInteger(value) && value >= 0;
const identifier = value => typeof value === 'string' && value.length > 0 && value.length <= 128 &&
  value.trim() === value && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);
const vocIndex = value => finite(value) && value >= 1 && value <= 500;

function requireField(valid, message) {
  if (!valid) throw new Error(message);
}

function validValue(sense, value) {
  if (!record(value)) return false;
  switch (sense) {
    case 'sight':
    case 'hearing':
      return value.tag === '' || identifier(value.tag);
    case 'touch':
      return typeof value.seated === 'boolean';
    case 'smell':
      return vocIndex(value.index) && vocIndex(value.baseline);
    case 'taste':
      return finite(value.conductivityUsCm) && value.conductivityUsCm >= 0 && finite(value.tempC);
  }
  return false;
}

export function validateRefillRun(run) {
  requireField(record(run) && run.schema === 'brainsnn-refill-run/v1', 'Unrecognized refill run.');
  requireField(run.origin === 'simulated' || run.origin === 'recorded', 'Unknown run origin.');
  requireField(identifier(run.targetBay) && timestamp(run.atMs), 'Invalid target bay or decision time.');
  if (run.origin === 'recorded') {
    requireField(identifier(run.site) && identifier(run.referenceId), 'Recorded runs need a site and a calibration reference ID.');
  }
  const r = run.references;
  requireField(record(r) && finite(r.fillMin) && r.fillMin >= 0 && finite(r.fillMax) &&
    r.fillMax > r.fillMin && finite(r.referenceTempC) && finite(r.tempToleranceC) && r.tempToleranceC >= 0 &&
    finite(r.vocMaxDelta) && r.vocMaxDelta >= 0 && r.vocMaxDelta <= 499,
    'Invalid site reference range, temperature tolerance, or VOC change threshold.');
  requireField(Array.isArray(run.observations) && run.observations.length <= 4096,
    'Expected a list of at most 4096 observations.');
  const ids = new Set();
  for (const o of run.observations) {
    requireField(record(o) && identifier(o.id) && !ids.has(o.id), 'An observation has a missing or duplicate ID.');
    ids.add(o.id);
    if (run.origin === 'recorded') {
      requireField(identifier(o.instrument) && identifier(o.calibration),
        'A recorded observation needs its instrument and calibration IDs.');
    }
    requireField(identifier(o.bay) && timestamp(o.atMs) && o.atMs <= run.atMs,
      'An observation has an invalid bay or a time after the decision.');
    requireField(typeof o.sense === 'string' && Object.hasOwn(sources, o.sense) &&
      sources[o.sense].includes(o.source), 'An observation has an unsupported sense or source.');
    requireField(validValue(o.sense, o.value), 'Invalid ' + o.sense + ' measurement.');
  }
  return run;
}

// Keep simultaneous readings so that an ambiguous tie cannot be resolved by
// rearranging an imported file. A later unreadable value supersedes a prior read.
function currentReadings(run) {
  const bySource = new Map();
  for (const o of run.observations) {
    if (run.atMs - o.atMs > REFILL_FRESHNESS_MS[o.sense]) continue;
    // Docks are stationary and each bay has its own dock. A mobile source that
    // moves to another bay supersedes its earlier same-sense measurement.
    if (o.source === 'dock' && o.bay !== run.targetBay) continue;
    const key = o.sense + '/' + o.source;
    const readings = bySource.get(key);
    if (!readings || o.atMs > readings[0].atMs) bySource.set(key, [o]);
    else if (o.atMs === readings[0].atMs) readings.push(o);
  }
  return Array.from(bySource.values()).flat();
}

function identityCheck(readings, target) {
  // A failed decode does not erase the location of the mobile scrubber.
  if (readings.some(o => o.source === 'scrubber' && o.sense === 'sight' && o.bay !== target)) {
    return {key: 'identity', status: 'hold', detail: 'The scrubber reports sight at another bay. Recheck its location.'};
  }
  const tags = readings.filter(o => (o.sense === 'sight' || o.sense === 'hearing') &&
    (o.bay === target || o.source === 'scrubber') && o.value.tag !== '');
  if (tags.some(o => o.bay !== target || o.value.tag !== target)) {
    return {key: 'identity', status: 'hold', detail: 'A fresh tag identifies another bay. Recheck the scrubber location.'};
  }
  return tags.length
    ? {key: 'identity', status: 'pass', detail: 'A fresh tag identifies ' + target + '.'}
    : {key: 'identity', status: 'request', detail: 'Ask for a new tag reading at ' + target + '.'};
}

function seatingCheck(readings, target) {
  const contacts = readings.filter(o => o.sense === 'touch' && o.bay === target);
  const scrubberElsewhere = readings.some(o => o.sense === 'touch' && o.source === 'scrubber' && o.bay !== target);
  if (scrubberElsewhere) return {key: 'seating', status: 'hold', detail: 'The scrubber reports contact at another bay.'};
  if (!contacts.length) return {key: 'seating', status: 'request', detail: 'Request a fresh seating measurement.'};
  if (contacts.some(o => !o.value.seated)) {
    if (contacts.some(o => o.value.seated)) {
      return {key: 'seating', status: 'hold', detail: 'Fresh contact readings disagree about seating. Inspect the dock.'};
    }
    return {key: 'seating', status: 'retry', detail: 'Incomplete contact. Retry docking and measure seating again.'};
  }
  return {key: 'seating', status: 'pass', detail: 'Contact indicates the scrubber is seated.'};
}

function fillCheck(readings, target, refs) {
  const samples = readings.filter(o => o.sense === 'taste' && o.bay === target);
  if (!samples.length) return {key: 'fill', status: 'request', detail: 'Request a fresh fill-line sample from the dock.'};
  if (samples.some(o => Math.abs(o.value.tempC - refs.referenceTempC) > refs.tempToleranceC)) {
    return {key: 'fill', status: 'hold', detail: 'Sample temperature is outside the calibrated range. Review the fill.'};
  }
  if (samples.some(o => o.value.conductivityUsCm < refs.fillMin || o.value.conductivityUsCm > refs.fillMax)) {
    return {key: 'fill', status: 'hold', detail: 'Conductivity is outside the expected fill range. Review the fill.'};
  }
  return {key: 'fill', status: 'pass', detail: 'The sampled fill line is within its conductivity and temperature ranges.'};
}

function airCheck(readings, target, refs, requests) {
  const samples = readings.filter(o => o.sense === 'smell' && o.bay === target);
  if (!samples.length) return {key: 'air', status: 'unknown', detail: 'No recent air sample at this bay.'};
  const changed = samples.filter(o => Math.abs(o.value.index - o.value.baseline) > refs.vocMaxDelta);
  if (!changed.length) return {key: 'air', status: 'pass', detail: 'Recent air readings are within the reference change threshold.'};
  if (new Set(changed.map(o => o.source)).size > 1) {
    return {key: 'air', status: 'advisory', detail: 'Two sources measured an air change. Flag this location for operator review.'};
  }
  const source = changed[0].source === 'courier' ? 'scrubber' : 'courier';
  const latestChange = Math.max(...changed.map(o => o.atMs));
  if (samples.some(o => o.source === source && o.atMs >= latestChange)) {
    return {key: 'air', status: 'advisory', detail: 'A second source did not confirm the air change. Retain both readings.'};
  }
  const reason = 'Recheck the air change at ' + target + ' on a second pass.';
  requests.push({source, sense: 'smell', reason});
  return {key: 'air', status: 'advisory', detail: reason};
}

export function evaluateRefill(run) {
  try {
    validateRefillRun(run);
  } catch (error) {
    return {status: 'hold', next: error.message, checks: [{key: 'input', status: 'hold', detail: error.message}], requests: []};
  }
  const {targetBay, references} = run;
  const readings = currentReadings(run);
  const required = [
    identityCheck(readings, targetBay),
    seatingCheck(readings, targetBay),
    fillCheck(readings, targetBay, references),
  ];
  const requests = [];
  const requestSource = {identity: ['courier', 'sight'], seating: ['dock', 'touch'], fill: ['dock', 'taste']};
  for (const c of required) {
    if (c.status !== 'request') continue;
    const [source, sense] = requestSource[c.key];
    requests.push({source, sense, reason: c.detail});
  }
  const air = airCheck(readings, targetBay, references, requests);
  const blocking = ['hold', 'retry', 'request'].map(status => required.find(c => c.status === status)).find(Boolean);
  return {
    status: blocking?.status ?? 'ready',
    next: blocking?.detail ?? 'Bay, seating and sampled fill meet the recorded references. Ready for operator review.',
    checks: [...required, air],
    requests,
  };
}
