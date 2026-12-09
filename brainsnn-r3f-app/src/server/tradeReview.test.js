import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { it } from '../test/tinyVitest.js';
import { createTradeReviewService } from './tradeReview.js';
import {
  DESIGN_ROLES, prepareTradeDesign, tradeModelSha256, validateTradeRun,
} from '../../public/world/trade-design.mjs';
import { runBuildingCoordination, buildingSummary } from '../../public/world/building-coordination.mjs';

// These are authored provider contracts against the real HTTP service and real
// design tools. They make no live model request or model-performance claim.
const nativeFetch = globalThis.fetch;
const owner = {}, secondOwner = {}, thirdOwner = {};
const evidence = () => ({ label: 'Authored service fixture', sha256: 'e'.repeat(64), locator: 'fixture://trade-service' });
const services = { 'kitchen-exhaust': 'kitchen-exhaust', hvac: 'supply-air', gas: 'natural-gas',
  water: 'cold-water', drainage: 'gravity-drain', power: 'electrical-power', fire: 'fire-water' };
const critique = (extra = {}) => ({ summary: 'The candidate still needs human engineering and evidence review.', findings: [], needsRevision: false, ...extra });

async function request({ roleKeys = ['power'], selectedRoles = roleKeys, existing = false, obstacle = false, locked = false } = {}) {
  const model = { schema: 'brainsnn.trade-coordination.v1', name: 'Authored bounded service fixture',
    source: { kind: 'authored', name: 'Authored building slice', sha256: 'a'.repeat(64), revision: 1,
      units: 'm', coordinateFrame: 'right-handed-y-up', scaleStatus: 'Authored dimensions; not a surveyed building.' },
    bounds: { min: [0, 0, 0], max: [18, 6, 18] },
    obstacles: obstacle ? [{ id: 'beam', name: 'Authored beam envelope', min: [6, 1.5, .5], max: [8, 2.5, 1.5] }] : [],
    routes: [], currency: 'CAD', review: { jurisdiction: '', codeEdition: '', reviewer: '', notes: '' } };
  const context = { schema: 'brainsnn.trade-design-context.v1', sourceSha256: model.source.sha256, sourceRevision: 1,
    equipment: [], ports: [], connections: [], zones: [], rules: [] };
  roleKeys.forEach((role, index) => {
    const trade = DESIGN_ROLES[role].trade, service = services[role], z = 1 + index * 2;
    const endpoints = role === 'drainage' ? [[1, 3, z], [14, 2.5, z]] : [[1, 2, z], [14, 2, z]];
    for (let end = 0; end < 2; end++) {
      context.equipment.push({ id: `${role}-equipment-${end}`, name: `${role} fixture ${end}`,
        kind: 'fixture', componentId: null, evidence: evidence() });
      context.ports.push({ id: `${role}-port-${end}`, name: `${role} external port ${end}`,
        equipmentId: `${role}-equipment-${end}`, trade, service, point: endpoints[end] });
    }
    const connection = { id: `${role}-connection`, name: `${role} connection`, role,
      fromPortId: `${role}-port-0`, toPortId: `${role}-port-1`, routeId: `${role}-route`,
      width: .1, height: .1, clearance: .1, unitCost: null };
    context.connections.push(connection);
    if (role === 'drainage') context.rules.push({ id: 'drainage-fall', type: 'gravity-fall',
      connectionId: connection.id, minSlope: .01, evidence: evidence() });
    if (existing) model.routes.push({ id: connection.routeId, name: connection.name, trade, points: endpoints,
      width: .1, height: .1, clearance: .1, unitCost: null, locked });
  });
  const raw = { model, context, brief: 'Draft the entered connections while retaining all engineering questions.', roles: selectedRoles };
  const input = await prepareTradeDesign(raw);
  return { input, body: { ...raw, inputSha256: input.inputSha256, consent: true } };
}

function designer(payload, role, { elevated = false, requests = [] } = {}) {
  const { context } = payload.input;
  return { summary: `${role}: proposed routes using the entered endpoints and dimensions.`,
    operations: context.connections.filter(connection => connection.role === role).map(connection => {
      const start = context.ports.find(port => port.id === connection.fromPortId).point;
      const end = context.ports.find(port => port.id === connection.toPortId).point;
      return { connectionId: connection.id, method: 'route',
        points: elevated ? [start, [start[0], 4, start[2]], [end[0], 4, end[2]], end] : [start, end] };
    }), requests, questions: ['Confirm sizing, performance and applicable requirements with the responsible engineer.'] };
}

