import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {demoSceneText} from '../../brainsnn-r3f-app/public/world/project-review.mjs';
import {sceneInventory} from '../../brainsnn-r3f-app/public/world/operational-twin.mjs';
import {scheduleDisplayParts} from '../../brainsnn-r3f-app/public/world/work-schedule-geometry.mjs';

const fixture = JSON.parse(await readFile(new URL('../../brainsnn-r3f-app/public/world/fixtures/work-schedule.scene.json', import.meta.url)));
const marker = (scene, parts = sceneInventory(scene)) => scheduleDisplayParts(scene, parts).find(p => p.kind === 'opening');

test('schedule places the authored doorway in the wall without changing the source or renderer inventory', () => {
  const scene = structuredClone(fixture);
  const original = structuredClone(scene);
  const parts = sceneInventory(scene);
  const copy = structuredClone(parts);
  const target = marker(scene, parts);
  assert.deepEqual(target.centre, [0, 1.05, 0]);
  assert.deepEqual(target.size, [1.2, 2.1, 0.16]);
  assert.equal(target.componentId, scene.openings[0].componentId);
  assert.deepEqual(scene, original);
  assert.deepEqual(parts, copy);
  assert.equal(parts.find(p => p.kind === 'opening').centre, null);
});

test('a rotated host and raised sill yield the compiler-space centre, width and renderer yaw', () => {
  const scene = structuredClone(fixture);
  const wall = scene.walls[0], opening = scene.openings[0];
  wall.size = [8, 4, 0.3];
  wall.centre = [12, 5, -9];
  wall.yaw_degrees = -30;
  Object.assign(opening, {offsetMeters:5, widthMeters:2, heightMeters:2, sillMeters:.75,
    host:{centre:[...wall.centre],size:[...wall.size],yaw_degrees:wall.yaw_degrees}});
  const target = marker(scene);
  assert.ok(Math.abs(target.centre[0] - (12 + Math.sqrt(3))) < 1e-12);
  assert.ok(Math.abs(target.centre[2] + 10) < 1e-12);
  assert.equal(target.centre[1], 4.75);
  assert.deepEqual(target.size, [2, 2, .3]);
  assert.equal(target.yaw, 30);
});

test('ineligible, stale, unknown, and overlapping openings cannot become spatial markers', () => {
  for (const edit of [
    (o) => {o.reviewed = false;}, (o) => {o.kind = 'window-candidate';},
    (o) => {o.hostWall = 'other';}, (o) => {o.hostComponentId = 'other';},
    (o) => {o.host.centre[0]++;}, (o) => {o.host.yaw_degrees = 1;},
    (o) => {o.widthMeters = .049;}, (o) => {o.heightMeters = Infinity;},
    (o) => {o.offsetMeters = 6;}, (o) => {o.sillMeters = -1;},
    (o) => {o.kind = 'door'; o.sillMeters = .01;}, (o, scene) => {scene.units = 'arbitrary';},
    (o, scene) => {scene.openings.push({...o, id:'another'});},
  ]) {
    const scene = structuredClone(fixture);
    const parts = sceneInventory(scene);
    edit(scene.openings[0], scene);
    const before = structuredClone(parts);
    // An incidental bounding box from another tool cannot substitute for a valid host.
    const part = parts.find(p => p.kind === 'opening');
    Object.assign(part, {centre:[0,0,0],size:[1,1,1]});
    const display = scheduleDisplayParts(scene, parts);
    assert.equal(display.find(p => p.kind === 'opening').centre, null);
    assert.deepEqual(display.filter(p => p.kind !== 'opening'), before.filter(p => p.kind !== 'opening'));
  }
});

test('a mismatched inventory cannot move a valid marker onto a different component or wall', () => {
  const edits = [
    (parts) => {parts.find(p => p.kind === 'opening').sourceName = 'different';},
    (parts) => {parts.find(p => p.kind === 'opening').index = 9;},
    (parts) => {parts.find(p => p.kind === 'opening').componentId = 'other';},
    (parts) => {parts.find(p => p.kind === 'wall').centre[2] += 1;},
    (parts) => {parts.find(p => p.kind === 'wall').yaw -= 1;},
  ];
  for (const edit of edits) {
    const scene = structuredClone(fixture), parts = sceneInventory(scene);
    // Inventory vectors are views into scene arrays, so copy them before editing.
    const changed = structuredClone(parts);
    edit(changed);
    assert.equal(marker(scene, changed).centre, null);
  }
});

test('an existing reviewed door from Project Review locates its opening while keeping the original door kind', () => {
  const scene = JSON.parse(demoSceneText());
  const before = structuredClone(scene);
  const target = marker(scene);
  assert.equal(scene.openings[0].kind, 'door');
  assert.equal(target.sourceName, scene.openings[0].id);
  assert.deepEqual(target.centre, [-1.95, 1.05, -2.4]);
  assert.deepEqual(target.size, [.9, 2.1, .16]);
  assert.deepEqual(scene, before);
});
