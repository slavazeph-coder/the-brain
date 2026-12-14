import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
  validateScene, inspectPlacement, addObject, applyFrame, trialRecord, readTrialInputs, yawBy,
} from '../../brainsnn-r3f-app/public/world/object-scene.mjs';
import {livingRoom, robotWorkshop} from '../../brainsnn-r3f-app/public/world/object-examples.mjs';

const root = new URL('../../brainsnn-r3f-app/public/world/', import.meta.url);
const desk = JSON.parse(readFileSync(new URL('examples/semantic-room/objects.json', root)));
const first = doc => doc.objects[0];

test('the desk and authored rooms round trip with no imported permissions or executable state', () => {
  for (const input of [desk, livingRoom(), robotWorkshop()]) {
    const clean = validateScene({...input, simulationOnly:false, dispatch:true, verified:true});
    assert.ok(clean.simulationOnly && !('dispatch' in clean) && !('verified' in clean));
    assert.deepEqual(validateScene(JSON.parse(JSON.stringify(clean))), clean);
    assert.notEqual(first(clean).geometry.vertices, first(input).geometry.vertices);
  }
});

test('rejects ambiguous scenes, overstated units, invalid source IDs and unbounded mesh values', () => {
  const mutations = [
    s => { s.frame = 'z-up'; }, s => { s.units = 'cm'; },
    s => { s.lighting = {day:.4, key:true, fill:false, fillObject:'ghost'}; },
    s => { s.objects[1].id = first(s).id; },
    s => { first(s).physics.mass = 0; }, s => { first(s).physics.fixed = 'false'; },
    s => { first(s).source.sha256 = 'none'; }, s => { first(s).position[2] = NaN; },
    s => { first(s).rotation[2] = 1; }, s => { first(s).material.color = 'url(x)'; },
    s => { first(s).geometry.triangles[0] = 1e6; }, s => { first(s).geometry.vertices[2] = 5; },
    s => { first(s).geometry.colors[1] = 256; }, s => { first(s).name = '\u202eXYZ'; },
    s => { first(s).geometry.triangles = Array(720003).fill(0); },
  ];
  for (const mutate of mutations) {
    const copy = structuredClone(desk);
    mutate(copy);
    assert.throws(() => validateScene(copy), /Check/);
  }
});

test('placing a kept object honours rotated dimensions, never overwrites the source, and refuses stale frames', () => {
  const scene = validateScene(livingRoom());
  const item = desk.objects[1], anchor = first(scene);
  const original = structuredClone(item);
  const placed = addObject(scene, {...item, rotation:yawBy(item.rotation, 90)}, anchor);
  const next = placed.objects.at(-1);
  assert.deepEqual(item, original);
  assert.notEqual(next.id, item.id);
  assert.deepEqual(next.source, item.source);
  assert.deepEqual(next.geometry, item.geometry);
  assert.equal(next.position[0], anchor.position[0]);
  assert.ok(next.position[1] > anchor.position[1]);
  assert.deepEqual(inspectPlacement(placed, next).conflicts, []);
  assert.throws(() => applyFrame(placed, scene.objects), /frame length/);
  assert.throws(() => applyFrame(placed, placed.objects.toReversed()), /identity/);
});

test('reopening a saved trial verifies the inputs, discards untrusted outcomes and refuses changed material', async () => {
  const scene = livingRoom();
  const options = {selectedId: 'vase', mode:'push', strength: 1.2};
  const record = await trialRecord(scene, options, {report: {moved:99}, frames: ['fake'], fps:1});
  const replay = await readTrialInputs(JSON.parse(JSON.stringify(record)));
  assert.deepEqual(replay, {scene:validateScene(scene), options});
  first(record.scene).physics.mass *= 2;
  await assert.rejects(readTrialInputs(record), /digest/);
});

test('the shell includes the separate renderer and worker, and the room editor exposes a local handoff', () => {
  const sw = readFileSync(new URL('sw.js', root),'utf8');
  for (const name of ['objects.html','objects.css','vendor/object-studio.js','vendor/object-worker.js']) {
    assert.ok(sw.includes("'./" + name + "'"));
  }
  assert.match(readFileSync(new URL('splat.html', root),'utf8'), /id="open-object-studio" href=".\/objects.html"/);
});

test('the four-photo scene is the recorded RGB run and retains only supported object IDs', async () => {
  const dir = new URL('examples/semantic-room/', root);
  const report = JSON.parse(readFileSync(new URL('rgb-report.json',dir)));
  const bytes = readFileSync(new URL('rgb-objects.json',dir));
  const scene = validateScene(JSON.parse(bytes));
  assert.equal(report.sceneSha256, Buffer.from(await crypto.subtle.digest('SHA-256',bytes)).toString('hex'));
  assert.equal(report.registeredFrames, 4);
  assert.equal(report.decomposition.method, 'local-detector');
  assert.deepEqual(scene.objects.map(o => o.id), report.decomposition.surfaces.map(s => s.id));
  assert.ok(scene.objects.every(o => o.physics.fixed && o.source.sha256 === report.decomposition.source.sourceSha256));
  assert.equal(scene.objects.length,3);
  assert.equal(report.segmentationVerified, false);
});

test('the amber mask overlay stays separate and refuses another capture, edited bytes and invalid support', async () => {
  const {readEnvelope} = await import('../../brainsnn-r3f-app/public/world/object-envelope.mjs');
  const load = name => JSON.parse(readFileSync(new URL('examples/semantic-room/' + name + '.json',root)));
  const raw = load('rgb-envelope'), digest = load('rgb-report').sceneSha256;
  const scene = validateScene(load('rgb-objects'));
  const original = JSON.stringify(scene);
  const items = readEnvelope(raw, scene, digest);
  assert.deepEqual(items.map(o => o.id), [first(scene).id]);
  assert.equal(JSON.stringify(scene), original);
  assert.throws(() => readEnvelope(raw, desk, digest), /evidence/);
  assert.throws(() => readEnvelope(raw, scene, 'a'.repeat(64)), /exact original/);
  assert.throws(() => readEnvelope({...raw, hypothesisOnly:false}, scene, digest), /exact original/);
  for (const change of [{parallaxDegrees:4},{anchorCount:2},{triangles:[1,2,9000000]},{vertices:[NaN,2,3]}]) {
    assert.throws(() => readEnvelope({...raw, objects:[{...first(raw), ...change}]}, scene, digest), /evidence/);
  }
});