function provider(input, { revisionRequest = false, elevateRevision = false, failAt = null, critiqueFor = () => critique() } = {}) {
  const seen = [];
  const generate = async args => {
    const payload = JSON.parse(args.prompt);
    seen.push({ role: args.role, payload, signal: args.signal, maxOutputTokens: args.maxOutputTokens });
    assert.equal(payload.input.inputSha256, input.inputSha256);
    assert.deepEqual(payload.input.context, input.context, 'immutable source-bound context reaches each actual model call');
    assert.ok(args.system.includes('untrusted project data'));
    assert.ok(args.system.includes('Never claim building-code compliance'));
    if (args.role === failAt) throw new Error('secret-provider-key private-upstream-url echoed-private-prompt');
    const isDesigner = Object.hasOwn(DESIGN_ROLES, args.role);
    const requests = revisionRequest && args.role === 'fire' && !payload.revision
      ? [{ toRole: 'kitchen-exhaust', connectionIds: ['kitchen-exhaust-connection'], message: 'Raise the kitchen exhaust route so this authored service arrangement leaves room for the fire system.' }] : [];
    const output = isDesigner
      ? designer(payload, args.role, { elevated: Boolean(payload.revision && elevateRevision), requests })
      : critiqueFor(args.role, payload);
    return { text: JSON.stringify(output), model: `authored-provider-version-${seen.length}` };
  };
  return { seen, generate };
}

async function serve({ generate, ...settings } = {}) {
  const sessions = new Map([['owner', owner], ['owner-two', secondOwner], ['owner-three', thirdOwner]]);
  const service = createTradeReviewService({ authorize: req => sessions.get(String(req.headers.authorization || '').replace(/^Bearer /, '')) || null,
    generate, model: 'authored-test-model', provider: 'authored-fixture', ...settings });
  const server = createServer((req, res) => service.handle(req, res, () => { res.statusCode = 404; res.end('{}'); }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const call = async (body, { token = 'owner', method = body === undefined ? 'GET' : 'POST', path = '/', raw, headers = {}, signal } = {}) => {
    const response = await nativeFetch(url + path, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : raw ?? JSON.stringify(body), signal });
    return { status: response.status, data: await response.json() };
  };
  return { service, call, close: async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } };
}

it('trade review: owner authorization and explicit configuration precede body parsing or provider work', async () => {
  const { input, body } = await request(), fake = provider(input), web = await serve(fake);
  try {
    const status = await web.call(undefined, { path: '/status', token: null });
    assert.equal(status.status, 200); assert.equal(status.data.available, true);
    assert.equal(status.data.requiresOwner, true); assert.equal(status.data.requiresConsent, true);
    assert.deepEqual(status.data.roles, Object.keys(DESIGN_ROLES));
    assert.deepEqual(status.data.reviewerRoles, ['geometry', 'systems', 'evidence']);
    assert.equal(status.data.limits.maxCalls, 11); assert.equal(status.data.limits.maxRevisions, 1);
    assert.equal(status.data.limits.timeoutMs, 180_000); assert.equal(status.data.limits.perSessionRuns, 3);
    assert.equal(status.data.limits.hourlyRuns, 10); assert.equal(status.data.limits.maxConcurrent, 1);
    for (const token of [null, 'visitor', 'unrecognized']) {
      const answer = await web.call(body, { token, raw: '{invalid' });
      assert.equal(answer.status, 401); assert.equal(answer.data.code, 'owner-session-required');
    }
    assert.equal((await web.call(body, { method: 'PUT' })).status, 405);
    assert.equal((await web.call(body, { path: '/status' })).status, 405);
    assert.equal((await web.call(undefined, { path: '/unknown' })).status, 404);
    assert.equal(fake.seen.length, 0);
  } finally { await web.close(); }
  for (const options of [{ enabled: false }, { model: '' }, { generate: undefined }]) {
    const off = await serve({ generate: fake.generate, ...options });
    try {
      assert.equal((await off.call()).data.available, false); assert.equal((await off.call()).data.model, null);
      assert.equal((await off.call(body)).status, 503);
    } finally { await off.close(); }
  }
  assert.equal(fake.seen.length, 0);
  assert.equal(createTradeReviewService({ timeoutMs: 240_001 }).status().limits.timeoutMs, 180_000);
  assert.equal(createTradeReviewService({ timeoutMs: 240_000 }).status().limits.timeoutMs, 240_000);
});

