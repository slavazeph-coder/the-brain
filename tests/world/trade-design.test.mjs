import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {normalizeCoordination, checkCoordination} from '../../brainsnn-r3f-app/public/world/trade-coordination.mjs';
import {
  DESIGN_ROLES, REVIEW_ROLES, DESIGN_LIMITS, blankTradeContext, normalizeTradeContext,
  prepareTradeDesign, checkTradeSemantics, validateDesignerOutput, applyDesignerOutput,
  validateTradeCritique, validateTradeRun, localTradeDesign, tradeDesignExample,
  tradeModelSha256, tradeDesignCanonical, tradeDesignSha256,
} from '../../brainsnn-r3f-app/public/world/trade-design.mjs';

const clone = value => structuredClone(value);
const proof = (locator = 'Authored requirement') => ({label: 'Authored unit fixture', sha256: 'a'.repeat(64), locator});
const absentEvidence = () => ({label: '', sha256: null, locator: ''});
const output = operations => ({summary: 'A bounded proposed design.', operations, requests: [], questions: []});
const ruleCheck = (report, id) => report.checks.find(check => check.ruleId === id);

function simple({role = 'hvac', service = 'supply-air', start = [1, 2, 5], end = [9, 2, 5], obstacles = []} = {}) {
  const model = normalizeCoordination({schema: 'brainsnn.trade-coordination.v1', name: 'Authored bounded model',
    source: {kind: 'authored', name: 'Unit geometry', sha256: 'a'.repeat(64), revision: 0,
      units: 'm', coordinateFrame: 'right-handed-y-up', scaleStatus: 'Authored, unverified'},
    bounds: {min: [0, 0, 0], max: [10, 4, 10]}, obstacles, routes: [], currency: 'CAD', review: {}});
  const context = blankTradeContext(model);
  context.equipment = [
    {id: 'source-equipment', name: 'Source equipment', kind: 'service-source', componentId: null, evidence: proof()},
    {id: 'terminal-equipment', name: 'Terminal equipment', kind: 'service-terminal', componentId: null, evidence: proof()},
  ];
  context.ports = [
    {id: 'source-port', name: 'Source connection', equipmentId: 'source-equipment', trade: DESIGN_ROLES[role].trade, service, point: start},
    {id: 'terminal-port', name: 'Terminal connection', equipmentId: 'terminal-equipment', trade: DESIGN_ROLES[role].trade, service, point: end},
  ];
  context.connections = [{id: 'connection', name: 'Entered connection', role, fromPortId: 'source-port', toPortId: 'terminal-port',
    routeId: 'design-route', width: .2, height: .2, clearance: .1, unitCost: null}];
  return {model, context, roles: [role], brief: 'Test only the entered connection.'};
}

function addRoute(design, points = design.context.ports.map(port => clone(port.point))) {
  const connection = design.context.connections[0];
  design.model.routes.push({id: connection.routeId, name: connection.name, trade: DESIGN_ROLES[connection.role].trade,
    points, width: connection.width, height: connection.height, clearance: connection.clearance, locked: false, unitCost: connection.unitCost});
  return design;
}

test('prepared inputs bind every model, context, brief and selected-role value without mutating their source', async () => {
  const source = simple(), before = clone(source), prepared = await prepareTradeDesign(source);
  assert.deepEqual(source, before);
  assert.equal(prepared.modelSha256, createHash('sha256').update(JSON.stringify(prepared.model)).digest('hex'));
  assert.equal(prepared.contextSha256, createHash('sha256').update(tradeDesignCanonical(prepared.context)).digest('hex'));
  assert.equal(tradeDesignSha256({b: 2, a: 1}), tradeDesignSha256({a: 1, b: 2}));
  for (const change of [
    value => { value.brief = 'A different brief'; },
    value => { value.context.ports[1].point[0] -= 1; },
    value => { value.context.equipment[0].evidence.locator = 'Different source page'; },
    value => { value.model.review.notes = 'New reviewed constraint'; },
    value => { value.roles = ['hvac', 'power']; },
  ]) {
    const next = clone(source); change(next);
    assert.notEqual((await prepareTradeDesign(next)).inputSha256, prepared.inputSha256);
  }
  prepared.context.ports[0].point[0] += .1;
  assert.throws(() => applyDesignerOutput(prepared, prepared.model, 'hvac', output([])), /stale|modified/);
});

