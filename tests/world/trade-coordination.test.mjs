import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {
  COORDINATION_SCHEMA, LIMITS, normalizeCoordination, checkCoordination,
  proposeReroute, acceptReroute, coordinationFromWorld, coordinationFromScene,
  coordinationFromIFC, coordinationExample, coordinationParts,
} from '../../brainsnn-r3f-app/public/world/trade-coordination.mjs';
import {readIfcPrior} from '../../brainsnn-r3f-app/src/world/ifc-prior.js';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const sourceHash = digest('Authored ten metre service bay; test geometry, not a building survey.');
const route = (id, points = [[1, 2, 4], [9, 2, 4]], options = {}) => ({
  id, name: id, trade: 'hvac', points, width: .2, height: .2,
  clearance: .1, locked: false, unitCost: null, ...options,
});
const obstacle = (id, min, max) => ({id, name: id, min, max});
const model = (options = {}) => ({
  schema: COORDINATION_SCHEMA, name: 'Authored service bay',
  source: {kind: 'authored', name: 'Geometric test fixture', sha256: sourceHash,
    revision: 0, units: 'm', coordinateFrame: 'right-handed-y-up', scaleStatus: 'Authored dimensions'},
  bounds: {min: [0, 0, 0], max: [10, 4, 10]}, obstacles: [], routes: [],
  currency: 'CAD', review: {}, ...options,
});
const copy = value => structuredClone(value);
const targetIssues = (report, id) => report.issues.filter(issue =>
  issue.routeId === id || (issue.otherType === 'route' && issue.otherId === id));

function blockedBay() {
  // The first full-height wall blocks the straight route. The second wall
  // closes the lower detour, so a successful route must go north of z=8.
  return model({bounds: {min: [0, 0, 0], max: [10, 3, 10]}, routes: [route('duct', [[1, 1.5, 5], [9, 1.5, 5]])],
    obstacles: [obstacle('cross-wall', [4.5, 0, 2], [5.5, 3, 8]),
      obstacle('lower-wall', [2, 0, 0], [7, 3, 2])]});
}

function sampleClearRoute(candidate, building) {
  const margin = [candidate.width / 2 + candidate.clearance,
    candidate.height / 2 + candidate.clearance, candidate.width / 2 + candidate.clearance];
  for (let i = 1; i < candidate.points.length; i++) {
    const a = candidate.points[i - 1], b = candidate.points[i];
    assert.equal(a.filter((n, axis) => Math.abs(n - b[axis]) > 1e-8).length, 1,
      'Each proposed leg is rectilinear, without diagonal shortcuts through the wall.');
    const steps = Math.ceil(Math.hypot(...a.map((n, axis) => n - b[axis])) / .02);
    for (let sample = 0; sample <= steps; sample++) {
      const p = a.map((n, axis) => n + (b[axis] - n) * sample / steps);
      p.forEach((n, axis) => assert.ok(n - margin[axis] >= building.bounds.min[axis] - 1e-8 &&
        n + margin[axis] <= building.bounds.max[axis] + 1e-8, 'The whole service and clearance fit inside the bay.'));
      for (const wall of building.obstacles) {
        assert.ok(p.some((n, axis) => n + margin[axis] <= wall.min[axis] + 1e-8 ||
          n - margin[axis] >= wall.max[axis] - 1e-8), `A sampled service envelope must clear ${wall.id}.`);
      }
    }
  }
}

test('crossing services clash at the same elevation and clear when vertically separated', () => {
  const horizontal = route('duct');
  const crossing = route('water', [[5, 2, 1], [5, 2, 9]], {trade: 'water', width: .1, height: .1});
  const report = checkCoordination(model({routes: [horizontal, crossing]}));
  assert.equal(report.issues.length, 1);
  assert.equal(report.issues[0].kind, 'hard-clash');
  assert.deepEqual(new Set([report.issues[0].routeId, report.issues[0].otherId]), new Set(['duct', 'water']));
  assert.deepEqual(report.issues[0].point, [5, 2, 4]);
  const raised = {...crossing, points: [[5, 3, 1], [5, 3, 9]]};
  assert.equal(checkCoordination(model({routes: [horizontal, raised]})).issues.length, 0);
});

