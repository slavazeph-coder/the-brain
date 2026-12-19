import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { sampleOperationsCrewRequest, runOperationsCrew, verifyOperationsCrewReceipt } from '../../brainsnn-r3f-app/public/world/operations-crew.mjs';
import { spatialEngineHash, spatialEngineCanonical } from '../../brainsnn-r3f-app/public/world/spatial-engine.mjs';
import { bindSpace } from '../../brainsnn-r3f-app/public/world/operations-review.mjs';
import { sampleWorld } from '../../brainsnn-r3f-app/public/world/core.mjs';

const CLI = fileURLToPath(new URL('../../scripts/world-operations.mjs', import.meta.url));
const MIB = 1024 * 1024;
const run = (action, input = '') => spawnSync(process.execPath, [CLI, action], {
  input, encoding: 'utf8', timeout: 30000, maxBuffer: 8 * MIB,
});
const success = result => {
  assert.equal(result.status, 0, `${result.error?.message ?? ''}\n${result.stderr}`);
  assert.equal(result.stderr, '');
  return JSON.parse(result.stdout);
};

test('the actual crew CLI preserves an owner character split after its first UTF-8 byte', { timeout: 20000 }, async () => {
  const request = sampleOperationsCrewRequest(); request.input.owner.name = '本';
  request.acquisition.source.sha256 = spatialEngineHash(request.input);
  const input = Buffer.from(JSON.stringify({ request }));
  const split = input.indexOf(Buffer.from('本')) + 1;
  assert.ok(split > 0); assert.equal(input[split - 1], 0xe6);
  const child = spawn(process.execPath, [CLI, 'crew'], { stdio: ['pipe', 'pipe', 'pipe'], timeout: 15000 });
  const output = [], errors = [];
  child.stdout.on('data', chunk => output.push(chunk)); child.stderr.on('data', chunk => errors.push(chunk));
  child.stdin.on('error', () => { /* A rejected request may close stdin; inspect the process result. */ });
  const exited = new Promise((resolve, reject) => { child.once('error', reject); child.once('close', (code, signal) => resolve({ code, signal })); });
  try {
    await new Promise((resolve, reject) => child.stdin.write(input.subarray(0, split), error => error ? reject(error) : resolve()));
    // Keep the incomplete character in its own stdin read while the real CLI
    // starts and drains the first write. No parser or engine is replaced.
    await delay(350);
    child.stdin.end(input.subarray(split));
    const result = await exited;
    assert.equal(result.code, 0, Buffer.concat(errors).toString('utf8'));
    const receipt = JSON.parse(Buffer.concat(output).toString('utf8'));
    assert.equal(receipt.request.input.owner.name, '本');
    assert.equal(receipt.requestSha256, spatialEngineHash(request));
    assert.equal(verifyOperationsCrewReceipt(receipt, { request }).valid, true);
  } finally { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }
});

function largeValidEnvelope() {
  const request = sampleOperationsCrewRequest();
  request.input.candidates = [request.input.candidates[1]]; request.input.seeds = [11];
  const world = sampleWorld(); world.width = 80; world.depth = 80;
  world.objects = Array.from({ length: 128 }, (_, index) => ({ id: `o${index}-` + '本'.repeat(150), name: '測'.repeat(160),
    note: '観'.repeat(160), x: 60, z: 60, w: .1, d: .1, h: 1, kind: 'obstacle' }));
  world.geometrySource = { kind: 'authored', name: '本'.repeat(160), warnings: Array.from({ length: 16 }, () => '本'.repeat(160)) };
  const retain = scenario => {
    scenario.demand.jobs = 8;
    scenario.parameterSources = Object.fromEntries(Array.from({ length: 50 }, (_, index) =>
      ['assumption.' + index, { kind: 'assumed', unit: 's', reference: '本'.repeat(200) }]));
    return bindSpace(scenario, world);
  };
  request.input.baseline = retain(request.input.baseline); request.input.candidates = request.input.candidates.map(retain);
  request.acquisition.source.sha256 = spatialEngineHash(request.input);
  const receipt = runOperationsCrew(request);
  assert.ok(Buffer.byteLength(spatialEngineCanonical(request)) <= MIB);
  assert.ok(Buffer.byteLength(spatialEngineCanonical(receipt)) <= 4 * MIB);
  return { receipt, request };
}