test('context rejects unknown fields, references, ownership, mismatched source and nonfinite geometry', () => {
  const source = simple();
  const invalid = [
    value => { value.sourceSha256 = 'b'.repeat(64); },
    value => { value.sourceRevision = 1; },
    value => { value.approved = true; },
    value => { value.equipment[0].componentId = 'absent-wall'; },
    value => { value.ports[0].equipmentId = 'absent-equipment'; },
    value => { value.ports[0].service = ['supply-air']; },
    value => { value.connections[0].role = ['hvac']; },
    value => { value.connections[0].role = 'gas'; },
    value => { value.ports[0].point[0] = 100; },
    value => { value.ports[0].point[0] = NaN; },
    value => { value.connections[0].width = Infinity; },
    value => { value.connections[0].unitCost = -1; },
    value => { value.connections[0].toPortId = value.connections[0].fromPortId; },
    value => { value.ports[1].service = 'hot-water'; },
    value => { value.equipment[0].name = '\ud800'; },
    value => { value.ports[0].id = value.equipment[0].id; },
    value => { value.connections.push({...value.connections[0], id: 'another-connection'}); },
  ];
  for (const change of invalid) {
    const value = clone(source.context); change(value);
    assert.throws(() => normalizeTradeContext(source.model, value));
  }
  assert.deepEqual(normalizeTradeContext(source.model, source.context), source.context);
});

test('equipment ports must be external and route IDs cannot replace source elements', () => {
  const source = simple({obstacles: [{id: 'equipment-box', name: 'Equipment', min: [.5, 1, 4], max: [1.5, 3, 6]}]});
  source.context.equipment[0].componentId = 'equipment-box';
  assert.throws(() => normalizeTradeContext(source.model, source.context), /external/);
  source.context.ports[0].point = [1.8, 2, 5];
  assert.doesNotThrow(() => normalizeTradeContext(source.model, source.context));
  source.context.connections[0].routeId = 'equipment-box';
  assert.throws(() => normalizeTradeContext(source.model, source.context), /replace a source obstacle/);
});

test('route dimension/rate changes require explicit context reconciliation instead of being silently reset', async () => {
  const source = addRoute(simple());
  for (const [field, value] of [['width', .3], ['height', .4], ['clearance', .2], ['unitCost', 0]]) {
    const changed = clone(source); changed.model.routes[0][field] = value;
    await assert.rejects(prepareTradeDesign(changed), /dimensions|rate|match/);
  }
  source.context.connections[0].unitCost = 0;
  source.model.routes[0].unitCost = 0;
  const input = await prepareTradeDesign(source), report = await localTradeDesign(input);
  assert.equal(report.model.routes[0].unitCost, 0);
  assert.equal(report.geometry.totals.unpricedRoutes, 0);
});

