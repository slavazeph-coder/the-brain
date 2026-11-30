import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {normalizeWorld, routeWorld, sampleWorld} from '../../brainsnn-r3f-app/public/world/core.mjs';
import {sceneBinding} from '../../brainsnn-r3f-app/public/world/operational-twin.mjs';
import {compareBayRoutes, reviewedMapSha256, verifyBaySighting} from '../../brainsnn-r3f-app/public/world/site-camera-route.mjs';

const base = new URL('../../brainsnn-r3f-app/public/world/fixtures/', import.meta.url);
const read = name => readFile(new URL(name, base), 'utf8');
const [observations, zoneText, sceneText] = await Promise.all([
  read('site-camera-example.json'), read('site-camera-zone.json'), read('work-schedule.scene.json'),
]);
const evidence = JSON.parse(observations);
const zone = JSON.parse(zoneText);
const hash = text => createHash('sha256').update(text).digest('hex');
const seal = value => {
  const {receiptSha256, ...body} = value;
  return {...body, receiptSha256:hash(JSON.stringify(body))};
};
const frame = evidence.frames[0];
const receipt = seal({schema:'brainsnn.site-camera-review.v1', decision:'confirmed', reviewer:'Example planner',
  reviewedAtUtc:'2026-12-01T09:05:00.000Z', activityId:'delivery', activityName:'Deliver the pump',
  sceneBinding:sceneBinding(JSON.parse(sceneText), hash(sceneText)), cameraId:evidence.cameraId, viewId:evidence.viewId,
  visitId:evidence.visitId, source:evidence.source, sampling:evidence.sampling, model:evidence.model, frame, zone,
  candidate:{status:'occupied-candidate', matches:frame.detections}, scheduleSha256:hash('test baseline')});
const world = normalizeWorld({schema:'brainsnn.world.v1', name:'Paired routes', width:12, depth:8, start:{x:1,z:4},
  provenance:'authored', scaleReviewed:true, mapReviewed:true, objects:[]});
const goal = {x:11,z:4}, robot = {width:.58,depth:.68,speed:.3,margin:.1};
const expectedMapSha256 = await reviewedMapSha256(world);
const defaults = {world, expectedMapSha256, receipt, robot, goal, footprint:{x:5,z:3,w:1,d:2}};

test('retained source, member detections and registration are rechecked after the receipt checksum', async () => {
  assert.deepEqual(await verifyBaySighting(receipt), receipt);
  assert(Object.isFrozen((await verifyBaySighting(receipt)).frame.image));
  await assert.rejects(verifyBaySighting({...receipt, reviewer:'Swapped'}), /checksum/);
  await assert.rejects(verifyBaySighting(seal({...receipt, decision:'dismissed'})), /confirmed/);
  await assert.rejects(verifyBaySighting(seal({...receipt, candidate:{status:'unknown', matches:[]}})), /occupied candidate/);
  await assert.rejects(verifyBaySighting(seal({...receipt, frame:evidence.frames[1]})), /occupied candidate/);
  await assert.rejects(verifyBaySighting(seal({...receipt, candidate:{status:'occupied-candidate', matches:[]}})), /occupied candidate/);
  await assert.rejects(verifyBaySighting(seal({...receipt, frame:{...frame, image:{...frame.image, sha256:'0'.repeat(64)}}})), /SHA-256/);
  await assert.rejects(verifyBaySighting(seal({...receipt, zone:{...zone, cameraId:'moved-view'}})), /camera|view/i);
  await assert.rejects(verifyBaySighting(seal({...receipt, sceneBinding:{...receipt.sceneBinding, units:'ft'}})), /binding/);
  await assert.rejects(verifyBaySighting(seal({...receipt, scheduleSha256:['a'.repeat(64)]})), /receipt/);
  await assert.rejects(verifyBaySighting(seal({...receipt, reviewerAuthenticated:true})), /receipt/);
});

