import test from 'node:test';
import assert from 'node:assert/strict';
import { defaults, hotelSite, parseGoal, runGrace } from '../../brainsnn-r3f-app/public/connect/replay/grace.mjs';
import { verifySiteCampaign } from '../../brainsnn-r3f-app/public/world/site-campaign.mjs';
import { spatialEngineHash } from '../../brainsnn-r3f-app/public/world/spatial-engine.mjs';
import { sampleSiteRehearsal } from '../../brainsnn-r3f-app/public/world/site-rehearsal.mjs';

test('Grace reproduces the original hotel comparison from geometry, not published scores', () => {
  const result = runGrace();
  assert.equal(result.principal, 'Grace');
  assert.equal(result.status, 'ready');
  assert.equal(result.blocked, false);
  assert.equal(result.receipt.receiptId, 'campaign_5182761f1f217df633c6c7b0a36eb4f3');
  assert.equal(verifySiteCampaign(result.receipt, { request: result.request }).recomputed, true);
  assert.equal(result.receipt.shiftsPerPolicy, 128);
  assert.equal(result.receipt.trialCount, 4096);
  assert.deepEqual(result.config, defaults);
  assert.equal(result.baseline.distance, 17.794);
  assert.equal(result.current.distance, 28.972651);
  assert.deepEqual(result.selected, result.detour);
  assert.equal(result.strategy, 'detour');
  assert.equal(result.selected.current.routeSha256, spatialEngineHash(result.current.route));
  assert.equal(result.wait.base.routeSha256, spatialEngineHash(result.baseline.route));
  assert.equal(result.wait.successfulShifts, 20);
  assert.equal(result.detour.successfulShifts, 128);
  assert.equal(result.wait.speedMps, result.detour.speedMps);
  assert.equal(result.wait.marginM, result.detour.marginM);
  assert.equal(result.detour.marginM, result.config.margin);
  assert.equal(result.detour.speedMps, result.config.speed);
  assert.deepEqual(result.specialties.map(s => s.name), [
    'Sales and service', 'Operations', 'Vision and inspection', 'Engineering and simulation', 'Finance',
  ]);
  assert.ok(result.specialties.every(s => s.detail.length));
  assert.equal(result.physicalValidated, false);
  assert.equal(result.hardwareCommands, false);
  assert.equal(result.simulationOnly, true);
  assert.equal(result.executed, false);
  assert.equal(result.paidModelCalls, 0);
});

test('spoken and typed requests change only the named settings', () => {
  const expected = { trips: 24, targetMinutes: 35, withoutHelp: true };
  for (const text of [
    'Grace, deliver 24 loads of linen in 35 minutes without help.',
    'Twenty-four one-way linen deliveries in under thirty five minutes without human assistance',
    'Can we do 24 trips in 35 min without staff?',
  ]) assert.deepEqual(parseGoal(text), expected);
  assert.deepEqual(parseGoal('Can I automate linen delivery across my hotel, reduce labour costs and maintain service quality?'), { strategy: 'auto' });
  assert.deepEqual(parseGoal('Could I automate laundry deliveries in my hotel?'), { strategy: 'auto' });
  assert.throws(() => parseGoal('Can I automate work and reduce costs?'));
  assert.throws(() => parseGoal('Can I automate linen orders at my hotel?'));
  assert.deepEqual(parseGoal('try waiting'), { strategy: 'wait' });
  assert.deepEqual(parseGoal('take the detour'), { strategy: 'detour' });
  assert.deepEqual(parseGoal('Compare the detour and waiting with staff help'), { strategy: 'auto', withoutHelp: false });
  assert.deepEqual(parseGoal('Stay under $6.50'), { budget: 6.5 });
  assert.deepEqual(parseGoal('shift budget of ten dollars'), { budget: 10 });
  assert.deepEqual(parseGoal('Try 30.5 minutes'), { targetMinutes: 30.5 });
});

test('ambiguous, unsupported, malformed and out-of-bounds goals do not silently change a plan', () => {
  for (const input of [
    null, '', ' ', 'hello', 'approve 10 deliveries', 'GO: send 24 linen carts', 'is the cart clear?',
    'has the cart cleared?', 'the corridor is not blocked', 'wait or detour', '25 or 30 trips',
    '12 deliveries or 15 deliveries', '24 loads in 1 hour', '1,003 deliveries', '2e1 trips',
    '-3 trips', '0 trips', '12.25 trips', '.5 trips', '257 deliveries', '1441 minutes',
    '0 minutes', '24 trips with help without help', '24 trips' + ' '.repeat(300),
  ]) assert.throws(() => parseGoal(input), String(input));
});

test('Grace retains last geometry through occlusion, holds, then replans after a positive report', () => {
  const base = runGrace(parseGoal('that cart is blocking the corridor'));
  const lost = runGrace({ ...base.config, ...parseGoal('Lost sight of the cart') });
  assert.equal(lost.status, 'hold');
  assert.equal(lost.blocked, true);
  assert.equal(lost.receipt.receiptId, base.receipt.receiptId);
  assert.notEqual(lost.id, base.id);
  assert.deepEqual(lost.site.additions, base.site.additions);
  assert.deepEqual(parseGoal('lost track of the cart'), { cart: 'unknown' });
  assert.deepEqual(parseGoal('the cart is visible again'), { cart: 'blocked' });
  assert.deepEqual(runGrace({ ...lost.config, ...parseGoal('Cart reacquired') }), base);
  const clear = runGrace({ ...lost.config, ...parseGoal('Cart cleared') });
  assert.equal(clear.strategy, 'direct');
  assert.equal(clear.status, 'ready');
  assert.deepEqual(clear.site.additions, []);
  assert.deepEqual(clear.baseline, clear.current);
  assert.equal(clear.detour, null);
  assert.equal(clear.wait, null);
  assert.equal(clear.selected.interventionsPer100, 0);
  assert.notEqual(clear.receipt.receiptId, base.receipt.receiptId);
  assert.ok(clear.site.world.objects.some(o => o.id === 'hazard' && o.kind === 'unknown'));
});