test('the larger entered clearance applies regardless of route order', () => {
  const duct = route('duct', [[1, 2, 4], [9, 2, 4]], {clearance: .1});
  const pipe = route('pipe', [[1, 2.4, 4], [9, 2.4, 4]], {trade: 'water', width: .1, height: .1, clearance: .3});
  // Surface-to-surface gap is 0.25 m: no hard contact, but below the pipe's 0.3 m clearance.
  for (const routes of [[duct, pipe], [pipe, duct]]) {
    const report = checkCoordination(model({routes}));
    assert.equal(report.totals.hardClashes, 0);
    assert.equal(report.totals.clearanceIssues, 1);
    assert.equal(report.issues[0].kind, 'clearance');
  }
  const enough = {...pipe, points: [[1, 2.46, 4], [9, 2.46, 4]]};
  assert.equal(checkCoordination(model({routes: [duct, enough]})).issues.length, 0);
});

test('an obstacle near a duct is a clearance issue, while an intersecting obstacle is a hard clash', () => {
  const base = model({routes: [route('duct')], obstacles: [obstacle('cabinet', [4, 0, 3], [6, 1.85, 5])]});
  assert.deepEqual(checkCoordination(base).issues.map(i => i.kind), ['clearance']);
  base.obstacles[0].max[1] = 2;
  const report = checkCoordination(base);
  assert.deepEqual(report.issues.map(i => i.kind), ['hard-clash']);
  assert.equal(report.issues[0].otherType, 'obstacle');
  base.obstacles[0].max[1] = 1.79;
  assert.equal(checkCoordination(base).issues.length, 0);
});

test('review bounds apply to full service envelopes plus clearance, not just centreline points', () => {
  const nearEdge = route('near-wall', [[.15, 2, 1], [.15, 2, 9]]);
  const report = checkCoordination(model({routes: [nearEdge]}));
  assert.deepEqual(report.issues.map(i => i.kind), ['outside-bounds']);
  assert.equal(report.issues[0].otherType, 'boundary');
  assert.equal(checkCoordination(model({routes: [{...nearEdge, points: [[.2, 2, 1], [.2, 2, 9]]}]})).issues.length, 0);
});

test('a route crossing its earlier leg is detected, but an ordinary elbow is allowed', () => {
  const loop = route('loop', [[1, 2, 1], [8, 2, 1], [8, 2, 6], [4, 2, 6], [4, 2, .5]]);
  assert.deepEqual(checkCoordination(model({routes: [loop]})).issues.map(i => i.kind), ['self-clash']);
  const elbow = route('elbow', [[1, 2, 1], [8, 2, 1], [8, 2, 6]]);
  assert.equal(checkCoordination(model({routes: [elbow]})).issues.length, 0);
});

test('consecutive segments doubling back over a service are self-clashes, including diagonal backtracking', () => {
  for (const points of [
    [[1, 2, 4], [7, 2, 4], [4, 2, 4]],
    [[1, 1, 1], [5, 3, 5], [3, 2, 3]],
  ]) {
    assert.deepEqual(checkCoordination(model({routes: [route('backtrack', points)]})).issues.map(i => i.kind), ['self-clash']);
  }
  const straight = route('forward', [[1, 2, 4], [4, 2, 4], [7, 2, 4]]);
  assert.equal(checkCoordination(model({routes: [straight]})).issues.length, 0);
});