test('crew-verify accepts an actual source-bound receipt/request envelope above two MiB', { timeout: 30000 }, () => {
  const envelope = largeValidEnvelope(), input = Buffer.from(JSON.stringify(envelope));
  assert.ok(input.length > 2 * MIB, `Expected a real large envelope, got ${input.length} bytes.`);
  assert.ok(input.length < 6 * MIB);
  const verified = success(run('crew-verify', input));
  assert.equal(verified.valid, true);
  assert.equal(verified.receiptId, envelope.receipt.receiptId);
  assert.equal(verified.requestSha256, spatialEngineHash(envelope.request));
  assert.equal(verified.recomputed, false);
  assert.equal(verified.authenticatesAuthor, false);
});

test('legacy commands retain the exact two MiB byte limit, including multibyte input', () => {
  const exact = Buffer.concat([Buffer.from('{}'), Buffer.alloc(2 * MIB - 2, 0x20)]);
  assert.equal(success(run('example', exact)).schema, 'brainsnn.operations-scenario/v1');
  for (const input of [Buffer.concat([exact, Buffer.from(' ')]), Buffer.from(JSON.stringify({ note: '本'.repeat(700000) }))]) {
    assert.ok(input.length > 2 * MIB);
    const result = run('example', input);
    assert.equal(result.status, 1); assert.equal(result.stdout, ''); assert.match(result.stderr, /Input exceeds 2 MiB/);
  }
});

test('crew-verify enforces six MiB on bytes and retains core field limits', () => {
  const excess = run('crew-verify', Buffer.alloc(6 * MIB + 1, 0x20));
  assert.equal(excess.status, 1); assert.equal(excess.stdout, ''); assert.match(excess.stderr, /Input exceeds 6 MiB/);
  const receipt = runOperationsCrew(sampleOperationsCrewRequest());
  receipt.padding = 'x'.repeat(4 * MIB);
  const input = Buffer.from(JSON.stringify({ receipt }));
  assert.ok(input.length < 6 * MIB);
  const oversizedField = run('crew-verify', input);
  assert.equal(oversizedField.status, 1); assert.equal(oversizedField.stdout, '');
  assert.match(oversizedField.stderr, /budget|4 MiB/);
});

test('malformed and incomplete UTF-8 fail explicitly before JSON/tool execution', () => {
  const values = [
    Buffer.concat([Buffer.from('{"note":"'), Buffer.from([0xe6, 0x28, 0xa1]), Buffer.from('"}')]),
    Buffer.concat([Buffer.from('{}'), Buffer.from([0xe6])]),
  ];
  for (const input of values) {
    const result = run('example', input);
    assert.equal(result.status, 1); assert.equal(result.stdout, ''); assert.match(result.stderr, /valid UTF-8/);
  }
  const malformedJson = run('example', '{"kind":');
  assert.equal(malformedJson.status, 1); assert.match(malformedJson.stderr, /valid JSON/);
});

test('CLI help explains envelopes, encodings and retained per-field limits', () => {
  const result = run('--help');
  assert.equal(result.status, 0); assert.equal(result.stderr, '');
  assert.match(result.stdout, /UTF-8/); assert.match(result.stdout, /6 MiB for crew-verify/);
  assert.match(result.stdout, /1 MiB per crew request and 4 MiB per receipt/);
  const invalid = run('unknown-action');
  assert.equal(invalid.status, 1); assert.match(invalid.stderr, /Usage:/);
});
