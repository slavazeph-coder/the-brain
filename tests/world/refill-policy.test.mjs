import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateRefill, validateRefillRun, REFILL_FRESHNESS_MS}
  from '../../brainsnn-r3f-app/public/world/robot-handshake/refill-policy.mjs';

const now = 2_000_000;
function sample(id, sense, value, extras = {}) {
  const source = {sight: 'scrubber', hearing: 'dock', touch: 'dock', smell: 'courier', taste: 'dock'}[sense];
  return {id, sense, source, value, instrument: source + '-test', calibration: 'test-cal', bay: 'Bay 2', atMs: now - 1, ...extras};
}
function run(observations, extras = {}) {
  return {schema: 'brainsnn-refill-run/v1', origin: 'recorded', site: 'test-site', referenceId: 'test-reference', targetBay: 'Bay 2', atMs: now,
    observations, references: {vocMaxDelta: 35, fillMin: 250, fillMax: 380, referenceTempC: 22, tempToleranceC: 2},
    ...extras};
}
const seen = () => sample('camera', 'sight', {tag: 'Bay 2'});
const notch = () => sample('strip', 'hearing', {tag: 'Bay 2'});
const seated = () => sample('cell', 'touch', {seated: true});
const fill = () => sample('line', 'taste', {conductivityUsCm: 300, tempC: 22});
const air = (source, index, time = now) => sample(source, 'smell', {index, baseline: 100}, {source, atMs: time});
const full = () => [seen(), notch(), seated(), fill()];
const check = (decision, key) => decision.checks.find(c => c.key === key).status;

test('an observed or simulated complete run gives the same replayable advisory', () => {
  const record = run(full());
  const decision = evaluateRefill(record);
  assert.equal(decision.status, 'ready');
  assert.equal(check(decision, 'air'), 'unknown');
  assert.deepEqual(decision.requests, []);
  assert.deepEqual(evaluateRefill({...record, origin: 'simulated', savedStatus: 'hold'}), decision);
  assert.deepEqual(evaluateRefill(JSON.parse(JSON.stringify(record))), decision);
});

test('the physical strip can supply identity when the camera is covered', () => {
  const covered = sample('camera', 'sight', {tag: ''});
  assert.equal(evaluateRefill(run([covered, notch(), seated(), fill()])).status, 'ready');
  const unknown = evaluateRefill(run([covered, seated(), fill()]));
  assert.equal(unknown.status, 'request');
  assert.equal(unknown.requests[0].sense, 'sight');
});

test('camera/acoustic identity contradiction or a wrong tag holds the handoff', () => {
  const wrong = sample('camera', 'sight', {tag: 'Bay 1'});
  for (const observations of [[wrong, seated(), fill()], [wrong, notch(), seated(), fill()]]) {
    const decision = evaluateRefill(run(observations));
    assert.equal(decision.status, 'hold');
    assert.equal(check(decision, 'identity'), 'hold');
  }
});

test('an empty bay has no substitute for a new contact or dock sample', () => {
  const elsewhere = [notch(), seated(), fill()].map(o => ({...o, bay: 'Bay 1'}));
  const d = evaluateRefill(run([seen(), ...elsewhere]));
  assert.equal(d.status, 'request');
  assert.equal(check(d, 'seating'), 'request');
  assert.equal(check(d, 'fill'), 'request');
  assert.deepEqual(d.requests.map(({source, sense}) => [source, sense]), [['dock', 'touch'], ['dock', 'taste']]);
});

test('the latest mobile-source observation invalidates a previous reading from another bay', () => {
  const moved = sample('now-elsewhere', 'sight', {tag: 'Bay 1'}, {atMs: now, bay: 'Bay 1'});
  for (const observations of [[...full(), moved], [moved, ...full()]]) {
    assert.equal(evaluateRefill(run(observations)).status, 'hold');
  }
});

test('wrong seat is retryable, contradictory seat is held, missing seat is requested', () => {
  const incomplete = sample('switch', 'touch', {seated: false});
  const other = {...seated(), source: 'scrubber'};
  const base = [seen(), fill()];
  assert.equal(evaluateRefill(run([...base, incomplete])).status, 'retry');
  assert.equal(evaluateRefill(run([...base, other, incomplete])).status, 'hold');
  assert.equal(evaluateRefill(run(base)).status, 'request');
  const updated = {...seated(), atMs: now};
  assert.equal(evaluateRefill(run([...base, incomplete, updated])).status, 'ready');
});

test('equal-time contradictory contact observations are not resolved by array order', () => {
  const contact = sample('switch', 'touch', {seated: false});
  const decision = evaluateRefill(run([...full(), contact]));
  assert.equal(decision.status, 'hold');
  assert.deepEqual(decision, evaluateRefill(run([contact, ...full()].reverse())));
});

test('a new unreadable tag supersedes an older successful read', () => {
  const failed = sample('second', 'sight', {tag: ''}, {atMs: now});
  assert.equal(evaluateRefill(run([seen(), seated(), fill(), failed])).status, 'request');
});

