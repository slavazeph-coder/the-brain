import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppearanceRepairContext, repairAppearance, exportAppearanceRepair, appearanceSha256, MAX_APPEARANCE_INPUT_BYTES } from '../../brainsnn-r3f-app/public/world/appearance-repair.mjs';
import { makeAppearanceRepairExample } from '../../brainsnn-r3f-app/public/world/appearance-repair-example.mjs';

const encoder = new TextEncoder();
const bytes = value => encoder.encode(JSON.stringify(value));
const parse = value => JSON.parse(new TextDecoder().decode(value));
const pose = x => [[1, 0, 0, x], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];

async function fixture({ colors = [[80, 120, 160], [80, 120, 160]], depths = [2, 2], width = 5, height = 3, minViews = 1 } = {}) {
  const sourceBytes = encoder.encode('Authored test source. Exact bytes stay unchanged.');
  const common = { width, height, fx: 10, fy: 10, cx: (width - 1) / 2, cy: (height - 1) / 2 };
  const target = { ...common, id: 'target', worldFromCamera: pose(0), rgb: Array(width * height * 3).fill(15) };
  const views = colors.map((rgb, i) => ({ ...common, id: `source-${i}`, worldFromCamera: pose(i === 0 ? -0.2 : 0.2),
    rgb: Array.from({ length: width * height }, () => rgb).flat(), depth: Array(width * height).fill(depths[i]) }));
  const input = { schema: 'brainsnn.appearance-repair.v1', source: { name: 'test.ply', sha256: await appearanceSha256(sourceBytes), bytes: sourceBytes.length },
    provenance: { kind: 'authored', description: 'Independent constant-color pinhole planes.', poseSource: 'Authored poses.', scaleBasis: 'Authored source units.' },
    conventions: { cameraAxes: 'camera-x-right-y-down-z-forward', poseConvention: 'camera-to-world', depthConvention: 'camera-z', depthUnits: 'source-units', colorSpace: 'srgb8' },
    target, views, settings: { relativeDepthTolerance: 0.08, colorDisagreementThreshold: 0.12, minViews } };
  return { sourceBytes, input, inputBytes: bytes(input) };
}
async function run(f) { const context = await createAppearanceRepairContext({ sourceBytes: f.sourceBytes, inputBytes: bytes(f.input) }); return { context, result: await repairAppearance(context) }; }
const pixel = (rgb, i) => Array.from(rgb.slice(i * 3, i * 3 + 3));

test('reprojects two displaced source cameras into the actual target and preserves source bytes', async () => {
  const f = await fixture(), before = new Uint8Array(f.sourceBytes), { result } = await run(f);
  assert.deepEqual(pixel(result.repairedRgb, 7), [80, 120, 160]);
  assert.equal(result.supportCount[7], 2); assert.equal(result.repairMask[7], 1);
  assert.equal(result.summary.repairedPixels, 15); assert.equal(result.diagnostics.geometryModified, false);
  assert.deepEqual(f.sourceBytes, before);
});

test('linear-sRGB blend is independent of input view ordering', async () => {
  const f = await fixture({ colors: [[0, 0, 0], [255, 255, 255]] }); f.input.settings.colorDisagreementThreshold = 1;
  const a = await run(f); f.input.views.reverse(); const b = await run(f);
  assert.deepEqual(pixel(a.result.reprojectedRgb, 7), [188, 188, 188]);
  assert.deepEqual(a.result.repairedRgb, b.result.repairedRgb);
  assert.deepEqual(a.result.confidence, b.result.confidence);
  assert.deepEqual(a.result.rasters, b.result.rasters);
  assert.equal(a.context.cameraSha256, b.context.cameraSha256); assert.equal(a.context.rasterSha256, b.context.rasterSha256);
  assert.notEqual(a.context.inputSha256, b.context.inputSha256, 'original byte order remains bound separately');
});

