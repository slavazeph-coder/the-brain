import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addGeneratedAsset, createTimelineExample, MAX_GENERATED_ASSET_BYTES, normalizeTimeline,
  parseTimelineTime, snapshotAt, timelineCheckpoints,
} from '../../brainsnn-r3f-app/public/world/site-timeline.mjs';

const time = (minute) => `2026-12-03T14:${minute}:00Z`;
const zoneAt = (timeline, minute, zoneId) => snapshotAt(timeline, time(minute)).zones.find((zone) => zone.id === zoneId).evidence;
const asset = {
  name: 'rehearsal.png', model: 'External generator', seed: '4', bytes: 200, sha256: 'a'.repeat(64),
};

test('late camera observations only appear once available, carrying their true capture age', () => {
  const timeline = createTimelineExample();
  const before = zoneAt(timeline, '17', 'bay');
  assert.equal(before.observed.id, 'bay-clear');
  assert.equal(before.estimated.id, 'bay-inbound');
  assert.equal(before.observed.stale, true);
  const delivered = zoneAt(timeline, '18', 'bay');
  assert.equal(delivered.observed.id, 'bay-occupied');
  assert.equal(delivered.observed.ageSeconds, 480);
  assert.equal(delivered.observed.stale, true);
  assert.equal(snapshotAt(timeline, time('17')).records.some((record) => record.id === 'bay-occupied'), false);
});

test('the replay exposes freshness changes at the configured boundary and keeps simulation separate', () => {
  const timeline = createTimelineExample();
  const checkpoints = timelineCheckpoints(timeline);
  assert.ok(checkpoints.includes(parseTimelineTime(time('15'))));
  const laneBeforeExpiry = zoneAt(timeline, '14', 'lane');
  assert.equal(laneBeforeExpiry.observed.state, 'clear');
  assert.equal(laneBeforeExpiry.observed.stale, false);
  assert.equal(laneBeforeExpiry.simulated.state, 'blocked');
  assert.equal(zoneAt(timeline, '15', 'lane').observed.stale, true);
  assert.deepEqual(zoneAt(timeline, '13', 'bay').simulated, null);
});

test('a late older observation cannot replace an already available fresher capture', () => {
  const timeline = createTimelineExample();
  timeline.records.push({
    id: 'old-late-arrival', zoneId: 'bay', sourceId: 'camera', capturedAt: time('05'), availableAt: time('27'),
    state: 'blocked', summary: 'Late replay of an older frame.',
  });
  const normalized = normalizeTimeline(timeline);
  assert.equal(zoneAt(normalized, '27', 'bay').observed.id, 'bay-release');
  assert.ok(snapshotAt(normalized, time('27')).records.some((record) => record.id === 'old-late-arrival'));
});

test('generated asset registration validates provenance and can only populate the simulated class', () => {
  const timeline = createTimelineExample();
  const generated = addGeneratedAsset(timeline, {
    zoneId: 'bay', capturedAt: time('20'), summary: 'Synthetic queue rehearsal frame', asset, recordId: 'synthetic-01',
  });
  assert.equal(timeline.records.length, 7);
  assert.deepEqual(normalizeTimeline(JSON.parse(JSON.stringify(generated))), generated);
  const bay = zoneAt(generated, '20', 'bay');
  assert.equal(bay.observed.id, 'bay-occupied');
  assert.equal(bay.simulated.kind, 'simulated');
  assert.equal(bay.simulated.state, 'unknown');
  assert.equal(bay.simulated.asset.sha256, asset.sha256);
  const generatedRecord = generated.records.find((record) => record.id === 'synthetic-01');
  generatedRecord.kind = 'observed';
  assert.throws(() => normalizeTimeline(generated), /conflicts with its source classification/);
});

test('rejects incompatible source and asset metadata, duplicate IDs and invalid timestamps', () => {
  const timeline = createTimelineExample();
  assert.throws(() => normalizeTimeline({ ...timeline, zones: [...timeline.zones, timeline.zones[0]] }), /unique IDs/);
  assert.throws(() => normalizeTimeline({ ...timeline, records: [{ ...timeline.records[0], zoneId: 'unknown' }] }), /listed source and zone/);
  assert.throws(() => normalizeTimeline({ ...timeline, records: [{ ...timeline.records[0], asset }] }), /require a generated-asset source/);
  assert.throws(() => normalizeTimeline({ ...timeline, records: [{ ...timeline.records[0], capturedAt: time('25') }] }), /before it was captured/);
  assert.throws(() => addGeneratedAsset(timeline, {
    zoneId: 'bay', capturedAt: time('20'), summary: 'Test', asset: { ...asset, bytes: MAX_GENERATED_ASSET_BYTES + 1 }, recordId: 'oversize',
  }), /32 MiB/);
  assert.throws(() => parseTimelineTime('2026-02-30T14:00:00Z'), /valid calendar/);
  assert.throws(() => parseTimelineTime('2026-12-03T14:00:00'), /UTC/);
});