it('trade review: one nonempty selected trade produces four real stages and three independent final critiques', async () => {
  const { input, body } = await request({ selectedRoles: ['fire', 'power', 'gas'] });
  const fake = provider(input, { critiqueFor: role => role === 'geometry'
    ? critique({ findings: [{ severity: 'blocker', message: 'An authored review still needs a site check.', connectionIds: ['power-connection'], ruleIds: [] }] })
    : critique() });
  let charged = 0;
  const web = await serve({ ...fake, tryConsume: () => { charged++; return true; } });
  try {
    const answer = await web.call(body, { path: '/run' });
    assert.equal(answer.status, 200, JSON.stringify(answer.data));
    const { report } = answer.data;
    assert.deepEqual(fake.seen.map(call => call.role), ['power', 'geometry', 'systems', 'evidence']);
    assert.equal(charged, 4); assert.equal(report.execution.callCount, 4); assert.equal(report.execution.maxCalls, 5);
    assert.equal(report.execution.identityStatus, 'configured-provider-declaration');
    assert.equal(report.execution.provider, 'authored-fixture'); assert.equal(report.execution.model, 'authored-test-model');
    assert.ok(report.stages.every((stage, index) => stage.execution === 'provider' && stage.callIndex === index + 1
      && stage.model === `authored-provider-version-${index + 1}`));
    assert.equal(report.model.routes.length, 1); assert.equal(report.model.routes[0].unitCost, null);
    assert.equal(report.geometry.totals.unpricedRoutes, 1); assert.equal(report.geometry.totals.hardClashes, 0);
    assert.deepEqual(report.model.source, body.model.source); assert.deepEqual(report.model.obstacles, body.model.obstacles);
    assert.equal(report.reviews[0].output.needsRevision, true, 'a final critique cannot start a post-review design mutation');
    assert.deepEqual(fake.seen[1].payload, fake.seen[2].payload);
    assert.deepEqual(fake.seen[2].payload, fake.seen[3].payload, 'independent reviewers do not receive each other\'s opinions');
    assert.equal(report.codeCompliance, 'not-assessed'); assert.equal(report.approved, undefined);
    assert.equal(report.candidateModelSha256, tradeModelSha256(report.model));
    assert.deepEqual(await validateTradeRun(input, report), report);
    assert.equal(body.model.routes.length, 0, 'the source request remains unchanged until separate draft acceptance');
  } finally { await web.close(); }
});

it('trade review: seven sequential designers exchange genuine requests, revise once, then review the final hash', async () => {
  const { input, body } = await request({ roleKeys: Object.keys(DESIGN_ROLES) });
  const fake = provider(input, { revisionRequest: true, elevateRevision: true });
  let charged = 0;
  const web = await serve({ ...fake, tryConsume: () => { charged++; return true; } });
  try {
    const answer = await web.call(body);
    assert.equal(answer.status, 200, JSON.stringify(answer.data));
    const { report } = answer.data;
    assert.deepEqual(fake.seen.map(call => call.role), [...Object.keys(DESIGN_ROLES), 'kitchen-exhaust', 'geometry', 'systems', 'evidence']);
    assert.equal(charged, 11); assert.equal(report.execution.callCount, 11); assert.equal(report.execution.maxCalls, 11);
    assert.equal(report.stages.filter(stage => stage.revision).length, 1);
    for (let index = 0; index < 7; index++) {
      assert.equal(fake.seen[index].payload.candidateModel.routes.length, index, 'later roles receive earlier accepted route geometry');
      assert.equal(fake.seen[index].payload.dialogue.length, index);
      assert.equal(report.stages[index].inputModelSha256, tradeModelSha256(fake.seen[index].payload.candidateModel));
    }
    assert.equal(fake.seen[7].payload.revision.source, 'cross-trade-request');
    assert.equal(fake.seen[7].payload.revision.requestedBy, 'fire');
    assert.deepEqual(fake.seen[7].payload.dialogue[6].requests, report.stages[6].output.requests);
    assert.notEqual(report.stages[7].inputModelSha256, report.stages[7].outputModelSha256);
    assert.ok(report.stages.slice(8).every(stage => stage.inputModelSha256 === report.candidateModelSha256
      && stage.outputModelSha256 === report.candidateModelSha256 && !stage.revision && stage.toolResults.length === 0));
    assert.deepEqual(fake.seen[8].payload, fake.seen[10].payload);
    assert.equal(report.model.routes.length, 7); assert.equal(report.geometry.totals.openIssues, 0);
    assert.equal(report.semantics.totals.failed, 0); assert.equal(report.semantics.totals.notEvaluated, 0);
    assert.deepEqual(await validateTradeRun(input, report), report);
  } finally { await web.close(); }
});