test('conflicting visible colors withhold changes without pretending the pixel was unobserved', async () => {
  const f = await fixture({ colors: [[255, 0, 0], [0, 0, 255]] }), { result } = await run(f);
  assert.equal(result.coverageMask[7], 1); assert.equal(result.conflictMask[7], 1); assert.equal(result.repairMask[7], 0);
  assert.deepEqual(pixel(result.repairedRgb, 7), [15, 15, 15]); assert.equal(result.confidence[7], 0);
});

test('a contradictory farther observation rejects a foreground floater', async () => {
  const f = await fixture({ depths: [1, 2], colors: [[255, 0, 0], [20, 180, 40]] }), { result } = await run(f);
  assert.ok(result.summary.rejectedProposals > 0);
  assert.deepEqual(pixel(result.repairedRgb, 7), [20, 180, 40]); assert.equal(result.targetDepth[7], 2);
  assert.equal(result.supportCount[7], 1, 'nearer occluded source does not color the farther point');
});

test('unknown depth leaves holes as the exact original target rendering', async () => {
  const f = await fixture({ depths: [null, null] }), { result } = await run(f);
  assert.deepEqual(result.repairedRgb, result.originalRgb); assert.equal(result.summary.unobservedPixels, 15);
  assert.equal(result.summary.repairedPixels, 0); assert.ok(result.coverageMask.every(v => v === 0));
});

test('minimum support counts distinct agreeing cameras and preserves insufficient pixels', async () => {
  const f = await fixture({ depths: [2, null], minViews: 2 }), { result } = await run(f);
  assert.equal(result.supportCount[7], 1); assert.equal(result.coverageMask[7], 0);
  assert.deepEqual(pixel(result.repairedRgb, 7), [15, 15, 15]); assert.ok(result.summary.insufficientSupportPixels > 0);
});

test('views looking away and points behind the target do not create observations', async () => {
  const f = await fixture();
  for (const v of f.input.views) v.worldFromCamera = [[-1, 0, 0, v.worldFromCamera[0][3]], [0, 1, 0, 0], [0, 0, -1, 0], [0, 0, 0, 1]];
  const { result } = await run(f); assert.equal(result.summary.observedPixels, 0); assert.deepEqual(result.repairedRgb, result.originalRgb);
});

test('out-of-frustum source points remain unobserved', async () => {
  const f = await fixture(); f.input.views[0].worldFromCamera[0][3] = -100; f.input.views[1].worldFromCamera[0][3] = 100;
  const { result } = await run(f); assert.equal(result.summary.observedPixels, 0);
});

