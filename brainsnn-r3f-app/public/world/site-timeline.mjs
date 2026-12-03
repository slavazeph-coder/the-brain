export const TIMELINE_SCHEMA = 'brainsnn.site-timeline/v1';
export const MAX_TIMELINE_BYTES = 4 * 1024 * 1024;
export const MAX_GENERATED_ASSET_BYTES = 32 * 1024 * 1024;
export const EVIDENCE_KINDS = Object.freeze(['observed', 'estimated', 'simulated']);

const SOURCE_TYPES = new Map([
  ['inspection', 'observed'],
  ['sensor', 'observed'],
  ['model', 'estimated'],
  ['scenario', 'simulated'],
  ['generated-asset', 'simulated'],
]);
const STATES = ['clear', 'occupied', 'blocked', 'unknown'];
const ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const SHA256 = /^[a-f0-9]{64}$/;
const MAX_RECORDS = 2_000;

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function object(value, field) {
  check(value && typeof value === 'object' && !Array.isArray(value), `${field} must be an object.`);
  return value;
}

function fieldText(value, field, length) {
  check(typeof value === 'string' && value.trim().length > 0 && value.length <= length,
    `${field} must contain 1–${length} characters.`);
  return value.trim();
}

function id(value, field) {
  check(typeof value === 'string' && ID.test(value), `${field} must be a simple ID of up to 64 characters.`);
  return value;
}

export function parseTimelineTime(value) {
  check(typeof value === 'string' && UTC.test(value), 'Use an ISO timestamp in UTC, for example 2026-12-03T14:00:00Z.');
  const milliseconds = Date.parse(value);
  const canonical = value.includes('.') ? value : value.replace('Z', '.000Z');
  check(Number.isFinite(milliseconds) && new Date(milliseconds).toISOString() === canonical,
    'The UTC timestamp is not a valid calendar date and time.');
  return milliseconds;
}

function timestamp(value, field) {
  try {
    return new Date(parseTimelineTime(value)).toISOString();
  } catch (error) {
    throw new Error(`${field}. ${error.message}`, { cause: error });
  }
}

function list(value, field, minimum, maximum) {
  check(Array.isArray(value) && value.length >= minimum && value.length <= maximum,
    `${field} must contain ${minimum}–${maximum} entries.`);
  return value;
}

function byId(rows, field) {
  const indexed = new Map(rows.map((row) => [row.id, row]));
  check(indexed.size === rows.length, `${field} must have unique IDs.`);
  return indexed;
}

function compareText(a, b) {
  return a === b ? 0 : a < b ? -1 : 1;
}

function compareRecords(a, b) {
  return compareText(a.capturedAt, b.capturedAt) || compareText(a.availableAt, b.availableAt) || compareText(a.id, b.id);
}

function normalizeAsset(value, field) {
  const asset = object(value, field);
  check(typeof asset.sha256 === 'string' && SHA256.test(asset.sha256), `${field} needs a lowercase SHA-256 digest.`);
  check(Number.isSafeInteger(asset.bytes) && asset.bytes > 0 && asset.bytes <= MAX_GENERATED_ASSET_BYTES,
    `${field} asset size must be between 1 byte and 32 MiB.`);
  return {
    name: fieldText(asset.name, `${field} file name`, 255),
    bytes: asset.bytes,
    sha256: asset.sha256,
    model: fieldText(asset.model, `${field} model`, 120),
    ...(asset.seed === undefined ? {} : { seed: fieldText(asset.seed, `${field} seed`, 80) }),
  };
}