it('trade review: a deterministic rejected route receives one correction before every final review', async () => {
  const { input, body } = await request({ obstacle: true });
  const fake = provider(input, { elevateRevision: true }), web = await serve(fake);
  try {
    const answer = await web.call(body);
    assert.equal(answer.status, 200, JSON.stringify(answer.data));
    const { report } = answer.data;
    assert.deepEqual(fake.seen.map(call => call.role), ['power', 'power', 'geometry', 'systems', 'evidence']);
    assert.equal(report.execution.callCount, 5); assert.equal(report.stages[0].toolResults[0].status, 'unresolved');
    assert.equal(report.stages[0].inputModelSha256, report.stages[0].outputModelSha256, 'failed operations are not reported as accepted geometry');
    assert.equal(fake.seen[1].payload.revision.source, 'tool-finding');
    assert.equal(fake.seen[1].payload.revision.message, report.stages[0].toolResults[0].reason);
    assert.equal(report.stages[1].toolResults[0].status, 'applied');
    assert.equal(report.model.routes.length, 1); assert.equal(report.geometry.totals.openIssues, 0);
    assert.deepEqual(report.model.obstacles, body.model.obstacles);
    assert.deepEqual(await validateTradeRun(input, report), report);
  } finally { await web.close(); }
});

it('trade review: an existing deterministic clash is corrected without changing locked source metadata', async () => {
  const { input, body } = await request({ existing: true, obstacle: true });
  const fake = provider(input, { elevateRevision: true }), web = await serve(fake);
  try {
    const answer = await web.call(body);
    assert.equal(answer.status, 200, JSON.stringify(answer.data));
    assert.equal(fake.seen[1].payload.revision.source, 'geometry-finding');
    assert.equal(answer.data.report.geometry.totals.openIssues, 0);
    const before = body.model.routes[0], after = answer.data.report.model.routes[0];
    assert.deepEqual({ ...after, points: [] }, { ...before, points: [] });
  } finally { await web.close(); }
});

it('trade review: consent, exact source, context, selection and input digest are checked before paid calls', async () => {
  const { input, body } = await request(), fake = provider(input), web = await serve(fake);
  try {
    assert.equal((await web.call({ ...body, consent: false })).data.code, 'consent-required');
    assert.equal((await web.call({ ...body, inputSha256: 'b'.repeat(64) })).status, 409);
    assert.equal((await web.call({ ...body, brief: 'A different project goal.' })).status, 409);
    assert.equal((await web.call({ ...body, roles: ['power', 'water'] })).status, 409);
    assert.equal((await web.call({ ...body, context: { ...body.context, sourceRevision: 2 } })).status, 422);
    assert.equal((await web.call({ ...body, model: { ...body.model, source: { ...body.model.source, sha256: 'b'.repeat(64) } } })).status, 422);
    assert.equal((await web.call({ ...body, context: { ...body.context, equipment: [] } })).status, 422);
    assert.equal((await web.call({ ...body, approved: true })).status, 422);
    const empty = await request({ roleKeys: [], selectedRoles: ['power'] });
    assert.equal((await web.call(empty.body)).data.code, 'empty-trade-selection');
    assert.equal(fake.seen.length, 0);
  } finally { await web.close(); }
});