test('quantities and entered costs are arithmetic, and a geometric pass does not claim code compliance', () => {
  const priced = route('priced', [[1, 2, 1], [5, 2, 1], [5, 2, 4]], {unitCost: 20});
  const unpriced = route('unpriced', [[1, 3, 7], [7, 3, 7]], {trade: 'power'});
  const report = checkCoordination(model({routes: [priced, unpriced], review: {jurisdiction: 'Ontario', codeEdition: 'Entered review edition'}}));
  assert.equal(report.totals.routeLength, 13);
  assert.equal(report.totals.pricedTotal, 140);
  assert.equal(report.totals.unpricedRoutes, 1);
  assert.equal(report.routes[0].bends, 1);
  assert.equal(report.routes[1].totalCost, null);
  assert.equal(report.checks.find(c => c.id === 'geometry').status, 'pass');
  assert.equal(report.codeCompliance, 'not-assessed');
  assert.equal(report.checks.find(c => c.id === 'building-codes').status, 'needs-review');
  assert.equal(report.checks.find(c => c.id === 'system-design').status, 'needs-review');
  assert.equal(report.sourceSha256, sourceHash);
  assert.equal(checkCoordination(model()).checks.find(c => c.id === 'geometry').status, 'needs-review');
});

test('a reroute avoids both the first wall and the second wall blocking its lower alternative', () => {
  const base = blockedBay(), before = copy(base);
  assert.equal(checkCoordination(base).totals.hardClashes, 1);
  const proposal = proposeReroute(base, 'duct');
  assert.equal(proposal.status, 'proposal', proposal.reason);
  assert.equal(proposal.endpointsPreserved, true);
  assert.deepEqual(proposal.points[0], [1, 1.5, 5]);
  assert.deepEqual(proposal.points.at(-1), [9, 1.5, 5]);
  assert.ok(proposal.points.some(p => p[2] > 8.2), 'The lower wall requires the upper detour.');
  assert.ok(proposal.visited <= LIMITS.search);
  assert.deepEqual(base, before, 'Proposing never rewrites the source or original route.');
  const accepted = acceptReroute(base, proposal);
  assert.equal(checkCoordination(accepted).totals.openIssues, 0);
  sampleClearRoute(accepted.routes[0], base);
  assert.deepEqual(accepted.source, base.source);
  assert.deepEqual(accepted.bounds, base.bounds);
  assert.deepEqual(accepted.obstacles, base.obstacles);
  assert.deepEqual(base, before, 'Accept returns an overlay copy; the original snapshot is retained.');
});

test('other service routes also constrain proposals and are never silently moved', () => {
  const fixed = route('fixed-tray', [[5, 1.5, .3], [5, 1.5, 9.7]],
    {trade: 'power', width: .2, height: 2.8, clearance: 0, locked: true});
  const base = model({bounds: {min: [0, 0, 0], max: [10, 3, 10]}, routes: [fixed, route('duct', [[1, 1.5, 5], [9, 1.5, 5]])]});
  const proposal = proposeReroute(base, 'duct');
  assert.equal(proposal.status, 'unresolved', 'The tray and its expanded envelope close every available crossing.');
  assert.deepEqual(proposal.points, []);
  assert.deepEqual(base.routes[0], fixed);
});

test('a locked route and a drainage route refuse automatic rerouting', () => {
  assert.throws(() => proposeReroute(model({routes: [route('fixed', undefined, {locked: true})]}), 'fixed'), /Unlock|locked/i);
  assert.throws(() => proposeReroute(model({routes: [route('drain', [[1, 2, 4], [9, 1.7, 4]], {trade: 'drainage'})]}), 'drain'), /Drainage|continuous fall/i);
  assert.throws(() => proposeReroute(model(), 'absent'), /Select a route/);
});

test('blocked and out-of-bounds endpoints remain unresolved instead of being relocated', () => {
  for (const base of [
    model({routes: [route('duct')], obstacles: [obstacle('endpoint-box', [.8, 1, 3], [1.2, 3, 5])]}),
    model({routes: [route('duct', [[.1, 2, 4], [9, 2, 4]])]}),
  ]) {
    const original = copy(base), proposal = proposeReroute(base, 'duct');
    assert.equal(proposal.status, 'unresolved');
    assert.equal(proposal.visited, 0);
    assert.deepEqual(proposal.points, []);
    assert.match(proposal.reason, /endpoint|review volume/i);
    assert.deepEqual(base, original);
  }
});