test('same start, robot and goal detour around an operator rectangle without changing the reviewed map', async () => {
  const beforeMap = JSON.stringify(world);
  const report = await compareBayRoutes(defaults);
  assert.equal(report.outcome, 'detour');
  assert.equal(report.mapSha256, hash(JSON.stringify(normalizeWorld(world))));
  assert.equal(report.sourceReviewSha256, receipt.receiptSha256);
  assert.equal(report.frameSha256, frame.image.sha256);
  assert.deepEqual(report.before.route, routeWorld(world, robot, goal).route);
  assert.notDeepEqual(report.after.route, report.before.route);
  assert(report.distanceDeltaM > 0);
  assert.deepEqual(report.start, world.start);
  assert.deepEqual(report.goal, goal);
  assert.deepEqual(report.robot, robot);
  assert.deepEqual(report.footprint, defaults.footprint);
  assert.equal(report.sightingSourceKind, 'authored');
  assert.equal(report.reviewerAuthenticated, false);
  assert.equal(report.physicalValidation, false);
  assert.equal(report.robotDispatched, false);
  assert.equal(JSON.stringify(world), beforeMap);
  const {reportSha256, ...body} = report;
  assert.equal(reportSha256, hash(JSON.stringify(body)));
  assert.deepEqual(report, await compareBayRoutes(defaults));
});

test('a confirmed box-center review is reclassified under its frozen anchor when a route is compared', async () => {
  // Only the center of the authored truck is inside this slot. Bottom center is below its lower edge.
  const narrow = {...zone, polygon:[[.3,.43],[.49,.43],[.49,.6],[.3,.6]]};
  const centered = seal({...receipt, zone:{...narrow, schema:'brainsnn.site-camera-zone.v2', anchor:'box-center'}});
  assert.equal((await verifyBaySighting(centered)).zone.anchor,'box-center');
  const result = await compareBayRoutes({...defaults, receipt:centered});
  assert.equal(result.sourceReviewSha256,centered.receiptSha256);
  assert.notEqual(result.sourceReviewSha256,receipt.receiptSha256);
  assert.equal(result.outcome,'detour');
  await assert.rejects(verifyBaySighting(seal({...centered, zone:narrow})), /occupied candidate/);
  await assert.rejects(verifyBaySighting({...centered, zone:narrow}), /checksum/);
});

test('an operator no-go divides the map; moving it away leaves the original trajectory intact', async () => {
  const blocked = await compareBayRoutes({...defaults, footprint:{x:5,z:0,w:1,d:8}});
  assert.equal(blocked.outcome, 'blocked'); assert.equal(blocked.before.status, 'routed');
  assert.equal(blocked.after.status, 'unreachable'); assert.deepEqual(blocked.after.route, []);
  assert.equal(blocked.after.distanceM, null); assert.equal(blocked.distanceDeltaM, null);
  assert.match(blocked.after.reason, /cut off/);
  const unaffected = await compareBayRoutes({...defaults, footprint:{x:5,z:0,w:1,d:.5}});
  assert.equal(unaffected.outcome, 'unaffected');
  assert.deepEqual(unaffected.before.route, unaffected.after.route); assert.equal(unaffected.distanceDeltaM, 0);
  assert.notEqual(blocked.reportSha256, unaffected.reportSha256);
  const sample = sampleWorld();
  const studio = await compareBayRoutes({...defaults, world:sample, expectedMapSha256:await reviewedMapSha256(sample),
    goal:{x:16,z:1}, footprint:{x:5,z:0,w:1,d:13}});
  assert.equal(studio.outcome, 'blocked');
});

test('an independently blocked baseline stays a failed baseline, even when both planner errors are identical', async () => {
  const separated = {...world, objects:[{id:'original', x:4,z:0,w:1,d:8}]};
  const result = await compareBayRoutes({...defaults, world:separated, expectedMapSha256:await reviewedMapSha256(separated)});
  assert.equal(result.outcome, 'baseline-unreachable');
  assert.deepEqual(result.before, result.after);
  assert.equal(result.distanceDeltaM, null);
});