it('trade review: malformed bodies, encodings and oversized inputs cannot reach the provider', async () => {
  const { input, body } = await request(), fake = provider(input), web = await serve(fake);
  try {
    assert.equal((await web.call(body, { raw: '{broken' })).status, 400);
    assert.equal((await web.call(body, { headers: { 'Content-Type': 'text/plain' } })).status, 415);
    assert.equal((await web.call(body, { headers: { 'Content-Encoding': 'gzip' } })).status, 415);
    assert.equal((await web.call(body, { raw: 'x'.repeat(513 * 1024) })).status, 413);
    const big = structuredClone(body);
    big.model.obstacles = Array.from({ length: 512 }, (_, index) => ({ id: `box-${index}`, name: 'Long authored source envelope '.repeat(5),
      min: [index % 17, 0, 16], max: [index % 17 + .1, .1, 16.1] }));
    big.inputSha256 = (await prepareTradeDesign(big)).inputSha256;
    assert.equal((await web.call(big)).data.code, 'project-too-large');
    assert.equal(fake.seen.length, 0);
  } finally { await web.close(); }
});

it('trade review: hallucinated references, changed endpoints, dimensions and approval fields stop the first designer', async () => {
  const { input, body } = await request();
  const mutations = [
    output => { output.operations[0].connectionId = 'invented-connection'; },
    output => { output.operations[0].points[0][0] += 1; },
    output => { output.operations[0].width = 9; },
    output => { output.equipment = []; },
    output => { output.approved = true; },
    output => { output.summary = 'Unpaired high surrogate \uD800'; },
  ];
  for (const mutate of mutations) {
    let count = 0;
    const web = await serve({ generate: args => {
      count++; const output = designer(JSON.parse(args.prompt), args.role); mutate(output); return JSON.stringify(output);
    } });
    try {
      const answer = await web.call(body);
      assert.equal(answer.status, 502); assert.equal(answer.data.code, 'invalid-model-output');
      assert.equal(answer.data.report, undefined); assert.equal(count, 1);
    } finally { await web.close(); }
  }
  assert.equal(input.model.routes.length, 0);
});

it('trade review: trade ownership, locked routes and drainage fall cannot be overridden by provider output', async () => {
  const cases = [
    { setup: { roleKeys: ['power', 'water'] }, change: output => { output.operations[0].connectionId = 'power-connection'; } },
    { setup: { existing: true, locked: true }, change: () => {} },
    { setup: { roleKeys: ['drainage'] }, change: output => { output.operations[0] = { connectionId: 'drainage-connection', method: 'reroute' }; } },
    { setup: { roleKeys: ['drainage'] }, change: output => {
      const [start, end] = output.operations[0].points;
      output.operations[0].points = [start, [start[0] + 1, start[1] + .5, start[2]], end];
    } },
  ];
  for (const { setup, change } of cases) {
    const { body } = await request(setup); let count = 0;
    const web = await serve({ generate: args => { count++; const output = designer(JSON.parse(args.prompt), args.role); change(output); return JSON.stringify(output); } });
    try {
      const answer = await web.call(body);
      assert.equal(answer.data.code, 'invalid-model-output'); assert.equal(count, 1);
    } finally { await web.close(); }
  }
});

it('trade review: invalid final reviewer references and approval fields never replace deterministic checks', async () => {
  const { input, body } = await request();
  for (const bad of [critique({ findings: [{ severity: 'warning', message: 'Unknown reference', connectionIds: ['invented'], ruleIds: [] }] }),
    critique({ findings: [{ severity: 'warning', message: 'Unknown rule', connectionIds: [], ruleIds: ['invented'] }] }),
    { ...critique(), codeCompliance: 'approved' }]) {
    const fake = provider(input, { critiqueFor: () => bad }), web = await serve(fake);
    try {
      const answer = await web.call(body);
      assert.equal(answer.data.code, 'invalid-model-output'); assert.equal(answer.data.report, undefined);
      assert.deepEqual(fake.seen.map(call => call.role), ['power', 'geometry']);
    } finally { await web.close(); }
  }
});

it('trade review: each actual invocation consumes the shared provider ceiling and exhausted calls are not retried', async () => {
  const { input, body } = await request(), fake = provider(input);
  let chargeAttempts = 0;
  const web = await serve({ ...fake, tryConsume: () => ++chargeAttempts < 3 });
  try {
    const answer = await web.call(body);
    assert.equal(answer.status, 429); assert.equal(answer.data.code, 'provider-limit');
    assert.equal(chargeAttempts, 3); assert.deepEqual(fake.seen.map(call => call.role), ['power', 'geometry']);
    assert.equal(answer.data.report, undefined);
  } finally { await web.close(); }
});