export function normalizeTimeline(input) {
  const raw = object(input, 'History');
  check(raw.schema === TIMELINE_SCHEMA, `History schema must be ${TIMELINE_SCHEMA}.`);
  check(raw.mode === 'example' || raw.mode === 'site', 'History mode must be example or site.');
  const zones = list(raw.zones, 'Zones', 1, 24).map((value, index) => {
    const field = `Zone ${index + 1}`;
    const zone = object(value, field);
    return { id: id(zone.id, `${field} ID`), name: fieldText(zone.name, `${field} name`, 100) };
  });
  const zoneIndex = byId(zones, 'Zones');
  const sources = list(raw.sources, 'Sources', 1, 48).map((value, index) => {
    const field = `Source ${index + 1}`;
    const source = object(value, field);
    check(SOURCE_TYPES.has(source.type), `${field} type must be inspection, sensor, model, scenario or generated-asset.`);
    check(Number.isSafeInteger(source.freshForSeconds) && source.freshForSeconds >= 1 && source.freshForSeconds <= 2_592_000,
      `${field} freshness must be 1–2,592,000 seconds.`);
    return {
      id: id(source.id, `${field} ID`),
      name: fieldText(source.name, `${field} name`, 100),
      type: source.type,
      freshForSeconds: source.freshForSeconds,
      ...(source.reference === undefined ? {} : { reference: fieldText(source.reference, `${field} reference`, 240) }),
    };
  });
  const sourceIndex = byId(sources, 'Sources');
  const records = list(raw.records, 'Records', 1, MAX_RECORDS).map((value, index) => {
    const field = `Record ${index + 1}`;
    const record = object(value, field);
    const source = sourceIndex.get(record.sourceId);
    check(source && zoneIndex.has(record.zoneId), `${field} must refer to a listed source and zone.`);
    check(STATES.includes(record.state), `${field} state must be clear, occupied, blocked or unknown.`);
    const capturedAt = timestamp(record.capturedAt, `${field} capture time`);
    const availableAt = timestamp(record.availableAt, `${field} availability time`);
    check(capturedAt <= availableAt, `${field} was available before it was captured.`);
    check(source.type === 'generated-asset' || record.asset === undefined, `${field} assets require a generated-asset source.`);
    // Classification is derived from the source and cannot be overridden by a record.
    check(record.kind === undefined || record.kind === SOURCE_TYPES.get(source.type), `${field} conflicts with its source classification.`);
    return {
      id: id(record.id, `${field} ID`),
      zoneId: record.zoneId,
      sourceId: source.id,
      capturedAt,
      availableAt,
      state: record.state,
      summary: fieldText(record.summary, `${field} summary`, 240),
      ...(source.type === 'generated-asset' ? { asset: normalizeAsset(record.asset, field) } : {}),
    };
  });
  byId(records, 'Records');
  records.sort((a, b) => compareText(a.availableAt, b.availableAt) || compareRecords(a, b));
  return {
    schema: TIMELINE_SCHEMA,
    mode: raw.mode,
    siteName: fieldText(raw.siteName, 'Site name', 100),
    zones,
    sources,
    records,
  };
}

export function sourceKind(source) {
  return SOURCE_TYPES.get(source.type);
}

export function timelineCheckpoints(timeline) {
  const sources = new Map(timeline.sources.map((source) => [source.id, source]));
  const end = Date.parse(timeline.records.at(-1).availableAt);
  const checkpoints = new Set();
  for (const record of timeline.records) {
    const available = Date.parse(record.availableAt);
    const expires = Date.parse(record.capturedAt) + sources.get(record.sourceId).freshForSeconds * 1000;
    checkpoints.add(available);
    if (expires > available && expires <= end) checkpoints.add(expires);
  }
  return [...checkpoints].sort((a, b) => a - b);
}