test('exhausted search budget and an impassable wall return bounded unresolved results', () => {
  // The first wall requires a northern detour and the second a southern one.
  // No straight or single-plane bypass can solve both; grid search is required.
  const zigzag = model({routes: [route('duct')], obstacles: [
    obstacle('south-wall', [3, 0, 0], [4, 4, 6]),
    obstacle('north-wall', [6, 0, 3], [7, 4, 10]),
  ]});
  const budget = proposeReroute(zigzag, 'duct', {maxVisited: 1});
  assert.equal(budget.status, 'unresolved');
  assert.equal(budget.visited, 1);
  assert.deepEqual(budget.points, []);
  assert.match(budget.reason, /budget/i);
  const enough = proposeReroute(zigzag, 'duct');
  assert.equal(enough.status, 'proposal', enough.reason);
  assert.ok(enough.visited > 1, 'This fixture exercises bounded grid search.');
  sampleClearRoute(acceptReroute(zigzag, enough).routes[0], zigzag);
  const closed = blockedBay();
  closed.obstacles = [obstacle('complete-divider', [4.5, 0, 0], [5.5, 3, 10])];
  const result = proposeReroute(closed, 'duct');
  assert.equal(result.status, 'unresolved');
  assert.deepEqual(result.points, []);
  assert.match(result.reason, /bounded|budget/i);
  for (const maxVisited of [0, -1, NaN, Infinity, LIMITS.search + 1])
    assert.throws(() => proposeReroute(closed, 'duct', {maxVisited}), /finite/);
});

test('stale proposals are refused after source, geometry, review or route changes', () => {
  const base = blockedBay(), proposal = proposeReroute(base, 'duct');
  assert.equal(proposal.status, 'proposal');
  const changes = [
    value => { value.source.sha256 = 'f'.repeat(64); },
    value => { value.source.revision += 1; },
    value => { value.obstacles[0].max[2] += .1; },
    value => { value.routes[0].width += .1; },
    value => { value.routes[0].points[0][2] += .1; },
    value => { value.routes[0].locked = true; },
    value => { value.review.jurisdiction = 'A different design jurisdiction'; },
  ];
  for (const change of changes) {
    const current = copy(base); change(current);
    assert.throws(() => acceptReroute(current, proposal), /older model|again/i);
  }
});

test('acceptance rechecks edited candidate geometry and refuses moved endpoints', () => {
  const base = blockedBay(), proposal = proposeReroute(base, 'duct');
  const throughWall = {...proposal, points: copy(base.routes[0].points)};
  assert.throws(() => acceptReroute(base, throughWall), /conflict/i,
    'A correct source binding does not make an arbitrary path safe.');
  const moved = copy(proposal); moved.points[0][0] += .1;
  assert.throws(() => acceptReroute(base, moved), /endpoint/i);
  assert.throws(() => acceptReroute(base, {...proposal, status: 'unresolved'}), /older model|again/i);
  assert.throws(() => acceptReroute(base, {...proposal, sourceModel: '{}'}), /older model|again/i);
});

test('acceptance also rechecks collisions where the selected route is the second member of a pair', () => {
  const other = route('existing-pipe', [[5, 2, 1], [5, 2, 9]], {trade: 'water'});
  const base = model({routes: [other, route('duct')]});
  const proposal = proposeReroute(base, 'duct');
  assert.equal(proposal.status, 'proposal', proposal.reason);
  const accepted = acceptReroute(base, proposal);
  assert.deepEqual(accepted.routes[0], other);
  assert.equal(targetIssues(checkCoordination(accepted), 'duct').length, 0);
  assert.throws(() => acceptReroute(base, {...proposal, points: copy(base.routes[1].points)}), /conflict/i);
});

test('acceptance cannot bypass the drainage guard with a fabricated level-route proposal', () => {
  const base = model({routes: [route('drain', [[1, 2, 4], [9, 2, 4]], {trade: 'drainage'})]});
  const proposal = {schema: 'brainsnn.trade-proposal.v1', status: 'proposal', routeId: 'drain',
    sourceModel: JSON.stringify(normalizeCoordination(base)), points: [[1, 2, 4], [1, 2, 6], [9, 2, 6], [9, 2, 4]]};
  assert.throws(() => acceptReroute(base, proposal), /Drainage|continuous fall|disabled/i);
});

