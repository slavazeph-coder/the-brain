import assert from 'node:assert/strict';
import test from 'node:test';
import { samplePhoneRoom, solvePhoneRoom } from '../../brainsnn-r3f-app/public/world/phone-room.mjs';
import { rehearsalFromPhoneRoom, runSiteRehearsal as run, verifySiteRehearsal as verify,
  sampleSiteRehearsal } from '../../brainsnn-r3f-app/public/world/site-rehearsal.mjs';

const clone = value => JSON.parse(JSON.stringify(value));
const input = samplePhoneRoom(), room = solvePhoneRoom(input);

test('phone handoff retains replayable marks, check results, dimension basis and the translated origin', () => {
  const supplied = clone(input), request = rehearsalFromPhoneRoom(supplied, room);
  supplied.frames[0].marks[0].u += 1;
  assert.deepEqual(request.phoneRoom.input, input, 'The handoff owns its observations');
  assert.equal(request.phoneRoom.reportSha256, room.reportSha256);
  assert.deepEqual(rehearsalFromPhoneRoom(input), request, 'Marked inputs can also be opened directly');
  const report = run(request);
  assert.deepEqual(report.phoneRoom.source, room.source);
  assert.equal(report.phoneRoom.sourceSha256, room.sourceSha256);
  assert.equal(report.phoneRoom.reportSha256, room.reportSha256);
  assert.deepEqual(report.phoneRoom.checks, room.checks);
  assert.deepEqual(report.phoneRoom.dimensions, room.dimensions);
  assert.deepEqual(report.phoneRoom.worldOrigin, {x:-2.5,z:-2.5});
  assert.equal(report.phoneRoom.viewCount, 5);
  const saved = clone({input:request, report});
  assert.equal(verify(saved.report, saved.input).valid, true);
  assert.deepEqual(run(saved.input), report);
});

test('retained room evidence never promotes a generated floor or bypasses route review', () => {
  const request = rehearsalFromPhoneRoom(input, room);
  request.world.mapReviewed = request.world.scaleReviewed = true;
  request.additions.push({id:'delivery',name:'Delivery',x:.2,z:.2,w:.2,d:.2,h:.5});
  const report = run(request);
  assert.equal(report.decision, 'review_required');
  assert.equal(report.world.provenance, 'generated');
  assert.equal(report.world.mapReviewed, false);
  assert.equal(report.world.scaleReviewed, false);
  assert.deepEqual(report.current.route, []);
  assert.equal(report.assets, null);
  assert.equal(report.hardwareCommands, false);
  assert.equal(report.phoneRoom.physicalValidated, false);
  assert.deepEqual(report.phoneRoom.checks, room.checks);
  assert.deepEqual(report.changes.added, ['delivery']);
  assert.throws(() => run({...request,world:{...request.world,provenance:'observed'}}), /differs from its retained phone room/);
});

test('a stale solve, changed map or substituted room cannot inherit the retained source', () => {
  assert.throws(() => rehearsalFromPhoneRoom(input, {...room,physicalValidated:true}), /differs/);
  const original = rehearsalFromPhoneRoom(input, room);
  for (const mutate of [
    r => { r.phoneRoom.reportSha256 = '0'.repeat(64); },
    r => { r.phoneRoom.input.reference.widthM = .61; },
    r => { r.phoneRoom.input.checks[0].distanceM = 5.9; },
    r => { r.world.objects[0].x += .1; },
    r => { r.world.start.x += .1; },
  ]) {
    const request = clone(original);
    mutate(request);
    assert.throws(() => run(request), /differs/);
  }
  const report = run(original);
  report.phoneRoom.checks[0].estimatedM = 10;
  assert.throws(() => verify(report, original), /differs/);
});

test('recorded sources retain file and frame digests without admitting images or extra source fields', () => {
  const recorded = clone(input);
  recorded.source = {kind:'video',sha256:'a'.repeat(64)};
  recorded.frames.forEach((f,i) => { f.pixelsSha256 = String(i+1).repeat(64); });
  const request = rehearsalFromPhoneRoom(recorded), report = run(request);
  assert.equal(report.phoneRoom.source.sha256, recorded.source.sha256);
  assert.deepEqual(request.phoneRoom.input.frames.map(f=>f.pixelsSha256), recorded.frames.map(f=>f.pixelsSha256));
  for (const source of [null, {...request.phoneRoom,physicalValidated:true}, {...request.phoneRoom,pixels:[1,2,3]}])
    assert.throws(() => run({...request,phoneRoom:source}), /phone room source fields/);
  const pixels = clone(recorded);
  pixels.frames[0].rgba = [0,0,0,255];
  assert.throws(() => rehearsalFromPhoneRoom(pixels), /Unexpected frame fields/);
});

test('missing and failed independent checks retain their actual outcomes', () => {
  const missing = {...input,checks:[]};
  assert.deepEqual(run(rehearsalFromPhoneRoom(missing)).phoneRoom.checks, []);
  const failed = clone(input);
  failed.checks[0].distanceM = 5.8;
  const report = run(rehearsalFromPhoneRoom(failed));
  assert.equal(report.phoneRoom.checks[0].withinTolerance, false);
  assert.ok(report.phoneRoom.warnings.some(w=>w.includes('outside tolerance')));
  assert.equal(report.decision, 'review_required');
});

test('the existing request bound includes retained marks', () => {
  const request = rehearsalFromPhoneRoom(input);
  request.phoneRoom.input.name = 'x'.repeat(1048576);
  assert.throws(() => run(request), /up to 1 MiB/);
});

test('older saved rehearsals keep their exact report shape and digest', () => {
  const request = sampleSiteRehearsal(), report = run(request);
  assert.equal(Object.hasOwn(report, 'phoneRoom'), false);
  // Recorded from the unchanged implementation at 2221865f19c94cde631d2450892d10543ffd91f1.
  assert.equal(report.reportSha256, '60463096d15204139c591f5be549ea343ea374aa4a74cd10e58ab9791a3e0946');
  assert.equal(verify(clone(report), clone(request)).valid, true);
});