test('freshness boundaries use the captured decision time and differ by sense', () => {
  const channels = [seen(), notch(), seated(), fill(), air('courier', 160)];
  const limit = run(channels.map(o => ({...o, atMs: now - REFILL_FRESHNESS_MS[o.sense]})));
  assert.equal(evaluateRefill(limit).status, 'ready');
  assert.equal(check(evaluateRefill(limit), 'air'), 'advisory');
  const stale = evaluateRefill({...limit, atMs: now + 1});
  assert.deepEqual(stale.checks.map(c => c.status), ['request', 'request', 'request', 'unknown']);
  assert.equal(stale.requests.length, 3);
});

test('conductivity and reference-temperature excursions hold even with all other senses', () => {
  for (const value of [{conductivityUsCm: 381, tempC: 22}, {conductivityUsCm: 249, tempC: 22},
    {conductivityUsCm: 300, tempC: 25}]) {
    const decision = evaluateRefill(run([seen(), notch(), seated(), sample('line', 'taste', value), air('courier', 100)]));
    assert.equal(decision.status, 'hold');
    assert.equal(check(decision, 'fill'), 'hold');
  }
  const atLimit = sample('line', 'taste', {conductivityUsCm: 380, tempC: 20});
  assert.equal(evaluateRefill(run([seen(), seated(), atLimit])).status, 'ready');
});

test('an air change requests an independent revisit while the refill decision stays separate', () => {
  for (const source of ['scrubber', 'courier']) {
    const decision = evaluateRefill(run([...full(), air(source, 140)]));
    assert.equal(decision.status, 'ready');
    assert.equal(check(decision, 'air'), 'advisory');
    const [request] = decision.requests;
    assert.equal(request.sense, 'smell');
    assert.notEqual(request.source, source);
  }
  const unchanged = evaluateRefill(run([...full(), air('scrubber', 135)]));
  assert.deepEqual(unchanged.requests, []);
  assert.equal(check(unchanged, 'air'), 'pass');
  assert.equal(evaluateRefill(run([seen(), seated(), air('scrubber', 135)])).status, 'request');
});

test('revisits stop once another source has checked after the change', () => {
  for (const index of [100, 145]) {
    const readings = [air('courier', 156, now - 100), air('scrubber', index, now)];
    const d = evaluateRefill(run([...full(), ...readings]));
    assert.equal(d.status, 'ready');
    assert.equal(check(d, 'air'), 'advisory');
    assert.deepEqual(d.requests, []);
    assert.deepEqual(d, evaluateRefill(run([...full(), ...readings.reverse()])));
  }
  const earlierNormal = [air('courier', 156, now), air('scrubber', 100, now - 100)];
  assert.equal(evaluateRefill(run([...full(), ...earlierNormal])).requests[0].source, 'scrubber');
});

test('malformed records cannot produce clearance and fail import validation', () => {
  const makeInvalid = [
    () => null, () => run(full(), {origin: 'live'}), () => run(full(), {atMs: -1}),
    () => run(full(), {references: null}), () => run(full(), {references: {...run([]).references, fillMin: 380}}),
    () => run([...full(), seen()]), () => run([{...seen(), atMs: now + 1}]),
    () => run([{...fill(), source: 'courier'}]), () => run([{...fill(), sense: '__proto__'}]),
    () => run([sample('cell', 'touch', {seated: 1})]), () => run([sample('tag', 'sight', {tag: null})]),
    () => run([sample('line', 'taste', {conductivityUsCm: -1, tempC: 23})]),
    () => run([sample('line', 'taste', {conductivityUsCm: null, tempC: 23})]),
    () => run([sample('line', 'taste', {conductivityUsCm: 300, tempC: Number.NaN})]),
    () => run(full(), {targetBay: 'B\u202E2'}), () => run([{...seen(), id: 'id\r'}]),
    () => run([air('courier', 501)]), () => run(Array(4097)), () => run(full(), {targetBay: ' '}),
  ];
  for (const make of makeInvalid) {
    const invalid = make();
    assert.throws(() => validateRefillRun(invalid));
    const decision = evaluateRefill(invalid);
    assert.equal(decision.status, 'hold');
    assert.equal(check(decision, 'input'), 'hold');
  }
});

test('recorded observations carry an instrument and traceable reference for the site', () => {
  const captured = run([seated()]);
  assert.equal(evaluateRefill(captured).checks[0].key, 'identity');
  captured.observations[0].calibration = '';
  assert.equal(evaluateRefill(captured).checks[0].key, 'input');
  captured.referenceId = '';
  assert.throws(() => validateRefillRun(captured), /reference ID/);
});

test('an unreadable fresh sight at another bay blocks older target-bay evidence', () => {
  const moved = sample('unreadable-elsewhere', 'sight', {tag: ''}, {atMs: now, bay: 'Bay 1'});
  for (const observations of [[...full(), moved], [moved, ...full()]]) {
    const d = evaluateRefill(run(observations));
    assert.equal(d.status, 'hold');
    assert.equal(check(d, 'identity'), 'hold');
  }
  // A newer observation at the target replaces the old sight; a target-bay notch can still confirm identity.
  const returned = sample('unreadable-back', 'sight', {tag: ''}, {atMs: now, bay: 'Bay 2'});
  const earlier = {...moved, atMs: now-1};
  assert.equal(evaluateRefill(run([...full(), earlier, returned])).status, 'ready');
  assert.equal(evaluateRefill(run([...full(), moved, returned])).status, 'hold');
});
