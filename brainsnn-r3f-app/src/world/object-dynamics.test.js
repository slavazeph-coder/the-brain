import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import nodeTest from 'node:test';
import {it} from '../test/tinyVitest.js';
import {applyFrame, inspectPlacement} from '../../public/world/object-scene.mjs';
import {livingRoom, robotWorkshop} from '../../public/world/object-examples.mjs';
import {runDynamics} from './object-dynamics.js';

// Run in both the app's test collector and a standalone node --test invocation.
const test = process.env.NODE_TEST_CONTEXT ? nodeTest : it;
const doc = (...objects) => ({
  schema: 'brainsnn.object-scene.v1', title: 'Contact study', units: 'm', frame: 'right-handed-y-up', objects,
});
const cube = (id, position, physics = {}) => ({
  id, name: id, position, rotation: [0, 0, 0, 1], size: [.2, .2, .2],
  geometry: {type: 'box'}, material: {color: '#dd4511', roughness: .5, metalness: 0},
  physics: {fixed: false, mass: 1, friction: .55, restitution: .1, ...physics},
  source: {kind: 'authored', ref: 'Test object'},
});

for (const [build, selectedId] of [[livingRoom, 'vase'], [robotWorkshop, 'part']]) {
  test('Object Studio settles the ' + selectedId + ', then topples it with an off-centre push', () => {
    const scene = build(), original = structuredClone(scene);
    const baseline = runDynamics(scene);
    assert.equal(baseline.report.moved, 0);
    assert.equal(baseline.report.toppled, 0);
    assert.ok(baseline.report.contactPairs >= 5);
    const {frames, report, fps} = runDynamics(scene, {mode: 'push', selectedId});
    assert.equal(frames.length, fps * report.durationSeconds + 1);
    assert.deepEqual(frames[0], scene.objects.map(({id, position, rotation}) => ({id, position, rotation})));
    assert.doesNotThrow(() => applyFrame(scene, frames.at(-1)));
    assert.equal(report.simulationOnly, true);
    assert.equal(report.targetId, selectedId);
    const target = report.objects.find(o => o.id === selectedId);
    assert.equal(target.proxy, 'box'); // Detailed meshes use box proxies.
    assert.ok(target.displacementM > .5 && target.toppled && target.contacts > 1);
    assert.ok(report.firstContacts.some(c => c.a === selectedId && c.b === 'tray'));
    assert.ok(report.contactPairs > baseline.report.contactPairs);
    assert.deepEqual(scene, original);
  });
}

test('Object Studio withdraws a rigid support and the vase lands upright on the table', () => {
  const scene = livingRoom();
  scene.objects.find(o => o.id === 'tray').physics.fixed = true;
  const {report, frames} = runDynamics(scene, {mode: 'pull', selectedId: 'tray'});
  const tray = report.objects.find(o => o.id === 'tray');
  assert.ok(Math.abs(tray.displacementM - report.trial.travelM) < 1e-8);
  assert.equal(report.objects.find(o => o.id === 'vase').toppled, false);
  assert.ok(report.firstContacts.some(c => c.a === 'vase' && c.b === 'table' && c.timeSeconds > .25));
  assert.ok(frames.at(-1).find(o => o.id === 'vase').position[1] < .73);
});

test('A captured TV requires placement review before a trial, and retains its surface and source afterwards', () => {
  const scene = JSON.parse(readFileSync(new URL('../../public/world/examples/semantic-room/objects.json', import.meta.url), 'utf8'));
  const tv = scene.objects.find(o => o.name === 'tv');
  const options = {mode: 'push', selectedId: tv.id};
  assert.throws(() => runDynamics(scene, options), /movable/);
  tv.physics.fixed = false;
  assert.throws(() => runDynamics(scene, options), /overlapping/);
  tv.position[1] = inspectPlacement(scene, tv).y;
  const {frames, report} = runDynamics(scene, options);
  assert.equal(report.moved, 1);
  const final = applyFrame(scene, frames.at(-1)).objects.find(o => o.id === tv.id);
  assert.notDeepEqual(final.position, tv.position);
  assert.deepEqual(final.geometry, tv.geometry);
  assert.deepEqual(final.source, tv.source);
});

test('Ground applies across both signs of Z and counts distinct contacts, including a cylinder manifold', () => {
  const objects = ['box', 'sphere', 'cylinder'].map((type, i) => ({
    ...cube(type, [0, 1, i - 1]), geometry: {type},
  }));
  const {report, frames} = runDynamics(doc(...objects));
  assert.deepEqual(report.objects.map(o => o.proxy), ['box', 'sphere', 'cylinder']);
  assert.equal(report.contactPairs, 3);
  assert.equal(report.moved, 3);
  assert.ok(report.firstContacts.every(c => c.b === null && c.timeSeconds > .35));
  assert.ok(frames.at(-1).every(o => Math.abs(o.position[1] - .1) < .002));
});

test('Zero gravity nudges only the chosen movable, switching from a fixed selection to the first free body', () => {
  const scene = doc(cube('fixed', [-2, 1, 0], {fixed: true}), cube('float', [0, 1, 0]), cube('still', [2, 1, 0]));
  const {report, frames} = runDynamics(scene, {mode: 'zero', selectedId: 'fixed'});
  assert.equal(report.targetId, 'float');
  assert.equal(report.contactPairs, 0);
  assert.equal(report.moved, 1);
  assert.ok(Math.abs(frames.at(-1)[1].position[1] - 2.35) < 1e-8);
  assert.deepEqual(frames.at(-1)[2].position, [2, 1, 0]);
});