test('untrusted geometry rejects nonfinite values, impossible dimensions and duplicate identities', () => {
  const cases = [
    value => { value.routes[0].points[0][1] = NaN; },
    value => { value.routes[0].width = Infinity; },
    value => { value.routes[0].height = .009; },
    value => { value.routes[0].clearance = -.1; },
    value => { value.routes[0].unitCost = -1; },
    value => { value.routes[0].locked = 'false'; },
    value => { value.routes[0].points[1] = copy(value.routes[0].points[0]); },
    value => { value.bounds.max[0] = 301; },
    value => { value.bounds.max[1] = 0; },
    value => { value.obstacles = [obstacle('duct', [2, 0, 2], [3, 1, 3])]; },
    value => { value.routes[0].trade = 'unsupported-system'; },
  ];
  for (const change of cases) {
    const input = model({routes: [route('duct')]}); change(input);
    assert.throws(() => normalizeCoordination(input));
  }
});

test('model size, route, point, obstacle and total segment budgets reject oversized jobs before search', () => {
  const tooManyRoutes = model({routes: Array.from({length: LIMITS.routes + 1}, (_, i) => route('route-' + i))});
  assert.throws(() => normalizeCoordination(tooManyRoutes), /at most/);
  const tooManyPoints = route('many-points', Array.from({length: LIMITS.points + 1}, (_, i) => [1 + i * .02, 2, 4]));
  assert.throws(() => normalizeCoordination(model({routes: [tooManyPoints]})), /at most/);
  const manySegments = model({routes: Array.from({length: 17}, (_, i) => route('r-' + i,
    Array.from({length: 25}, (_, j) => [1 + j * .02, 2, 4])))});
  assert.throws(() => normalizeCoordination(manySegments), /384|segments/);
  const tooManyObstacles = model({obstacles: Array.from({length: LIMITS.obstacles + 1}, (_, i) =>
    obstacle('o-' + i, [1, 0, 1], [2, 1, 2]))});
  assert.throws(() => normalizeCoordination(tooManyObstacles), /at most/);
  assert.throws(() => normalizeCoordination(model({review: {notes: 'a'.repeat(LIMITS.bytes)}})), /2 MiB/);
});

test('source identity must include an exact digest, metric units and the declared Y-up frame', () => {
  for (const patch of [{sha256: ''}, {sha256: 'x'.repeat(64)}, {sha256: [sourceHash]}, {units: 'ft'},
    {coordinateFrame: 'z-up'}, {kind: 'photogrammetry-units'}]) {
    const input = model(); Object.assign(input.source, patch);
    assert.throws(() => normalizeCoordination(input));
  }
  const original = model({routes: [route('duct')]}), normalized = normalizeCoordination(original);
  normalized.routes[0].points[0][0] = 2;
  normalized.source.name = 'Changed overlay name';
  assert.equal(original.routes[0].points[0][0], 1);
  assert.equal(original.source.name, 'Geometric test fixture');
});

test('a world-map snapshot hashes its actual source and keeps obstacles and scale status', async () => {
  const world = {schema: 'brainsnn.world.v1', name: 'Measured room draft', width: 8, depth: 6,
    provenance: 'observed', scaleReviewed: true, mapReviewed: true,
    objects: [{id: 'column', name: 'Column', x: 3, z: 2, w: .4, d: .5, h: 3}]};
  const source = JSON.stringify(world), result = await coordinationFromWorld(world, {height: 3.2});
  assert.equal(result.source.sha256, digest(source));
  assert.equal(result.source.kind, 'world-map');
  assert.match(result.source.scaleStatus, /no independent verification/i);
  assert.deepEqual(result.obstacles[0], {id: 'column', name: 'Column', min: [3, 0, 2], max: [3.4, 3, 2.5]});
  assert.deepEqual(result.bounds, {min: [0, 0, 0], max: [8, 3.2, 6]});
  result.obstacles[0].max[0] = 6;
  assert.equal(JSON.stringify(world), source);
  await assert.rejects(coordinationFromWorld({...world, floor: [[0, 0], [8, 0], [4, 6]]}), /Polygon/);
  const generated = await coordinationFromWorld({...world, provenance: 'generated'});
  assert.match(generated.source.scaleStatus, /Generated; unverified/);
});