test('the authored restaurant exposes all three semantic issues and resolves only the actual route-solvable ones', async () => {
  const source = await tradeDesignExample(), before = clone(source), input = await prepareTradeDesign(source);
  const initial = checkTradeSemantics(source.model, source.context);
  assert.deepEqual(initial.findings.map(row => row.ruleId), ['hot-water-limit', 'drain-freeze', 'sprinkler-volume']);
  assert.equal(ruleCheck(initial, 'hot-water-limit').actualLengthM, 11);
  assert.deepEqual(ruleCheck(initial, 'drain-freeze').coldZoneIds, ['cold-zone']);
  assert.deepEqual(ruleCheck(initial, 'sprinkler-volume').obstacleIds, ['beam-source']);
  const report = await localTradeDesign(input);
  assert.equal(report.execution.callCount, 0);
  assert.equal(report.execution.identityStatus, 'deterministic-local-execution');
  assert.deepEqual(report.stages.map(stage => stage.role), Object.keys(DESIGN_ROLES));
  assert.ok(report.stages.every(stage => stage.execution === 'deterministic' && stage.callIndex === null));
  assert.deepEqual(report.stages.flatMap(stage => stage.toolResults.filter(tool => tool.status === 'applied').map(tool => tool.connectionId)),
    ['water-connection', 'drainage-connection']);
  assert.equal(report.geometry.totals.openIssues, 0);
  assert.equal(ruleCheck(report.semantics, 'hot-water-limit').actualLengthM, 7);
  assert.equal(ruleCheck(report.semantics, 'drain-freeze').status, 'pass');
  assert.deepEqual(report.semantics.findings.map(row => row.ruleId), ['sprinkler-volume']);
  assert.equal(report.codeCompliance, 'not-assessed');
  assert.equal(report.reviews.length, 0, 'A local run cannot fabricate three model reviewers.');
  assert.deepEqual(source, before);
  assert.deepEqual(report.model.obstacles, source.model.obstacles);
});

test('a sprinkler beam obstruction resolves only after explicit source-bound head/volume and route endpoint edits', async () => {
  const source = await tradeDesignExample(), input = await prepareTradeDesign(source), report = await localTradeDesign(input);
  const context = clone(input.context), model = clone(report.model);
  context.ports.find(port => port.id === 'fire-terminal-port').point = [11, 4.5, 12];
  const rule = context.rules.find(rule => rule.id === 'sprinkler-volume');
  rule.min = [10.5, 3, 11.5]; rule.max = [11.5, 4.4, 12.5];
  const disconnected = checkTradeSemantics(model, context);
  assert.equal(disconnected.checks.find(row => row.id === 'connection:fire-connection').status, 'fail');
  model.routes.find(route => route.id === 'fire-route').points.at(-1)[0] = 11;
  const checked = checkTradeSemantics(model, context);
  assert.equal(checked.totals.failed, 0);
  assert.equal(checked.totals.notEvaluated, 0);
  assert.equal(checked.codeCompliance, 'not-assessed');
  const changed = await prepareTradeDesign({model, context});
  await assert.rejects(validateTradeRun(changed, report), /different inputs/);
});

test('missing routes, endpoint mismatches and absent rule evidence stay not evaluated', async () => {
  const source = simple({role: 'water', service: 'hot-water'});
  source.context.rules.push({id: 'length', type: 'maximum-length', connectionId: 'connection', maxLengthM: 9, evidence: proof()});
  const noRoute = checkTradeSemantics(source.model, source.context);
  assert.equal(ruleCheck(noRoute, 'length').status, 'not-evaluated');
  addRoute(source);
  source.model.routes[0].points[1][0] = 8;
  const wrongEnd = checkTradeSemantics(source.model, source.context);
  assert.equal(wrongEnd.checks[0].status, 'fail');
  assert.equal(ruleCheck(wrongEnd, 'length').status, 'not-evaluated');
  source.model.routes[0].points[1][0] = 9;
  source.context.rules[0].evidence = absentEvidence();
  assert.equal(ruleCheck(checkTradeSemantics(source.model, source.context), 'length').status, 'not-evaluated');
});

test('temperature and protection gaps never turn cold exposure into an evaluated pass', async () => {
  const source = await tradeDesignExample();
  const freeze = source.context.rules.find(rule => rule.id === 'drain-freeze');
  for (const protection of ['unknown', 'reviewed']) {
    freeze.protection = protection;
    assert.equal(ruleCheck(checkTradeSemantics(source.model, source.context), freeze.id).status, 'not-evaluated');
  }
  freeze.protectionEvidence = proof('Explicit protection design review, still unverified');
  assert.equal(ruleCheck(checkTradeSemantics(source.model, source.context), freeze.id).status, 'pass');
  source.context.zones[0].temperatureC = null;
  assert.equal(ruleCheck(checkTradeSemantics(source.model, source.context), freeze.id).status, 'not-evaluated');
  source.context.zones[0].temperatureC = -18; source.context.zones[0].evidence = absentEvidence();
  assert.equal(ruleCheck(checkTradeSemantics(source.model, source.context), freeze.id).status, 'not-evaluated');
});