test('an alternate route of equal length is still a detour', async () => {
  const map = {...world, start:{x:1,z:2}};
  const result = await compareBayRoutes({...defaults, world:map, expectedMapSha256:await reviewedMapSha256(map),
    goal:{x:11,z:6}, footprint:{x:4,z:2,w:.5,d:.3}});
  assert.equal(result.outcome, 'detour'); assert.equal(result.distanceDeltaM, 0);
  assert.notDeepEqual(result.before.route, result.after.route);
});

test('a captured-format fixture retains its declared provenance but its locally entered reviewer remains unauthenticated', async () => {
  // This is a contract fixture with authored pixels, not a field evaluation of the model.
  const source = {...receipt.source, kind:'video', name:'contract-test.mp4'};
  const model = {id:'MirilAI/WALDO41-YOLOv26', variant:'S', revision:'75add1ffe4cdb55e7519eccb5c58cf6e1ae44bb3',
    sha256:'03026e4b13f90cc2bac6d6d6ff422f921c67d78b6bb67ae00c32723d97de7aaf', provider:'CPUExecutionProvider', minScore:.05};
  const listed = seal({...receipt, source, model, zone:{...zone, referenceSourceKind:'capture'}, reviewer:'Local reviewer'});
  const result = await compareBayRoutes({...defaults, receipt:listed});
  assert.equal(result.sightingSourceKind, 'video'); assert.equal(result.reviewerAuthenticated, false);
  assert.equal(result.physicalValidation, false); assert.equal(result.reviewer, 'Local reviewer');
  await assert.rejects(verifyBaySighting(seal({...listed, model:{...model, sha256:'e'.repeat(64)}})), /model/);
});

test('registration cannot be reused after map, start, review gate or metric footprint inputs change incorrectly', async () => {
  for (const changed of [{...world, start:{x:2,z:4}}, {...world, objects:[{id:'crate',x:4,z:1,w:1,d:1}]}]) {
    await assert.rejects(compareBayRoutes({...defaults, world:changed}), /map changed/);
  }
  for (const changed of [{...world, mapReviewed:false}, {...world, scaleReviewed:false}, {...world, provenance:'generated'}]) {
    await assert.rejects(reviewedMapSha256(changed));
    await assert.rejects(compareBayRoutes({...defaults, world:changed}));
  }
  for (const rect of [{x:-1,z:0,w:1,d:1}, {x:11,z:0,w:2,d:1}, {x:0,z:0,w:0,d:3}, {x:2,z:2,w:1,d:1,units:'px'}]) {
    await assert.rejects(compareBayRoutes({...defaults, footprint:rect}), /footprint/i);
  }
  await assert.rejects(compareBayRoutes({...defaults, goal:{x:20,z:1}}), /Goal/);
  await assert.rejects(compareBayRoutes({...defaults, robot:{...robot, speed:NaN}}), /Robot speed/);
});

test('decimal rectangle touching either map edge matches the map planner tolerance', async () => {
  const map = {...world, width:1, depth:1, start:{x:.25,z:.25}};
  const args = {...defaults, world:map, expectedMapSha256:await reviewedMapSha256(map),
    robot:{width:.1,depth:.1,margin:0,speed:.1}, goal:{x:.75,z:.75}};
  const footprint = {x:.2,z:.2,w:.8,d:.8};
  const result = await compareBayRoutes({...args, footprint});
  assert.deepEqual(result.footprint, footprint);
  assert.equal(result.outcome, 'blocked');
  await assert.rejects(compareBayRoutes({...args, footprint:{...footprint, x:.200001}}), /Footprint X/);
  await assert.rejects(compareBayRoutes({...args, footprint:{...footprint, z:.200001}}), /Footprint Z/);
});