test('unknown and no-go floor areas block the entire review height instead of allowing a route overhead', async () => {
  const world = {schema: 'brainsnn.world.v1', name: 'Restricted bay', width: 10, depth: 10,
    provenance: 'observed', objects: [{id: 'restricted', name: 'Unknown or restricted area', x: 4, z: 0, w: 1, d: 10, h: .2, kind: 'obstacle'}]};
  for (const kind of ['unknown', 'no-go', 'nogo']) {
    const input = copy(world); input.objects[0].kind = kind;
    const review = await coordinationFromWorld(input, {height: 3});
    review.routes = [route('overhead', [[1, 2.5, 4], [9, 2.5, 4]])];
    assert.equal(review.source.sha256, digest(JSON.stringify(input)));
    assert.equal(review.obstacles[0].max[1], 3);
    assert.deepEqual(checkCoordination(review).issues.map(i => i.kind), ['hard-clash']);
    assert.equal(proposeReroute(review, 'overhead').status, 'unresolved');
  }
  const knownLowObstacle = await coordinationFromWorld(world, {height: 3});
  knownLowObstacle.routes = [route('overhead', [[1, 2.5, 4], [9, 2.5, 4]])];
  assert.equal(knownLowObstacle.obstacles[0].max[1], .2);
  assert.equal(checkCoordination(knownLowObstacle).issues.length, 0);
});

test('compiled-scene snapshots retain stable component IDs and the exact scene digest', () => {
  const raw = readFileSync(new URL('../../brainsnn-r3f-app/public/world/fixtures/asbuilt-current.scene.json', import.meta.url));
  const scene = JSON.parse(raw), before = JSON.stringify(scene), sourceSha = digest(raw);
  const result = coordinationFromScene(scene, sourceSha);
  assert.equal(result.source.kind, 'compiled-scene');
  assert.equal(result.source.sha256, sourceSha);
  assert.equal(result.source.revision, scene.componentGraph.revision);
  assert.deepEqual(new Set(result.obstacles.map(o => o.id)), new Set(scene.componentGraph.components.map(c => c.componentId)));
  assert.equal(JSON.stringify(scene), before);
  assert.throws(() => coordinationFromScene({...scene, units: 'arbitrary'}, sourceSha), /metric/);
  assert.throws(() => coordinationFromScene(scene, 'bad-digest'), /SHA-256/);
  const stale = copy(scene); stale.componentGraph.components[0].sourceName = 'renamed-wall';
  assert.throws(() => coordinationFromScene(stale, sourceSha), /Stale component/);
});

test('a compiled model cannot omit its coverage record or treat a shallow unknown-space display as overhead clearance', () => {
  const scene = JSON.parse(readFileSync(new URL('../../brainsnn-r3f-app/public/world/fixtures/asbuilt-current.scene.json', import.meta.url)));
  const missingCoverage = copy(scene); delete missingCoverage.unknown;
  const unknownSpace = copy(scene);
  unknownSpace.unknown = [{name: 'unobserved-floor-cell', centre: [0, .1, 0], size: [1, .2, 1], provenance: 'unknown'}];
  for (const incomplete of [missingCoverage, unknownSpace]) {
    assert.throws(() => coordinationFromScene(incomplete, digest(JSON.stringify(incomplete))), /unknown or unrecorded space|coverage/i);
  }
  assert.doesNotThrow(() => coordinationFromScene(scene, digest(JSON.stringify(scene))));
});

