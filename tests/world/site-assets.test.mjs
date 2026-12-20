import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { sampleWorld, normalizeWorld, planningGate } from '../../brainsnn-r3f-app/public/world/core.mjs';
import { validateScene } from '../../brainsnn-r3f-app/public/world/object-scene.mjs';
import { siteAssets, segmentSitePoints, exportSiteMJCF, sweepSiteTilt } from '../../brainsnn-r3f-app/public/world/site-assets.mjs';

const storage = { material: 'wood', massKg: 12, movable: true, friction: .5, restitution: .07 };
const attrs = { storage };
const near = (x, y) => assert.ok(Math.abs(x-y) < 1e-9, x + ' vs ' + y);
const rectangle = [[0,0], [18,0], [18,13], [0,13]];

test('Object Studio accepts independent metric boxes, declaration evidence and bounded contact properties', () => {
  const world = sampleWorld();
  const scene = siteAssets(world, attrs);
  assert.deepEqual(validateScene(JSON.parse(JSON.stringify(scene))), scene);
  assert.equal(scene.simulationOnly, true);
  assert.equal(scene.objects.length, world.objects.length);
  assert.ok(scene.objects.every(o => o.geometry.type === 'box' && o.source.kind === 'import'));
  assert.deepEqual(scene.objects.map(o => o.id), world.objects.map(o => o.id));
  const proxy = scene.objects.find(o => o.id === 'storage');
  assert.deepEqual(proxy.position, [15.5, 1, 8.5]);
  assert.deepEqual(proxy.size, [2, 2, 3]);
  assert.deepEqual(proxy.physics, { fixed: false, mass: 12, friction: .5, restitution: .07 });
  assert.match(proxy.source.ref, /Simulation only.*wood declared.*declared mass/);
  assert.match(proxy.source.sha256, /^[a-f0-9]{64}$/);
  assert.match(scene.objects[0].source.ref, /generic default.*1 kg default/);
  assert.ok(scene.objects.filter(o => o.id !== 'storage').every(o => o.physics.fixed));
  assert.ok(siteAssets(world).objects.every(o => o.physics.fixed));
  assert.notEqual(siteAssets(world, {storage: {...storage, massKg: 10}}).objects[0].source.sha256, proxy.source.sha256);
  assert.deepEqual(world, sampleWorld());
});

test('unknown and no-go regions retain their footprints as fixed full-height guards', () => {
  for (const kind of ['unknown', 'no-go']) {
    const world = sampleWorld(), region = world.objects.at(-1);
    region.kind = kind;
    const guard = siteAssets(world).objects.at(-1);
    assert.deepEqual(guard.size, [region.w, 20, region.d]);
    assert.equal(guard.physics.fixed, true);
    assert.equal(guard.position[1], 10);
    assert.throws(() => siteAssets(world, {[region.id]: {movable: true}}), /remain fixed/);
  }
});

test('assets and MJCF require reviewed rectangular floor geometry and valid object attributes', () => {
  const world = sampleWorld();
  const invalid = [
    {scaleReviewed: false}, {mapReviewed: false}, {provenance: 'generated'}, {provenance:'fake'}, {objects: []}, {floor:null},
    {floor: rectangle.slice(0,3)}, {floor: [[0,0],[6,0],[6,7],[0,7]]},
    {objects: [{...world.objects[0], kind: 'uncertain'}]},
  ];
  for (const convert of [siteAssets, exportSiteMJCF]) {
    assert.doesNotThrow(() => convert({...world, floor: rectangle}));
    for (const change of invalid) assert.throws(() => convert({...world, ...change}));
    for (const change of [{massKg: 0}, {friction: 1.1}, {restitution: -1}, {movable: 1}, {material: 'unknown'}, {authority: true}])
      assert.throws(() => convert(world, {storage: change}));
    assert.throws(() => convert(world, {missing: {}}), /known World/);
  }
});

test('labelled XYZ gives conservative floor bounds and preserves the source map with review reopened', () => {
  const world = sampleWorld();
  const points = [[4,2,1,'crate'], [18,0,13,7], [2,1,5,'crate'], [0,1,0,'7']];
  const result = segmentSitePoints(world, points);
  assert.equal(result.status, 'unreviewed');
  assert.equal(result.simulationOnly, true);
  assert.equal(result.physicalValidated, false);
  assert.equal(result.objects.length, 3);
  assert.deepEqual(result.world.objects, [...world.objects, ...result.objects]);
  assert.equal(result.world.scaleReviewed, false);
  assert.equal(result.world.mapReviewed, false);
  assert.ok(planningGate(result.world));
  assert.throws(() => exportSiteMJCF(result.world));
  assert.deepEqual(normalizeWorld(result.world), result.world);
  const [box, corner, origin] = result.objects;
  assert.deepEqual(result.groups[0], {label:'crate', count:2, min:[2,1,1], max:[4,2,5], objectId:box.id});
  assert.deepEqual([box.x,box.z,box.w,box.d,box.h], [2,1,2,4,2]);
  assert.ok(box.note.includes(result.sourceSha256));
  assert.deepEqual([corner.x+corner.w,corner.z+corner.d,corner.h], [18,13,.005]);
  assert.deepEqual([origin.x,origin.z], [0,0]);
  assert.notEqual(corner.id, origin.id);
  assert.deepEqual(world, sampleWorld());
  assert.deepEqual(segmentSitePoints(world, points), result);
  assert.notEqual(segmentSitePoints(result.world, points).objects[0].id, box.id);
  assert.notEqual(segmentSitePoints(world, points.slice(1)).sourceSha256, result.sourceSha256);
});