test('camera rotation is applied to the RGBD rays', async () => {
  const f = await fixture({ colors: [[10, 80, 150]], depths: [2], width: 5, height: 5 });
  f.input.views[0].worldFromCamera = [[0, -1, 0, 0], [1, 0, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
  f.input.views[0].rgb = Array.from({ length: 25 }, (_, i) => [40 * (i % 5), 40 * Math.floor(i / 5), 17]).flat();
  const { result } = await run(f);
  // R rotates source pixel (3,2) to target (2,3), and source (1,2) to target (2,1).
  assert.deepEqual(pixel(result.repairedRgb, 17), [120, 80, 17]);
  assert.deepEqual(pixel(result.repairedRgb, 7), [40, 80, 17]);
  assert.equal(result.supportCount[17], 1);
});

test('translation uses actual back-projected source pixel colors and never stretches an uncovered edge', async () => {
  const f = await fixture({ colors: [[10, 80, 150]], depths: [2] });
  f.input.views[0].rgb = Array.from({ length: 15 }, (_, i) => [40 * (i % 5), 60 * Math.floor(i / 5), 17]).flat();
  const { result } = await run(f);
  // fx=10,z=2,source x=-.2 yields a one-pixel left shift: target (1,1) uses source (2,1).
  assert.deepEqual(pixel(result.repairedRgb, 6), [80, 60, 17]);
  assert.equal(result.supportCount[9], 0); assert.deepEqual(pixel(result.repairedRgb, 9), [15, 15, 15]);
});

test('source and target may have different raster resolutions with consistent intrinsics', async () => {
  const f = await fixture({ colors: [[10, 80, 150]], depths: [2], width: 5, height: 3 });
  const v = f.input.views[0]; v.width = 10; v.height = 6; v.fx = 20; v.fy = 20; v.cx = 4.5; v.cy = 2.5;
  v.rgb = Array.from({ length: 60 }, () => [10, 80, 150]).flat(); v.depth = Array(60).fill(2);
  const { result } = await run(f); assert.deepEqual(pixel(result.repairedRgb, 7), [10, 80, 150]);
  assert.equal(result.magnification[7], 0.25);
});

for (const [name, edit, pattern] of [
  ['zero depth', f => { f.input.views[0].depth[0] = 0; }, /positive finite/],
  ['negative depth', f => { f.input.views[0].depth[0] = -1; }, /positive finite/],
  ['scaled camera transform', f => { f.input.views[0].worldFromCamera[0][0] = 2; }, /rigid/],
  ['mirrored camera transform', f => { f.input.views[0].worldFromCamera[0][0] = -1; }, /rigid/],
  ['invalid focal length', f => { f.input.views[0].fx = 0; }, /calibration/],
  ['duplicate source ID', f => { f.input.views[1].id = f.input.views[0].id; }, /IDs must be distinct/],
  ['duplicate source pose', f => { f.input.views[1].worldFromCamera = structuredClone(f.input.views[0].worldFromCamera); }, /Duplicate source poses/],
  ['target pose leakage', f => { f.input.views[0].worldFromCamera = pose(0); }, /held out/],
  ['target ID leakage', f => { f.input.views[0].id = 'target'; }, /IDs must be distinct/],
  ['raster length mismatch', f => { f.input.views[0].rgb.pop(); }, /three uint8/],
  ['unsupported source field', f => { f.input.source.metricVerified = true; }, /unsupported field/],
  ['wrong depth convention', f => { f.input.conventions.depthConvention = 'ray-range'; }, /Unsupported/],
]) test(`rejects ${name}`, async () => { const f = await fixture(); edit(f); await assert.rejects(() => run(f), pattern); });

test('nonfinite JSON and invalid UTF8 are rejected before hashing', async () => {
  const f = await fixture();
  const invalid = new TextDecoder().decode(f.inputBytes).replace('"depth":[2', '"depth":[1e999');
  await assert.rejects(() => createAppearanceRepairContext({ sourceBytes: f.sourceBytes, inputBytes: encoder.encode(invalid) }), /positive finite/);
  await assert.rejects(() => createAppearanceRepairContext({ sourceBytes: f.sourceBytes, inputBytes: new Uint8Array([0xff]) }), /UTF-8/);
});

test('rejects duplicate JSON keys including escaped aliases and nested objects', async () => {
  const f = await fixture(), text = new TextDecoder().decode(f.inputBytes);
  for (const modified of [text.replace('"schema":', '"schema":"bad","schema":'), text.replace('"fx":10', '"f\\u0078":10,"fx":10')])
    await assert.rejects(() => createAppearanceRepairContext({ sourceBytes: f.sourceBytes, inputBytes: encoder.encode(modified) }), /Duplicate JSON key/);
});

test('wrong original source bytes fail even when the filename and size agree', async () => {
  const f = await fixture(); f.sourceBytes[0] ^= 1;
  await assert.rejects(() => createAppearanceRepairContext(f), /exact original source bytes/);
});

test('input and source mutations during asynchronous hashing cannot change the snapshot', async () => {
  const f = await fixture(), originalHash = await appearanceSha256(f.inputBytes);
  const pending = createAppearanceRepairContext(f); f.sourceBytes.fill(42); f.inputBytes.fill(32);
  const context = await pending, result = await repairAppearance(context);
  assert.equal(context.inputSha256, originalHash); assert.deepEqual(pixel(result.repairedRgb, 7), [80, 120, 160]);
  context.inputBytes.fill(32);
  const review = await exportAppearanceRepair(context, result); assert.equal(review.inputSha256, originalHash);
  assert.throws(() => { context.input.views[0].depth[0] = 100; }, TypeError);
});

test('a saved review recomputes every raster against the exact original source', async () => {
  const f = await fixture(), { context, result } = await run(f), review = await exportAppearanceRepair(context, result);
  const reopened = await createAppearanceRepairContext({ sourceBytes: f.sourceBytes, inputBytes: bytes(review) });
  assert.equal(reopened.replayVerified, true);
  const replay = await repairAppearance(reopened); assert.deepEqual(replay.rasters, result.rasters);
  assert.deepEqual(reopened.inputBytes, bytes(f.input));
});

test('a forged review receipt or altered output digest cannot be reopened', async () => {
  const f = await fixture(), { context, result } = await run(f), review = await exportAppearanceRepair(context, result);
  review.result.summary.repairedPixels++;
  await assert.rejects(() => createAppearanceRepairContext({ sourceBytes: f.sourceBytes, inputBytes: bytes(review) }), /does not reproduce/);
  const other = await exportAppearanceRepair(context, result); other.result.rasters.repairedRgb.sha256 = 'a'.repeat(64);
  await assert.rejects(() => createAppearanceRepairContext({ sourceBytes: f.sourceBytes, inputBytes: bytes(other) }), /does not reproduce/);
});

test('edited review input cannot retain old raw-input hashes', async () => {
  const f = await fixture(), { context, result } = await run(f), review = await exportAppearanceRepair(context, result);
  const changed = JSON.parse(review.inputJson); changed.views[0].rgb[0] ^= 1; review.inputJson = JSON.stringify(changed);
  await assert.rejects(() => createAppearanceRepairContext({ sourceBytes: f.sourceBytes, inputBytes: bytes(review) }), /identity changed/);
});

test('changing displayed pixels, masks or metadata prevents export', async () => {
  const f = await fixture(), { context, result } = await run(f); result.repairedRgb[0] ^= 1;
  await assert.rejects(() => exportAppearanceRepair(context, result), /output changed/);
  const fresh = await repairAppearance(context); fresh.summary.repairedPixels++;
  await assert.rejects(() => exportAppearanceRepair(context, fresh), /output changed/);
});

test('export snapshots displayed arrays before digest awaits', async () => {
  const f = await fixture(), { context, result } = await run(f);
  const pending = exportAppearanceRepair(context, result); result.repairedRgb.fill(0);
  const review = await pending;
  const reopened = await createAppearanceRepairContext({ sourceBytes: f.sourceBytes, inputBytes: bytes(review) });
  assert.equal(reopened.replayVerified, true);
});

test('input budgets reject oversized bytes before JSON parsing', async () => {
  const f = await fixture();
  await assert.rejects(() => createAppearanceRepairContext({ sourceBytes: f.sourceBytes, inputBytes: new Uint8Array(MAX_APPEARANCE_INPUT_BYTES + 1) }), /bytes/);
  f.input.target.width = 4096; f.input.target.height = 4096;
  await assert.rejects(() => run(f), /262144/);
});

test('authored example has real repaired, conflicting, unsupported pixels and separate held-out truth', async () => {
  const example = await makeAppearanceRepairExample(), context = await createAppearanceRepairContext(example), result = await repairAppearance(context);
  assert.equal(context.input.provenance.kind, 'authored'); assert.equal(example.groundTruthRgb.length, result.originalRgb.length);
  assert.ok(result.summary.repairedPixels > 300); assert.ok(result.summary.conflictPixels > 0); assert.ok(result.summary.unobservedPixels > 0);
  let before = 0, after = 0;
  for (let i = 0; i < result.originalRgb.length; i++) { before += (result.originalRgb[i] - example.groundTruthRgb[i]) ** 2; after += (result.repairedRgb[i] - example.groundTruthRgb[i]) ** 2; }
  assert.ok(after < before / 2, `authored comparison must improve actual pixels: ${before} -> ${after}`);
  assert.equal(context.input.target.rgb.length, example.groundTruthRgb.length); assert.notDeepEqual(context.input.target.rgb, example.groundTruthRgb);
  const review = await exportAppearanceRepair(context, result);
  assert.equal((await createAppearanceRepairContext({ sourceBytes: example.sourceBytes, inputBytes: bytes(review) })).replayVerified, true);
});