export function snapshotAt(timeline, time) {
  const asOf = typeof time === 'number' ? time : parseTimelineTime(time);
  check(Number.isSafeInteger(asOf) && Math.abs(asOf) <= 8.64e15, 'The replay time is invalid.');
  const sources = new Map(timeline.sources.map((source) => [source.id, source]));
  const zoneRecords = new Map(timeline.zones.map((zone) => [zone.id, new Map()]));
  const records = [];
  for (const record of timeline.records) {
    if (Date.parse(record.availableAt) > asOf) break;
    const source = sources.get(record.sourceId);
    const kind = sourceKind(source);
    const ageMilliseconds = asOf - Date.parse(record.capturedAt);
    const result = {
      ...record,
      kind,
      ageSeconds: Math.floor(ageMilliseconds / 1000),
      stale: ageMilliseconds >= source.freshForSeconds * 1000,
    };
    records.push(result);
    const lanes = zoneRecords.get(record.zoneId);
    const current = lanes.get(kind);
    if (!current || compareRecords(record, current) > 0) lanes.set(kind, result);
  }
  return {
    schema: 'brainsnn.site-timeline-snapshot/v1',
    mode: timeline.mode,
    siteName: timeline.siteName,
    asOf: new Date(asOf).toISOString(),
    sources: timeline.sources,
    zones: timeline.zones.map((zone) => ({
      ...zone,
      evidence: Object.fromEntries(EVIDENCE_KINDS.map((kind) => [kind, zoneRecords.get(zone.id).get(kind) ?? null])),
    })),
    records,
  };
}

export function addGeneratedAsset(timeline, { zoneId, capturedAt, summary, asset, recordId }) {
  const existing = timeline.sources.find((source) => source.type === 'generated-asset');
  const source = existing ?? {
    id: `generated-${recordId}`,
    name: 'Local generated assets',
    type: 'generated-asset',
    freshForSeconds: 3600,
    reference: 'Locally registered asset metadata and SHA-256 digest',
  };
  return normalizeTimeline({
    ...timeline,
    sources: existing ? timeline.sources : [...timeline.sources, source],
    records: [...timeline.records, {
      id: recordId, zoneId, sourceId: source.id, capturedAt, availableAt: capturedAt,
      summary, state: 'unknown', asset,
    }],
  });
}

export function createTimelineExample() {
  return normalizeTimeline({
    schema: TIMELINE_SCHEMA,
    mode: 'example',
    siteName: 'Service yard',
    zones: [
      { id: 'bay', name: 'Loading bay' },
      { id: 'lane', name: 'Service lane' },
      { id: 'staging', name: 'Staging area' },
    ],
    sources: [
      { id: 'crew', name: 'Crew walkthrough', type: 'inspection', freshForSeconds: 900, reference: 'Authored example of a field note' },
      { id: 'camera', name: 'Yard camera', type: 'sensor', freshForSeconds: 300, reference: 'Authored example of a retained camera record' },
      { id: 'model', name: 'Occupancy estimate', type: 'model', freshForSeconds: 600, reference: 'Authored example of an occupancy projection' },
      { id: 'scenario', name: 'Delivery rehearsal', type: 'scenario', freshForSeconds: 3_600, reference: 'Authored what-if scenario' },
    ],
    records: [
      exampleRecord('bay-clear', 'bay', 'crew', '00', '00', 'clear', 'Crew reports the bay is clear.'),
      exampleRecord('lane-clear', 'lane', 'crew', '00', '00', 'clear', 'Crew reports the service lane is clear.'),
      exampleRecord('bay-inbound', 'bay', 'model', '04', '04', 'occupied', 'A booked truck is expected at the bay.'),
      exampleRecord('lane-rehearsal', 'lane', 'scenario', '07', '07', 'blocked', 'A rehearsal closes the lane to test an alternate route.'),
      exampleRecord('bay-occupied', 'bay', 'camera', '10', '18', 'occupied', 'The retained frame shows a truck in the bay. The frame arrived eight minutes later.'),
      exampleRecord('staging-occupied', 'staging', 'crew', '13', '13', 'occupied', 'Crew reports pallets in the staging area.'),
      exampleRecord('bay-release', 'bay', 'crew', '24', '24', 'clear', 'Crew reports the truck has left the bay.'),
    ],
  });
}

function exampleRecord(id, zoneId, sourceId, capturedMinute, availableMinute, state, summary) {
  return {
    id, zoneId, sourceId, state, summary,
    capturedAt: `2026-12-03T14:${capturedMinute}:00Z`,
    availableAt: `2026-12-03T14:${availableMinute}:00Z`,
  };
}