test('an estimated budget or staff exception needs review, while unmet goals hold', () => {
  const r = runGrace();
  assert.equal(r.wait.currency, 'USD');
  assert.equal(r.wait.interventionsPer100, 35);
  assert.equal(r.detour.interventionsPer100, 0);
  assert.equal(r.wait.shiftCost, 13.92);
  assert.equal(r.detour.shiftCost, 6);
  assert.equal(r.wait.costPerJob, .58);
  assert.equal(r.detour.costPerJob, .25);
  const exception = runGrace({ budget: 2 });
  assert.equal(exception.status, 'review');
  assert.match(exception.reason, /budget/);
  assert.equal(exception.selected.withinBudget, false);
  assert.notEqual(exception.id, r.id);
  assert.equal(exception.receipt.receiptId, r.receipt.receiptId);
  const assisted = { strategy: 'wait', budget: 20, targetMinutes: 60 };
  assert.equal(runGrace(assisted).status, 'hold');
  assert.equal(runGrace({ ...assisted, withoutHelp: false }).status, 'review');
  const miss = runGrace({ targetMinutes: 30 });
  assert.equal(miss.status, 'hold');
  assert.equal(miss.selected.successfulShifts, 69);
  assert.equal(miss.blocked, false, 'missed deadline is distinct from blocked animation');
  const slow = runGrace({ speed: .35 });
  assert.equal(slow.status, 'hold');
  assert.ok(slow.detour.p95Seconds > r.detour.p95Seconds);
});

test('an unavailable route cannot be recommended even when no seeded obstruction was drawn', () => {
  const result = runGrace({ margin: .25, obstructionPercent: 0, targetMinutes: 60 });
  assert.equal(result.current.status, 'blocked');
  assert.equal(result.detour.blockedShifts, 0);
  assert.equal(result.status, 'hold');
  assert.equal(result.blocked, true);
  assert.equal(result.selected.shiftCost, null);
  assert.equal(result.selected.costPerJob, null);
  assert.equal(result.selected.interventionsPer100, null);
  const assisted = runGrace({ margin: .25, targetMinutes: 60, withoutHelp: false });
  assert.equal(assisted.strategy, 'wait');
  assert.equal(assisted.status, 'review');
  assert.equal(assisted.selected.clearanceRequired, true);
  const noRoute = runGrace({ width: 2, withoutHelp: false });
  assert.equal(noRoute.status, 'hold');
  assert.equal(noRoute.blocked, true);
});

test('custom floors retain their restrictions and cannot promote missing site evidence', () => {
  const site = sampleSiteRehearsal();
  const before = structuredClone(site);
  const plan = runGrace({}, site);
  assert.equal(plan.strategy, 'direct');
  assert.equal(plan.config.cart, 'clear');
  assert.equal(plan.config.speed, site.robot.speed);
  assert.equal(plan.config.width, site.robot.width);
  assert.equal(plan.config.margin, site.robot.margin);
  assert.equal(plan.site.network, undefined, 'route input omits unnecessary process and sensor records');
  assert.equal(plan.site.sensors, undefined);
  assert.deepEqual(site, before);
  for (const edit of [{ mapReviewed: false }, { scaleReviewed: false }, { provenance: 'generated' }]) {
    const held = runGrace({}, { ...site, world: { ...site.world, ...edit } });
    assert.equal(held.status, 'hold');
    assert.equal(held.blocked, true);
    assert.equal(held.selected, null);
    assert.equal(held.receipt.trialCount, 0);
  }
  for (const custom of [{ speed: .5 }, { margin: .02 }, { depth: .4 }, { width: .44 }, { cart: 'blocked' }])
    assert.throws(() => runGrace(custom, site));
  const imported = hotelSite();
  imported.world.name = 'Imported';
  assert.throws(() => runGrace({ cart: 'clear' }, imported), /Only the example/);
  imported.additions[0].kind = 'unknown';
  assert.throws(() => runGrace({ strategy: 'wait' }, imported), /permanent map/);
});

test('decision IDs bind the original source and all controls with repeatable, strict JSON inputs', () => {
  const result = runGrace();
  assert.deepEqual(result, runGrace(structuredClone(defaults), hotelSite()));
  const site = hotelSite();
  site.attributes.cart.massKg = 40;
  assert.notEqual(runGrace({}, site).id, result.id);
  for (const change of [{ hourlyCost: 31 }, { budget: 0 }, { strategy: 'detour' }, { width: .6 }, { depth: .8 }])
    assert.notEqual(runGrace(change).id, result.id);
  for (const bad of [
    null, [], false, { hardwareCommands: true }, { site: {} }, { withoutHelp: 1 }, { strategy: 'direct' },
    { cart: true }, { trips: null }, { trips: '24' }, { trips: 0 }, { trips: 257 }, { targetMinutes: Infinity },
    { obstructionPercent: -1 }, { clearanceSeconds: 3601 }, { hourlyCost: -1 }, { robotHourlyCost: NaN },
    { budget: 1000001 }, { width: .5 }, { depth: .71 }, { speed: .51 }, { margin: .149 },
    JSON.parse('{"__proto__":{"approved":true}}'),
  ]) assert.throws(() => runGrace(bad));
});