test('a real IFC reader inventory retains byte identity and GlobalIds, and incomplete IFC geometry is refused', async () => {
  const require = createRequire(new URL('../../brainsnn-r3f-app/package.json', import.meta.url));
  const WebIFC = require('web-ifc');
  const bytes = new Uint8Array(readFileSync(new URL('../../brainsnn-r3f-app/public/world/fixtures/asbuilt-prior.ifc', import.meta.url)));
  const prior = await readIfcPrior(bytes, null, {api: new WebIFC.IfcAPI()});
  const before = JSON.stringify(prior), result = coordinationFromIFC(prior, 'authored-prior.ifc');
  assert.equal(result.source.kind, 'ifc');
  assert.equal(result.source.sha256, digest(bytes));
  assert.deepEqual(result.obstacles.map(o => o.ifcGlobalId), prior.elements.map(e => e.globalId));
  assert.ok(result.obstacles.every(o => o.id === o.ifcGlobalId));
  result.obstacles[0].min[0] -= 1;
  assert.equal(JSON.stringify(prior), before, 'The IFC inventory remains untouched by overlay edits.');
  assert.throws(() => coordinationFromIFC({...prior, skipped: [{id: 'unrepresented-fitting'}]}), /no preview geometry|complete bounded/i);
  const unobserved = copy(prior); unobserved.elements[0].provenance = 'unknown';
  assert.throws(() => coordinationFromIFC(unobserved), /unobserved space|coverage/i);
});

test('the authored example exposes its beam and crossing-service issues without claiming a measured source', async () => {
  const example = await coordinationExample(), report = checkCoordination(example);
  assert.equal(example.source.kind, 'authored');
  assert.match(example.source.scaleStatus, /Authored/);
  assert.deepEqual(report.issues.map(i => [i.kind, i.routeId, i.otherId]),
    [['hard-clash', 'duct-1', 'beam-1'], ['hard-clash', 'duct-1', 'water-1']]);
  const view = coordinationParts(example);
  assert.ok(view.parts.some(p => p.componentId === 'obstacle:beam-1'));
  assert.ok(view.parts.some(p => p.routeId === 'duct-1'));
  assert.deepEqual(view.frame.min, example.bounds.min);
  assert.deepEqual(view.frame.max, example.bounds.max);
});

test('rendered component identities cannot confuse an obstacle with a route segment or a longer route ID', () => {
  const rendered = coordinationParts(model({
    obstacles: [obstacle('duct--0', [4, 0, 1], [5, 1, 2])],
    routes: [route('duct'), route('duct--branch', [[1, 3, 6], [9, 3, 6]])],
  })).parts;
  assert.equal(new Set(rendered.map(p => p.componentId)).size, 3);
  const building = rendered.find(p => !p.routeId);
  assert.equal(building.componentId, 'obstacle:duct--0');
  assert.equal(rendered.find(p => p.componentId === 'route:duct:0').routeId, 'duct');
  assert.equal(rendered.find(p => p.componentId === 'route:duct--branch:0').routeId, 'duct--branch');
});

test('the example can route a thick duct around both the beam and water without a short-riser self-clash', async () => {
  const example = await coordinationExample(), before = copy(example);
  const proposal = proposeReroute(example, 'duct-1');
  // A shortest grid path previously stepped up twice, with a 0.26 m riser
  // between horizontal sections of a 0.30 m duct. Those sections overlapped.
  // The example has enough room above the beam for a clear, longer detour.
  assert.equal(proposal.status, 'proposal', proposal.reason);
  const accepted = acceptReroute(example, proposal);
  assert.equal(checkCoordination(accepted).issues.length, 0);
  assert.deepEqual(accepted.routes[0].points[0], example.routes[0].points[0]);
  assert.deepEqual(accepted.routes[0].points.at(-1), example.routes[0].points.at(-1));
  assert.deepEqual(accepted.routes.slice(1), example.routes.slice(1));
  assert.deepEqual(accepted.obstacles, example.obstacles);
  assert.deepEqual(accepted.source, example.source);
  assert.deepEqual(example, before);
});
