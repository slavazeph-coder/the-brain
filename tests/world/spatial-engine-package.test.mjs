import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { runSpatialEngine, sampleSpatialEngineRequest } from '../../brainsnn-r3f-app/public/world/spatial-engine.mjs';
import { runOperationsCrew } from '../../brainsnn-r3f-app/public/world/operations-crew.mjs';
import * as rehearsal from '../../brainsnn-r3f-app/public/world/site-rehearsal.mjs';
import * as assets from '../../brainsnn-r3f-app/public/world/site-assets.mjs';
import * as sensors from '../../brainsnn-r3f-app/public/world/site-sensors.mjs';
import * as processNetwork from '../../brainsnn-r3f-app/public/world/process-network.mjs';
import * as phoneRoom from '../../brainsnn-r3f-app/public/world/phone-room.mjs';
import * as phonePose from '../../brainsnn-r3f-app/public/world/phone-room-pose.mjs';
import * as phoneTracks from '../../brainsnn-r3f-app/public/world/phone-room-tracks.mjs';
import * as phoneBlender from '../../brainsnn-r3f-app/public/world/phone-room-blender.mjs';
import * as phoneStudio from '../../brainsnn-r3f-app/public/world/phone-room-studio.mjs';

const app = fileURLToPath(new URL('../../brainsnn-r3f-app/', import.meta.url));
const require = createRequire(new URL('../../brainsnn-r3f-app/package.json', import.meta.url));
const { unzipSync } = require('fflate');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function checkPhoneRoom(directory, kit, call) {
  const read = name => JSON.parse(readFileSync(join(directory, name), 'utf8'));
  const write = (name, data) => writeFileSync(join(directory, name), JSON.stringify(data));
  const run = (...args) => {
    const result = call(...args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  assert.equal(kit.samplePhoneVideo, undefined, 'video decoding stays in the browser');
  run('sample-phone', 'marks.json');
  const input = read('marks.json');
  assert.deepEqual(input, phoneRoom.samplePhoneRoom());
  const solvedSource = phoneRoom.solvePhoneRoom(input);
  assert.deepEqual(kit.solvePhoneRoom(input), solvedSource);
  const report = JSON.parse(JSON.stringify(solvedSource)); // JSON normalizes signed zero in camera matrices.
  const solved = JSON.parse(run('solve-phone', 'marks.json', 'room.json'));
  assert.equal(solved.reportSha256, report.reportSha256);
  assert.deepEqual(read('room.json'), { input, report });
  assert.equal(report.hardwareCommands, false);
  assert.equal(report.paidModelCalls, 0);
  assert.equal(report.world.mapReviewed, false);
  assert.equal(report.world.scaleReviewed, false);
  assert.equal(JSON.parse(run('verify-phone', 'room.json')).recomputed, true);
  assert.deepEqual(JSON.parse(run('verify-phone', 'room.json', 'marks.json')), phoneRoom.verifyPhoneRoom(report, input));
  run('export-phone', 'room.json', 'room');
  assert.deepEqual(readdirSync(join(directory, 'room')).sort(), ['input.json', 'receipt.json', 'room.py', 'scene.json', 'world.json']);
  assert.deepEqual(read('room/input.json'), input);
  assert.deepEqual(read('room/receipt.json'), report);
  assert.deepEqual(read('room/world.json'), report.world);
  assert.deepEqual(read('room/scene.json'), JSON.parse(JSON.stringify(phoneStudio.exportPhoneRoomScene(report))));
  assert.equal(readFileSync(join(directory, 'room/room.py'), 'utf8'), phoneBlender.exportPhoneRoomBlender(report));
  const example = spawnSync(process.execPath, ['example.mjs'], { cwd: directory, encoding: 'utf8', timeout: 15000 });
  assert.equal(example.status, 0, example.stderr);
  assert.equal(JSON.parse(example.stdout).phoneRoom.areaM2, report.areaM2);

  assert.notEqual(call('solve-phone', 'marks.json', 'room.json').status, 0, 'existing bundle');
  assert.notEqual(call('export-phone', 'room.json', 'room').status, 0, 'existing directory');
  write('wrong-marks.json', { ...input, name: 'Another room' });
  assert.notEqual(call('verify-phone', 'room.json', 'wrong-marks.json').status, 0, 'wrong original');
  write('invalid.json', { ...input, schema: 'wrong' });
  assert.notEqual(call('solve-phone', 'invalid.json', 'bad-room.json').status, 0);
  write('large.json', { ...input, name: 'é'.repeat(524288) });
  assert.match(call('solve-phone', 'large.json', 'bad-room.json').stderr, /1048576 bytes/);
  assert.equal(existsSync(join(directory, 'bad-room.json')), false);
  write('extra.json', { input, report, script: 'untrusted' });
  assert.notEqual(call('export-phone', 'extra.json', 'unsafe').status, 0, 'unexpected bundle key');
  const { reportSha256, ...body } = report;
  assert.equal(kit.spatialEngineHash(body), reportSha256);
  body.areaM2 += 0.2;
  write('forged.json', { input, report: { ...body, reportSha256: kit.spatialEngineHash(body) } });
  assert.notEqual(call('verify-phone', 'forged.json').status, 0, 'replay detects rehashed edits');
  assert.notEqual(call('export-phone', 'forged.json', 'unsafe').status, 0);
  assert.equal(existsSync(join(directory, 'unsafe')), false, 'failed verification creates no directory');
}

test('the downloadable engine SDK runs the same code offline and verifies every packaged file', async () => {
  const build = spawnSync(process.execPath, ['scripts/build-spatial-engine-sdk.mjs'], { cwd: app, encoding: 'utf8', timeout: 30000 });
  assert.equal(build.status, 0, build.stderr);
  const files = unzipSync(readFileSync(join(app, 'public/world/BrainSNN-Engine-SDK.zip')));
  const manifest = JSON.parse(new TextDecoder().decode(files['manifest.json']));
  assert.equal(manifest.version, '1.4.0');
  assert.equal(JSON.parse(new TextDecoder().decode(files['package.json'])).version, manifest.version);
  assert.deepEqual(Object.keys(files).sort(), [...manifest.files.map(file => file.name), 'manifest.json'].sort());
  for (const file of manifest.files) { assert.equal(files[file.name].length, file.bytes); assert.equal(sha(files[file.name]), file.sha256); }
  const directory = mkdtempSync(join(tmpdir(), 'brainsnn-engine-kit-'));
  try {
    for (const [name, bytes] of Object.entries(files)) { assert.match(name, /^[A-Za-z][A-Za-z.-]+$/); writeFileSync(join(directory, name), bytes); }
    const kit = await import(pathToFileURL(join(directory, 'index.mjs')));
    for(const name of ['createSiteCaptureStream','createSiteStereoSequence','prepareSiteCampaignProject','reconstructSiteCapture','simulateSiteLoad','prepareSiteRobot','compareSiteRobotTelemetry'])assert.equal(typeof kit[name],'function',name);
    const request = sampleSpatialEngineRequest(), expected = runSpatialEngine(request), result = kit.runSpatialEngine(request);
    assert.deepEqual(result, expected, 'packaged and browser/headless source produce identical receipts');
    assert.equal(kit.verifySpatialEngineReceipt(result, { request }).valid, true);
    assert.equal(typeof kit.createProjectsClient, 'function');
    const call = (...args) => spawnSync(process.execPath, ['cli.mjs', ...args], { cwd: directory, encoding: 'utf8', timeout: 15000 });
    assert.equal(call('sample-campaign','dispatch.json').status,0);
    assert.equal(call('run','dispatch.json','dispatch-run.json').status,0);
    assert.equal(call('verify','dispatch-run.json','dispatch.json').status,0);
    assert.equal(call('export','dispatch-run.json','matrix').status,0);
    assert.match(readFileSync(join(directory,'matrix/dispatch.csv'),'utf8'),/detour/);
    assert.equal(call('sample', 'request.json').status, 0);
    assert.equal(call('run', 'request.json', 'result.json').status, 0);
    assert.equal(call('verify', 'result.json', 'request.json').status, 0);
    assert.equal(call('export', 'result.json', 'artifacts').status, 0);
    assert.equal(readFileSync(join(directory, 'artifacts/world.json'), 'utf8'), expected.artifacts.find(file => file.name === 'world.json').content);
    assert.notEqual(call('run', 'request.json', 'result.json').status, 0, 'existing output is never overwritten');
    assert.notEqual(call('export', 'result.json', 'artifacts').status, 0, 'an existing output directory is never reused');
    assert.equal(call('sample-operations', 'operations-request.json').status, 0);
    const operationRequest = JSON.parse(readFileSync(join(directory, 'operations-request.json'), 'utf8'));
    const operationResult = kit.runEngine(operationRequest);
    assert.deepEqual(operationResult, runOperationsCrew(operationRequest), 'packaged and source crew produce identical results');
    assert.equal(operationResult.schema, 'brainsnn.operations-crew.receipt.v1');
    assert.equal(operationResult.tasks.length, 30);
    assert.equal(kit.verifyEngineReceipt(operationResult, { request: operationRequest }).valid, true);
    assert.equal(call('run', 'operations-request.json', 'operations-result.json').status, 0);
    assert.deepEqual(JSON.parse(readFileSync(join(directory, 'operations-result.json'), 'utf8')), operationResult);
    assert.equal(call('verify', 'operations-result.json', 'operations-request.json').status, 0);
    assert.equal(call('export', 'operations-result.json', 'operations-artifacts').status, 0);
    for (const file of operationResult.artifacts) assert.equal(readFileSync(join(directory, 'operations-artifacts', file.name), 'utf8'), file.content);
    for (const module of [rehearsal, assets, sensors, processNetwork, phoneRoom, phonePose, phoneTracks, phoneBlender, phoneStudio]) {
      for (const [name, value] of Object.entries(module)) assert.equal(typeof kit[name], typeof value, 'SDK export ' + name);
    }
    checkPhoneRoom(directory, kit, call);
    assert.equal(call('sample-site', 'site.json').status, 0);
    const site = JSON.parse(readFileSync(join(directory, 'site.json'), 'utf8'));
    assert.deepEqual(site, rehearsal.sampleSiteRehearsal());
    assert.deepEqual(kit.runSiteRehearsal(site), rehearsal.runSiteRehearsal(site));
    assert.equal(kit.exportSiteMJCF(site.world, site.attributes), assets.exportSiteMJCF(site.world, site.attributes));
    const changed = structuredClone(site);
    changed.additions.push({id:'temporary',kind:'obstacle',x:6,z:7.5,w:1,d:2,h:1});
    writeFileSync(join(directory, 'changed.json'), JSON.stringify(changed));
    const run = call('rehearse', 'changed.json', 'bundle.json');
    assert.equal(run.status, 0, run.stderr);
    assert.equal(JSON.parse(run.stdout).decision, 'reroute');
    const bundle = JSON.parse(readFileSync(join(directory, 'bundle.json'), 'utf8'));
    assert.deepEqual(bundle, {input: changed, report: rehearsal.runSiteRehearsal(changed)});
    assert.equal(kit.verifySiteRehearsal(bundle.report, bundle.input).valid, true);
    assert.equal(call('verify-site', 'bundle.json').status, 0);
    const replay = call('verify-site', 'bundle.json', 'changed.json');
    assert.equal(replay.status, 0, replay.stderr);
    assert.deepEqual(JSON.parse(replay.stdout), rehearsal.verifySiteRehearsal(bundle.report, changed));
    assert.notEqual(call('verify-site', 'bundle.json', 'site.json').status, 0, 'wrong original source');
    assert.notEqual(call('rehearse', 'site.json', 'bundle.json').status, 0, 'existing bundle stays intact');
    assert.notEqual(call('verify-site', 'result.json').status, 0, 'wrong document type');
    assert.notEqual(call('rehearse', 'request.json', 'wrong.json').status, 0, 'wrong input schema');
    bundle.report.deltaM += 1;
    writeFileSync(join(directory, 'altered-site.json'), JSON.stringify(bundle));
    assert.notEqual(call('verify-site', 'altered-site.json').status, 0, 'route changes invalidate replay');
    const damaged = JSON.parse(readFileSync(join(directory, 'result.json'), 'utf8')); damaged.artifacts[0].content += 'tampered';
    writeFileSync(join(directory, 'damaged.json'), JSON.stringify(damaged));
    assert.notEqual(call('verify', 'damaged.json', 'request.json').status, 0);
    assert.notEqual(call('export', 'damaged.json', 'refused-export').status, 0);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