test('A quake is reproducible and leaves the fixed support stationary', () => {
  const base = {...cube('base', [0, .1, 0], {fixed: true}), size: [5, .2, 5]};
  const scene = doc(base, cube('stack', [0, .3, 0], {friction: .05}));
  const options = {mode: 'quake'};
  const first = runDynamics(scene, options);
  assert.deepEqual(runDynamics(scene, options), first);
  assert.ok(first.frames.every(frame => frame[0].position[1] === .1));
  assert.ok(first.frames.some(frame => Math.abs(frame[1].position[0]) > .025));
});

test('Changing friction, mass and bounce changes rigid-body motion', () => {
  function slide(physics) {
    const tile = {...cube('tile', [0, .05, 0], physics), size: [.8, .1, .8]};
    return runDynamics(doc(tile), {mode: 'push', selectedId: 'tile'}).report.objects[0].displacementM;
  }
  const travel = slide({friction: .4});
  assert.ok(slide({friction: .8}) < travel && travel < slide({friction: .1}));
  assert.ok(slide({mass: 3, friction: .4}) < travel);
  function bounce(restitution) {
    const ball = {...cube('ball', [0, 1, 0], {restitution}), geometry: {type: 'sphere'}};
    const {frames} = runDynamics(doc(ball));
    return Math.max(...frames.slice(15).map(frame => frame[0].position[1]));
  }
  assert.ok(bounce(1) > bounce(0) + .03);
});

test('Unusable inputs, excess contacts, and invalid selections fail before a replay can be adopted', () => {
  const free = cube('free', [0, .1, 0]);
  const fixed = cube('wall', [1, .1, 0], {fixed: true});
  const scene = doc(free, fixed);
  assert.throws(() => runDynamics(scene, {mode: 'unknown'}), /supported/);
  assert.throws(() => runDynamics(scene, {mode: 'push', selectedId: 'wall'}), /movable/);
  assert.throws(() => runDynamics(scene, {mode: 'pull', selectedId: 'removed'}), /Select/);
  assert.throws(() => runDynamics(scene, {mode: 'pull', selectedId: 'free'}), /movable/);
  assert.throws(() => runDynamics(scene, {strength: NaN}), /strength/);
  assert.throws(() => runDynamics(doc({...free, position: [0, 0, 0]})), /below the floor/);
  assert.throws(() => runDynamics(doc({...free, rotation: [0, 0, 0, 0]})), /quaternion/);
  assert.throws(() => runDynamics(doc(free, {...fixed, position: [.15, .1, 0]})), /overlapping/);
  const pile = Array.from({length: 160}, (_, n) => cube('box-' + n, [0, 1, 0]));
  assert.throws(() => runDynamics(doc(...pile)), /Too many overlapping/);
  // A rejected world must not poison the next replay.
  assert.equal(runDynamics(scene).report.moved, 0);
});

test('The workshop mechanism maintains both links and moves the coupling through pad contact', () => {
  const scene = robotWorkshop();
  const {frames, report, fps} = runDynamics(scene, {mode: 'robot', selectedId: 'part'});
  const pose = (frame, id) => frame.find(o => o.id === id);
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-8);
  const hit = report.firstContacts.find(c => c.a === 'part' && c.b === 'pad--1');
  assert.ok(report.simulationOnly && report.trial.contact && report.targetId === 'part');
  assert.ok(hit.timeSeconds > .8 && hit.timeSeconds < 1.7);
  assert.equal(report.trial.firstContactSeconds, hit.timeSeconds);
  const x = frame => pose(frame, 'part').position[0];
  assert.ok(Math.abs(x(frames[Math.floor(hit.timeSeconds * fps)]) - x(frames[0])) < .002);
  assert.ok(x(frames.at(-1)) - x(frames[0]) > .18);
  assert.ok(report.trial.displacementM < report.trial.strokeM);
  assert.equal(report.trial.displacementM, report.objects.find(o => o.id === 'part').displacementM);
  for (const frame of frames) {
    for (const [link, start, end] of [['upper-arm', 'shoulder', 'elbow'], ['forearm', 'elbow', 'wrist']]) {
      const beam = pose(frame, link), [,,z,w] = beam.rotation;
      const length = pose(scene.objects, link).size[1];
      const a = pose(frame, start).position, b = pose(frame, end).position;
      near(beam.position[0], (a[0] + b[0]) / 2);
      near(beam.position[1], (a[1] + b[1]) / 2);
      near(b[0] - a[0], -2 * z * w * length);
      near(b[1] - a[1], (1 - 2 * z * z) * length);
    }
  }
  for (const id of ['wrist', 'elbow', 'pad--1', 'pad-1']) {
    pose(frames[0], id).position.forEach((p, i) => near(p, pose(frames.at(-1), id).position[i]));
  }
});

test('The arm trial rejects altered geometry, imported namesakes and other targets', () => {
  const options = {mode: 'robot', selectedId: 'part'};
  for (const edit of [
    part => { part.position[0] += .005; },
    part => { part.source = {kind: 'import', ref: 'Copy', sha256: '0'.repeat(64)}; },
    part => { part.geometry.vertices[0] -= .001; },
    part => { part.physics.mass *= 2; },
  ]) {
    const scene = robotWorkshop();
    edit(scene.objects.find(o => o.id === 'part'));
    assert.throws(() => runDynamics(scene, options), /original Robot workshop/);
  }
  assert.throws(() => runDynamics(livingRoom(), options), /original Robot workshop/);
  assert.throws(() => runDynamics(robotWorkshop(), {...options, selectedId: 'tray'}), /select the coupling/);
});