test('labelled bounds reject missing labels, invalid coordinates and excess points or instances', () => {
  const world = sampleWorld();
  for (const invalid of [[], [[0,0,0]], [[0,0,0,' ']], [[0,0,0,{}]], [[0,-1,0,1]], [[19,0,1,1]], [[1,0,Infinity,1]],
    Array(10_001).fill([1,2,3,4]), Array.from({length:122}, (_,i) => [1,2,3,i])])
    assert.throws(() => segmentSitePoints(world, invalid));
});

test('MuJoCo compiles static MJCF with finite floor, right-handed Z-up axes and escaped IDs', async () => {
  const req = createRequire(new URL('../../brainsnn-r3f-app/package.json', import.meta.url));
  const {default: init} = await import(pathToFileURL(req.resolve('@mujoco/mujoco')));
  const mj = await init();
  const world = sampleWorld();
  world.objects[0].id = 'a"/><include file="oops"/>';
  world.objects[1].id = 'site-object-0';
  world.objects[2].name = '<!-- untrusted --><include/>';
  const xml = exportSiteMJCF(world, attrs);
  assert.doesNotMatch(xml, /include|oops|untrusted/);
  assert.ok(xml.includes(siteAssets(world,attrs).objects[0].source.sha256));
  const model = mj.MjModel.from_xml_string(xml);
  const box = model.geom('site_storage'), floor = model.geom('floor');
  try {
    assert.equal(model.ngeom, world.objects.length+1);
    assert.equal(model.nq, 0);
    assert.equal(model.nu, 0);
    assert.deepEqual(Array.from(box.pos), [15.5,-8.5,1]);
    assert.deepEqual(Array.from(box.size), [1,1.5,1]);
    assert.equal(box.friction[0], .5);
    assert.deepEqual(Array.from(floor.pos), [9,-6.5,-.025]);
    assert.deepEqual(Array.from(floor.size), [9,6.5,.025]);
  } finally { box.delete(); floor.delete(); model.delete(); }
});

test('tilt sweep separates gravity projection and static friction limits and records disagreements', () => {
  const world = sampleWorld();
  const options = {objectId:'storage', anglesDeg:[0,30,45,60], trials:[
    {angleDeg:10, outcome:'stable', reference:'bench row 1'},
    {angleDeg:30, outcome:'tip', reference:'bench row 2'},
  ]};
  const result = sweepSiteTilt(world, attrs, options);
  near(result.tipAngleDeg, 45);
  near(result.slideAngleDeg, 26.56505117707799);
  near(result.firstFailureDeg, result.slideAngleDeg);
  assert.deepEqual(result.samples.map(s => s.outcome), ['stable', 'slide', 'slide', 'slide-and-tip']);
  near(result.samples[0].frictionMarginN, 12*9.81*.5);
  near(result.samples[2].supportMarginM, 0);
  assert.deepEqual([result.comparison.total, result.comparison.agreed], [2,1]);
  assert.deepEqual(result.comparison.rows[1], {angleDeg:30, reference:'bench row 2', observed:'tip', predicted:'slide', agrees:false});
  assert.equal(result.comparison.independentlyVerified, false);
  assert.equal(result.physicalValidated, false);
  assert.equal(result.simulationOnly, true);
  assert.equal(result.fluidSolver, false);
  const cross = sweepSiteTilt(world, attrs, {...options, axis:'z'});
  near(cross.tipAngleDeg, 56.309932474020215);
  assert.notEqual(cross.sourceSha256, result.sourceSha256);
  world.objects.find(o => o.id === 'storage').w = .2;
  const narrow = sweepSiteTilt(world, attrs, {objectId:'storage', anglesDeg:[10]});
  near(narrow.firstFailureDeg, 5.710593137499643);
  assert.equal(narrow.samples[0].outcome, 'tip');
});

test('tilt requires a single movable unobstructed proxy and bounded test data', () => {
  const world = sampleWorld(), options = {objectId:'storage'};
  assert.throws(() => sweepSiteTilt(world, {}, options), /movable/);
  for (const change of [{objectId:'unknown-1'}, {axis:'y'}, {anglesDeg:[1,1]}, {anglesDeg:[90]}, {anglesDeg:[]},
    {anglesDeg:Array(92).fill(0)}, {trials:[{angleDeg:1,outcome:'stable'}]}, {trials:Array(101).fill({})}])
    assert.throws(() => sweepSiteTilt(world, attrs, {...options, ...change}));
  Object.assign(world.objects.at(-1), {x:14, z:7});
  assert.throws(() => sweepSiteTilt(world, attrs, options), /intersects/);
});