test('gravity checks every segment, catching a rise or level leg despite sufficient total fall', async () => {
  const source = addRoute(simple({role: 'drainage', service: 'gravity-drain', start: [1, 2, 5], end: [9, 1, 5]}));
  source.context.rules.push({id: 'gravity', type: 'gravity-fall', connectionId: 'connection', minSlope: .02, evidence: proof()});
  for (const middle of [[5, 2, 5], [5, 2.1, 5], [5, 1.01, 5]]) {
    source.model.routes[0].points = [[1, 2, 5], middle, [9, 1, 5]];
    assert.equal(ruleCheck(checkTradeSemantics(source.model, source.context), 'gravity').status, 'fail');
    const input = await prepareTradeDesign(source);
    assert.throws(() => validateDesignerOutput(input, input.model, 'drainage', output([
      {connectionId: 'connection', method: 'route', points: source.model.routes[0].points},
    ])), /continuous gravity fall/);
  }
  source.model.routes[0].points = [[1, 2, 5], [1, 1.5, 5], [9, 1, 5]];
  assert.equal(ruleCheck(checkTradeSemantics(source.model, source.context), 'gravity').status, 'pass', 'A downward vertical drop is allowed.');
});

test('new entered connections become actual bounded routes, with exact port endpoints and unchanged source', async () => {
  const source = simple(), input = await prepareTradeDesign(source), before = clone(input);
  const applied = applyDesignerOutput(input, input.model, 'hvac', output([{connectionId: 'connection', method: 'reroute'}]));
  assert.equal(applied.toolResults[0].status, 'applied');
  assert.equal(applied.model.routes.length, 1);
  assert.deepEqual(applied.model.routes[0].points, source.context.ports.map(port => port.point));
  assert.deepEqual(applied.model.obstacles, input.model.obstacles);
  assert.deepEqual(applied.model.source, input.model.source);
  assert.deepEqual(input, before);
  assert.equal(applied.toolResults[0].inputModelSha256, input.modelSha256);
  assert.equal(applied.toolResults[0].outputModelSha256, tradeModelSha256(applied.model));
});

test('real rerouting respects original complete-height no-go geometry and never deletes a blocker', async () => {
  const source = simple({obstacles: [{id: 'no-go', name: 'Unobserved full-height region', min: [4, 0, 0], max: [6, 4, 10]}]});
  const input = await prepareTradeDesign(source);
  const applied = applyDesignerOutput(input, input.model, 'hvac', output([{connectionId: 'connection', method: 'reroute'}]));
  assert.equal(applied.toolResults[0].status, 'unresolved');
  assert.deepEqual(applied.model, input.model);
  assert.deepEqual(applied.toolResults[0].points, []);
  assert.equal(applied.toolResults[0].inputModelSha256, applied.toolResults[0].outputModelSha256);
});

test('entered protected volumes constrain real search, while explicit colliding paths remain unresolved', async () => {
  const source = simple();
  source.context.rules.push({id: 'protected', type: 'protected-volume', portId: 'terminal-port', min: [4, 0, 4], max: [6, 4, 6], excludeConnectionIds: [], evidence: proof()});
  const input = await prepareTradeDesign(source);
  const direct = applyDesignerOutput(input, input.model, 'hvac', output([{connectionId: 'connection', method: 'route', points: [[1, 2, 5], [9, 2, 5]]}]));
  assert.equal(direct.toolResults[0].status, 'unresolved');
  const rerouted = applyDesignerOutput(input, input.model, 'hvac', output([{connectionId: 'connection', method: 'reroute'}]));
  assert.equal(rerouted.toolResults[0].status, 'applied');
  assert.equal(ruleCheck(checkTradeSemantics(rerouted.model, input.context), 'protected').status, 'pass');
  assert.ok(rerouted.model.routes[0].points.some(point => point[2] < 3.8 || point[2] > 6.2));
  assert.deepEqual(rerouted.model.obstacles, [], 'Temporary search constraints never become fabricated source geometry.');
});