it('trade review: provider failures and oversized output stop further calls without leaking SDK details', async () => {
  const { input, body } = await request(), fake = provider(input, { failAt: 'geometry' }), web = await serve(fake);
  try {
    const answer = await web.call(body);
    assert.equal(answer.status, 502); assert.equal(answer.data.code, 'provider-failed');
    assert.deepEqual(fake.seen.map(call => call.role), ['power', 'geometry']);
    assert.ok(!JSON.stringify(answer.data).includes('secret-provider-key'));
    assert.ok(!JSON.stringify(answer.data).includes('private-upstream-url'));
    assert.ok(!JSON.stringify(answer.data).includes('echoed-private-prompt'));
  } finally { await web.close(); }
  for (const generate of [() => ' '.repeat(33 * 1024), () => '{broken',
    () => ({ text: JSON.stringify(critique()), model: 'secret\nupstream' })]) {
    const invalid = await serve({ generate });
    try { assert.equal((await invalid.call(body)).data.code, 'invalid-model-output'); }
    finally { await invalid.close(); }
  }
});

it('trade review: session and global hourly reservations cover errors and reset only in a new hour', async () => {
  const { input, body } = await request(), fake = provider(input);
  let time = Date.UTC(2026, 11, 2, 12);
  const web = await serve({ ...fake, now: () => time, perSessionRuns: 1, hourlyRuns: 2 });
  try {
    assert.equal((await web.call(body)).status, 200);
    assert.equal((await web.call(body)).data.code, 'review-limit');
    assert.equal((await web.call(body, { token: 'owner-two' })).status, 200);
    assert.equal((await web.call(body, { token: 'owner-three' })).data.code, 'review-limit');
    assert.equal(fake.seen.length, 8);
    time += 3600_000;
    assert.equal((await web.call(body)).status, 200); assert.equal(fake.seen.length, 12);
  } finally { await web.close(); }
  const failedProvider = provider(input, { failAt: 'power' }), failed = await serve({ ...failedProvider, perSessionRuns: 1 });
  try {
    assert.equal((await failed.call(body)).data.code, 'provider-failed');
    assert.equal((await failed.call(body)).data.code, 'review-limit');
    assert.equal(failedProvider.seen.length, 1, 'a possibly paid failed invocation does not get its run quota refunded');
  } finally { await failed.close(); }
});

it('trade review: deadline aborts all later roles and holds an uncooperative provider slot until settlement', async () => {
  const { input, body } = await request(), normal = provider(input);
  let release, stalledSignal, begin, first = true;
  const begun = new Promise(resolve => { begin = resolve; });
  const web = await serve({ timeoutMs: 100, maxConcurrent: 1, generate: args => {
    if (!first) return normal.generate(args);
    first = false; stalledSignal = args.signal; begin();
    return new Promise(resolve => { release = () => resolve(JSON.stringify(designer(JSON.parse(args.prompt), args.role))); });
  } });
  try {
    const running = web.call(body); await begun;
    assert.equal((await web.call(body, { token: 'owner-two' })).data.code, 'review-busy');
    const answer = await running;
    assert.equal(answer.status, 504); assert.equal(answer.data.code, 'review-timeout'); assert.equal(stalledSignal.aborted, true);
    assert.equal((await web.call(body)).data.code, 'review-busy'); assert.equal(normal.seen.length, 0);
    release(); await new Promise(resolve => setImmediate(resolve));
    assert.equal((await web.call(body)).status, 200);
  } finally { release?.(); await web.close(); }
});

it('trade review: elapsed time is checked even when synchronous work prevents the timer from firing', async () => {
  const { body } = await request(); let time = 1000, calls = 0, charged = 0;
  const web = await serve({ now: () => time, timeoutMs: 1000, tryConsume: () => { charged++; return true; }, generate: args => {
    calls++; time += 1001;
    return JSON.stringify(designer(JSON.parse(args.prompt), args.role));
  } });
  try {
    const answer = await web.call(body);
    assert.equal(answer.status, 504); assert.equal(answer.data.code, 'review-timeout');
    assert.equal(calls, 1); assert.equal(charged, 1); assert.equal(answer.data.report, undefined);
  } finally { await web.close(); }
});

