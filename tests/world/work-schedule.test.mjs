import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {sceneBinding, sceneInventory, sha256} from '../../brainsnn-r3f-app/public/world/operational-twin.mjs';
import {parseScheduleCsv, validateBaseline, isScheduleDate, SCHEDULE_HEADER, MAX_SCHEDULE_BYTES} from '../../brainsnn-r3f-app/public/world/work-schedule.mjs';

const sceneBytes = await readFile(new URL('../../brainsnn-r3f-app/public/world/fixtures/asbuilt-current.scene.json', import.meta.url));
const scene = JSON.parse(sceneBytes);
const binding = sceneBinding(scene, await sha256(sceneBytes));
const parts = sceneInventory(scene);
const [wallA, wallB] = parts.map(part => part.componentId);
const rows = [
  ['install', 'Install', '2026-12-02', '2026-12-03', 'delivery', 'Mechanical', '', 'Room A', wallA],
  ['delivery', 'Deliver', '2026-12-01', '2026-12-02', '', 'Receiving', 'Cart', 'East entry', wallA + '|' + wallB],
  ['inspect', 'Inspect', '2026-12-02', '2026-12-02', '', 'QA', '', 'Room B', wallB],
];
const csv = rows => [SCHEDULE_HEADER, ...rows.map(row => row.join(','))].join('\r\n');
const parse = (text = csv(rows)) => parseScheduleCsv(text, binding, parts);

test('CSV uses the compiled inventory, supports many-to-many links and preserves planner order', () => {
  const baseline = parse();
  assert.equal(baseline.activities.length, 3);
  assert.deepEqual(baseline.activities[1].componentIds, [wallA, wallB]);
  assert.deepEqual(baseline.activities[0].predecessors, ['delivery']);
  assert.deepEqual(baseline.activities.map(activity => activity.id), ['install', 'delivery', 'inspect']);
  assert.equal(baseline.activities[0].equipment, '');
  assert.equal(baseline.binding.sceneSha256, binding.sceneSha256);
});

test('common CSV quoting, UTF-8 BOM, CRLF, embedded newlines, doubled quotes and multiple dependencies', () => {
  const sample = structuredClone(rows);
  sample[2][1] = '"Inspect, then ""record""\nresult"';
  sample[2][4] = 'delivery | install';
  const received = parse('\ufeff' + csv(sample) + '\r\n');
  assert.equal(received.activities[2].name, 'Inspect, then "record"\nresult');
  assert.deepEqual(received.activities[2].predecessors, ['delivery', 'install']);
  assert.deepEqual(parse(csv(rows).replaceAll('\r\n', '\n')), parse(csv(rows)));
});

test('baseline survives JSON readback, is deeply immutable, and cannot alias caller arrays or binding', () => {
  const baseline = parse();
  const original = JSON.parse(JSON.stringify(baseline));
  const source = {...binding};
  const imported = validateBaseline(original, source, parts);
  original.activities[1].componentIds.length = 0;
  original.activities[0].start = '2031-01-01';
  source.revision++;
  assert.deepEqual(imported, baseline);
  assert.throws(() => { imported.activities[0].start = '2030-01-01'; }, TypeError);
  assert.throws(() => imported.activities[1].componentIds.reverse(), TypeError);
  assert.throws(() => imported.activities.push({}), TypeError);
});

test('exact file bytes, source graph and revision are checked separately, and added validation claims are refused', () => {
  const baseline = parse();
  for (const [key, value] of Object.entries({sceneSha256:'0'.repeat(64), sourceSha256:'1'.repeat(64),
    contentSha256:'2'.repeat(64), revision:binding.revision + 1, units:'ft', coordinateFrame:'z-up'})) {
    const modified = structuredClone(baseline);
    modified.binding[key] = value;
    assert.throws(() => validateBaseline(modified, binding, parts), /binding|different scene/);
  }
  for (const modified of [{...baseline, validation:'verified'}, {...baseline, binding:{...binding, trusted:true}},
    {...baseline, activities: [{...baseline.activities[0], measured:true}]}]) {
    assert.throws(() => validateBaseline(modified, binding, parts), /Unexpected or missing/);
  }
  assert.throws(() => validateBaseline(baseline, {...binding, sceneSha256:''}, parts), /digest/);
  assert.throws(() => validateBaseline(baseline, binding, parts.slice(1)), /components in this scene/);
});

test('activities reject duplicate, cyclic, missing and malformed dependency links and out-of-scene products', () => {
  for (const [row, col, value, expected] of [
    [1,0,'inspect',/unique/], [1,4,'delivery',/Cyclic/], [1,4,'install',/Cyclic/],
    [0,4,'absent',/Unknown predecessor/], [0,4,'delivery|delivery',/repeated/],
    [0,4,'|delivery',/Invalid/], [0,4,'delivery|',/Invalid/], [0,0,'Unit 1',/Activity IDs/],
    [0,8,'nonmember',/components in this scene/], [0,8,'',/components in this scene/],
    [0,8,wallA+'|'+wallA,/repeated/], [0,7,'  ',/work area/], [0,1,'',/activity name/],
  ]) {
    const sample = structuredClone(rows);
    sample[row][col] = value;
    assert.throws(() => parse(csv(sample)), expected);
  }
});

test('dates are inclusive and timezone independent, and reject impossible dates and reversed ranges', () => {
  for (const day of ['0001-01-01','2000-02-29','2028-02-29','9999-12-31']) assert.equal(isScheduleDate(day), true, day);
  for (const day of ['0000-01-01','1900-02-29','2026-02-29','2026-04-31','2026-02-30','2026-13-01','2026-01-00',
    '12/01/2026','2026-12-01T00:00:00Z',null,{}]) assert.equal(isScheduleDate(day), false, String(day));
  for (const day of ['2026-11-30','2026-02-30']) {
    const sample = structuredClone(rows);
    sample[2][3] = day;
    assert.throws(() => parse(csv(sample)), /Invalid dates/);
  }
});

test('rejects malformed CSV, reordered headers, excess fields, missing columns, empty and oversized work plans', () => {
  for (const sample of ['', SCHEDULE_HEADER, csv(rows).replace('id,name','name,id'),
    csv(rows).replace('Install', '"Unclosed'),csv(rows).replace('Install', 'ins"tall'),
    csv(rows).replace('Install', '"Install"junk'),csv(rows).replace('Install', 'Inst,all'),
    csv(rows).replace('Install,',''),csv(rows)+'\n\n']) {
    assert.throws(() => parse(sample));
  }
  assert.throws(() => parse('€'.repeat(Math.ceil(MAX_SCHEDULE_BYTES / 3))), /1 MiB/);
  assert.throws(() => parse(csv(Array.from({length:513}, () => rows[0]))), /512/);
});

test('accepts 512 dependency layers including the first activity at the end of the CSV', () => {
  const chain = Array.from({length:512}, (_, index) =>
    ['t'+index, 'Work', '2026-12-01', '2026-12-31', index ? 't'+(index-1) : '', '', '', 'Zone', wallA]);
  assert.equal(parse(csv(chain.reverse())).activities.length, 512);
});