test('designer proposals cannot change another trade, locks, entered dimensions, endpoints, or arbitrary fields', async () => {
  const source = await tradeDesignExample(), input = await prepareTradeDesign(source);
  for (const bad of [
    output([{connectionId: 'gas-connection', method: 'reroute'}]),
    output([{connectionId: 'absent', method: 'reroute'}]),
    output([{connectionId: 'water-connection', method: 'execute', code: 'return true'}]),
    output([{connectionId: 'water-connection', method: 'reroute', width: .01}]),
    output([{connectionId: 'water-connection', method: 'route', points: [[1, 1.5, 8], [9, 1.5, 8]]}]),
    {...output([]), approved: true},
  ]) assert.throws(() => validateDesignerOutput(input, input.model, 'water', bad));
  const locked = clone(source); locked.model.routes.find(route => route.id === 'water-route').locked = true;
  const lockedInput = await prepareTradeDesign(locked);
  assert.throws(() => validateDesignerOutput(lockedInput, lockedInput.model, 'water', output([{connectionId: 'water-connection', method: 'reroute'}])), /locked/);
  const local = await localTradeDesign(lockedInput);
  assert.deepEqual(local.model.routes.find(route => route.id === 'water-route'), lockedInput.model.routes.find(route => route.id === 'water-route'));
});

test('working copies cannot smuggle source changes, unrelated route changes, new unknown routes or sizing edits', async () => {
  const input = await prepareTradeDesign(await tradeDesignExample());
  for (const change of [
    model => { model.obstacles[0].min[0] -= 1; },
    model => { model.review.notes = 'Changed outside the input'; },
    model => { model.routes[0].name = 'Renamed by a tool'; },
    model => { model.routes[0].width = .1; },
    model => { model.routes.push({...model.routes[0], id: 'undeclared-route'}); },
    model => { model.routes.pop(); },
  ]) {
    const model = clone(input.model); change(model);
    assert.throws(() => applyDesignerOutput(input, model, 'water', output([])));
  }
  const selected = await prepareTradeDesign({...await tradeDesignExample(), roles: ['water']});
  const outsideScope = clone(selected.model);
  outsideScope.routes.find(route => route.id === 'gas-route').points[0][2] += .1;
  assert.throws(() => applyDesignerOutput(selected, outsideScope, 'water', output([])), /unrelated/);
});

test('local drainage without evidence or a valid falling line stays unresolved with no fake route', async () => {
  for (const [end, rule] of [[[9, 1, 5], false], [[9, 2, 5], true], [[9, 3, 5], true]]) {
    const source = simple({role: 'drainage', service: 'gravity-drain', start: [1, 2, 5], end});
    if (rule) source.context.rules.push({id: 'fall', type: 'gravity-fall', connectionId: 'connection', minSlope: .02, evidence: proof()});
    const input = await prepareTradeDesign(source), report = await localTradeDesign(input);
    assert.deepEqual(report.model.routes, []);
    assert.deepEqual(report.stages[0].toolResults, []);
    assert.ok(report.stages[0].output.questions.length);
    assert.ok(report.semantics.totals.notEvaluated > 0);
    assert.throws(() => validateDesignerOutput(input, input.model, 'drainage', output([{connectionId: 'connection', method: 'reroute'}])), /Drainage/);
  }
});

test('cross-trade dialogue is bounded, referenced, and does not itself edit another trade', async () => {
  const input = await prepareTradeDesign(await tradeDesignExample());
  const request = {toRole: 'gas', connectionIds: ['gas-connection'], message: 'Please review the entered gas route near this service.'};
  const raw = {...output([]), requests: [request]};
  assert.deepEqual(validateDesignerOutput(input, input.model, 'water', raw), raw);
  assert.deepEqual(applyDesignerOutput(input, input.model, 'water', raw).model, input.model);
  for (const bad of [
    {...request, toRole: 'water'}, {...request, connectionIds: ['water-connection']},
    {...request, connectionIds: ['missing']}, {...request, connectionIds: []},
  ]) assert.throws(() => validateDesignerOutput(input, input.model, 'water', {...output([]), requests: [bad]}));
});