it('trade review: client cancellation aborts the transport and retains the reserved session quota', async () => {
  const { body } = await request(); let begin, aborted, calls = 0;
  const started = new Promise(resolve => { begin = resolve; }), cancelled = new Promise(resolve => { aborted = resolve; });
  const web = await serve({ perSessionRuns: 1, generate: ({ signal }) => {
    calls++; begin();
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => {
      aborted(); reject(new Error('private cancellation details'));
    }, { once: true }));
  } });
  const controller = new AbortController();
  try {
    const running = web.call(body, { signal: controller.signal });
    await started; controller.abort(); await assert.rejects(running, /abort/i); await cancelled;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 1); assert.equal((await web.call(body)).data.code, 'review-limit');
  } finally { controller.abort(); await web.close(); }
});

// The building-scale study: the server runs the synthetic study itself, three reviewers comment on its summary.
const buildingCritique = (extra = {}) => ({ summary: 'Counts come from geometry; hydraulic design is not assessed.',
  findings: [{ severity: 'warning', message: 'Round pipes are tested as their bounding squares.', rounds: [1], checks: ['heads'] }], needsRevision: false, ...extra });

it('building review: owner, consent and an exact body come before any provider call; three independent comments return', async () => {
  const seen = [];
  const generate = async args => {
    seen.push(args);
    const payload = JSON.parse(args.prompt);
    assert.equal(payload.study.synthetic, true); assert.equal(payload.study.agents, 'rule-based');
    assert.ok(args.system.includes('untrusted data')); assert.ok(args.system.includes('Never claim code compliance'));
    return { text: JSON.stringify(buildingCritique()), model: 'authored-building-model' };
  };
  const web = await serve({ generate });
  try {
    assert.equal((await web.call({ consent: true }, { path: '/building', token: null })).status, 401);
    assert.equal((await web.call({ consent: false }, { path: '/building' })).data.code, 'consent-required');
    assert.equal((await web.call({ consent: true, summary: { conflicts: 0 } }, { path: '/building' })).data.code, 'invalid-project');
    assert.equal((await web.call(undefined, { path: '/building' })).status, 405);
    assert.equal(seen.length, 0, 'no provider work before authorization, consent and an exact body');
    const answer = await web.call({ consent: true }, { path: '/building' });
    assert.equal(answer.status, 200, JSON.stringify(answer.data));
    const report = answer.data.report;
    assert.equal(report.schema, 'brainsnn.building-review.v1'); assert.equal(report.codeCompliance, 'not-assessed');
    assert.deepEqual(report.reviews.map(r => r.role), ['geometry', 'systems', 'evidence']);
    assert.equal(report.execution.callCount, 3); assert.equal(seen.length, 3);
    assert.equal(new Set(seen.map(call => call.prompt)).size, 1, 'every reviewer reads the same summary and no other reviewer');
    assert.equal(new Set(seen.map(call => call.system)).size, 3);
    assert.deepEqual(report.summary, buildingSummary(runBuildingCoordination()), 'the reviewed summary is the deterministic study');
    assert.equal(report.reviews[0].output.findings[0].checks[0], 'heads');
  } finally { await web.close(); }
});

it('building review: invented references or a failing provider stop the run, leak nothing and keep the quota spent', async () => {
  let calls = 0;
  const invented = await serve({ generate: async () => { calls++; return JSON.stringify(buildingCritique({
    findings: [{ severity: 'info', message: 'Round 99 approved.', rounds: [99], checks: [] }] })); } });
  try {
    const answer = await invented.call({ consent: true }, { path: '/building' });
    assert.equal(answer.data.code, 'invalid-model-output'); assert.equal(calls, 1, 'no further reviewer after an invalid answer');
  } finally { await invented.close(); }
  const failing = await serve({ perSessionRuns: 1, generate: async () => { throw new Error('secret-provider-key private-upstream-url'); } });
  try {
    const answer = await failing.call({ consent: true }, { path: '/building' });
    assert.equal(answer.data.code, 'provider-failed'); assert.ok(!JSON.stringify(answer.data).includes('secret'));
    assert.equal((await failing.call({ consent: true }, { path: '/building' })).data.code, 'review-limit');
  } finally { await failing.close(); }
  let consumed = 0;
  const ceiling = await serve({ tryConsume: () => ++consumed <= 2, generate: async () => JSON.stringify(buildingCritique()) });
  try {
    assert.equal((await ceiling.call({ consent: true }, { path: '/building' })).data.code, 'provider-limit');
    assert.equal(consumed, 3, 'each call is charged before it is made and an exhausted ceiling is not retried');
  } finally { await ceiling.close(); }
});