test('reviewer commentary cannot replace deterministic checks or cite nonexistent rules and connections', async () => {
  const input = await prepareTradeDesign(await tradeDesignExample());
  const raw = {summary: 'Review the beam obstruction.', findings: [{severity: 'blocker', message: 'The entered volume is obstructed.',
    connectionIds: ['fire-connection'], ruleIds: ['sprinkler-volume']}], needsRevision: false};
  assert.equal(validateTradeCritique(input, input.model, raw).needsRevision, true);
  for (const bad of [
    {...raw, codeCompliance: 'approved'}, {...raw, findings: [{...raw.findings[0], ruleIds: ['imagined-code']}]},
    {...raw, findings: [{...raw.findings[0], connectionIds: ['imagined-service']}]},
    {...raw, findings: [{...raw.findings[0], severity: 'approved'}]}, {...raw, needsRevision: 'yes'},
  ]) assert.throws(() => validateTradeCritique(input, input.model, bad));
});

async function providerReceipt(input) {
  // This is explicitly an authored provider-contract fixture, not a provider run.
  const local = await localTradeDesign(input), report = clone(local), at = '2026-12-02T12:00:00.000Z';
  report.execution = {mode: 'ai-team', provider: 'authored-test-provider', model: 'configured-test-model',
    identityStatus: 'configured-provider-declaration', callCount: local.stages.length + 3,
    maxCalls: 11, startedAt: at, completedAt: at};
  report.stages.forEach((stage, index) => {
    Object.assign(stage, {id: 'call-' + (index + 1), execution: 'provider', callIndex: index + 1,
      provider: report.execution.provider, model: 'test-model-version-1', startedAt: at, completedAt: at});
    stage.output.summary = 'Authored provider-contract fixture output.';
  });
  for (const role of Object.keys(REVIEW_ROLES)) {
    const critique = {summary: 'Authored reviewer contract fixture; no external model was called.', findings: [], needsRevision: false};
    const callIndex = report.stages.length + 1;
    report.stages.push({id: 'call-' + callIndex, kind: 'reviewer', role, revision: false,
      inputModelSha256: report.candidateModelSha256, outputModelSha256: report.candidateModelSha256,
      output: critique, toolResults: [], execution: 'provider', callIndex, provider: report.execution.provider,
      model: 'test-model-version-1', startedAt: at, completedAt: at});
    report.reviews.push({role, modelSha256: report.candidateModelSha256, output: clone(critique)});
  }
  return report;
}

test('portable local receipts replay real tools and reject forged hashes, results, stages and approval claims', async () => {
  const input = await prepareTradeDesign(await tradeDesignExample()), report = await localTradeDesign(input);
  assert.deepEqual(await validateTradeRun(input, report), report);
  for (const change of [
    row => { row.inputSha256 = 'b'.repeat(64); },
    row => { row.baseModelSha256 = 'b'.repeat(64); },
    row => { row.contextSha256 = 'b'.repeat(64); },
    row => { row.candidateModelSha256 = 'b'.repeat(64); },
    row => { row.model.routes[0].points[0][0] += 1; },
    row => { row.geometry.totals.openIssues = 99; },
    row => { row.semantics.findings = []; },
    row => { row.stages[0].toolResults[0].status = 'applied'; },
    row => { row.stages[0].output.summary = 'Pretend the local planner did other work'; },
    row => { row.stages[0].inputModelSha256 = 'b'.repeat(64); },
    row => { row.stages[0].outputModelSha256 = 'b'.repeat(64); },
    row => { row.stages.pop(); },
    row => { row.execution.callCount = 7; },
    row => { row.codeCompliance = 'approved'; },
    row => { row.approved = true; },
  ]) {
    const changed = clone(report); change(changed);
    await assert.rejects(validateTradeRun(input, changed));
  }
  assert.deepEqual(report.model.obstacles, input.model.obstacles);
});

test('provider receipts bind three independent final reviews to the same candidate and keep identity explicitly declared', async () => {
  const input = await prepareTradeDesign(await tradeDesignExample()), report = await providerReceipt(input);
  assert.deepEqual(await validateTradeRun(input, report), report);
  assert.equal(report.execution.callCount, 10);
  assert.equal(report.execution.identityStatus, 'configured-provider-declaration');
  assert.equal(report.semantics.totals.failed, 1, 'Reviewer commentary cannot erase the deterministic beam finding.');
  for (const change of [
    row => { row.stages.at(-1).role = 'geometry'; },
    row => { row.stages.at(-1).inputModelSha256 = input.modelSha256; },
    row => { row.stages.at(-1).toolResults = [{status: 'approved'}]; },
    row => { row.stages.at(-1).callIndex = 1; },
    row => { row.execution.callCount = 3; },
    row => { row.execution.maxCalls = 9; },
    row => { row.execution.identityStatus = 'provider-attested'; },
    row => { row.stages[0].provider = 'other-provider'; },
    row => { row.stages[0].model = 'a model with unsupported characters'; },
    row => { row.stages[1].startedAt = '2020-01-01T00:00:00Z'; },
    row => { row.stages.splice(-1, 1); row.execution.callCount--; row.reviews.pop(); },
    row => { row.reviews[0].output.needsRevision = true; },
  ]) {
    const changed = clone(report); change(changed);
    await assert.rejects(validateTradeRun(input, changed));
  }
});

test('one bounded designer revision may precede final reviews, but cannot run after them or exceed the call cap', async () => {
  const input = await prepareTradeDesign(await tradeDesignExample()), report = await providerReceipt(input);
  const index = Object.keys(DESIGN_ROLES).length, designerOutput = output([{connectionId: 'water-connection', method: 'reroute'}]);
  const applied = applyDesignerOutput(input, report.model, 'water', designerOutput), at = report.execution.startedAt;
  assert.deepEqual(applied.model, report.model);
  report.stages.splice(index, 0, {id: 'revision', kind: 'designer', role: 'water', revision: true,
    inputModelSha256: report.candidateModelSha256, outputModelSha256: report.candidateModelSha256,
    output: designerOutput, toolResults: applied.toolResults, execution: 'provider', callIndex: index + 1,
    provider: report.execution.provider, model: report.execution.model, startedAt: at, completedAt: at});
  report.stages.forEach((stage, i) => { stage.callIndex = i + 1; }); report.execution.callCount++;
  assert.equal(report.execution.callCount, 11);
  await assert.doesNotReject(() => validateTradeRun(input, report));
  const late = clone(report), revision = late.stages.splice(index, 1)[0]; late.stages.push(revision);
  late.stages.forEach((stage, i) => { stage.callIndex = i + 1; });
  await assert.rejects(validateTradeRun(input, late), /before independent final reviews/);
});

test('bounded lists and rules reject excess work before geometry search or provider dispatch', async () => {
  const source = simple();
  const oversized = clone(source.context); oversized.rules = Array.from({length: DESIGN_LIMITS.rules + 1}, (_, i) =>
    ({id: 'r' + i, type: 'maximum-length', connectionId: 'connection', maxLengthM: 10, evidence: proof()}));
  assert.throws(() => normalizeTradeContext(source.model, oversized), /at most/);
  const input = await prepareTradeDesign(source);
  assert.throws(() => validateDesignerOutput(input, input.model, 'hvac', output(
    Array.from({length: 49}, () => ({connectionId: 'connection', method: 'reroute'})))), /at most/);
  const tooLarge = {...source.context, untrustedPadding: 'x'.repeat(DESIGN_LIMITS.contextBytes)};
  assert.throws(() => normalizeTradeContext(source.model, tooLarge), /byte limit/);
  await assert.rejects(prepareTradeDesign({...source, roles: []}), /Select/);
  await assert.rejects(prepareTradeDesign({...source, roles: ['hvac', 'hvac']}), /unique/);
  assert.equal(checkCoordination(input.model).totals.openIssues, 0);
});
