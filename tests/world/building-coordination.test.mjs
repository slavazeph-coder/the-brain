// The building-scale coordination study. Every number it shows must come from its own geometry,
// so these tests recompute the claims independently from the final model rather than trusting the
// engine's own counters: a brute-force clash check (no spatial index), lengths, heads, attachments.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  BUILDING_SCHEMA, SYSTEMS, runBuildingCoordination, buildingStateAt, buildingSummary, syntheticBuilding, designBuilding,
  buildingScene, buildingIssuesCSV, buildingQuantitiesCSV, validateBuildingCritique,
} from '../../brainsnn-r3f-app/public/world/building-coordination.mjs';

const result = runBuildingCoordination();
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
const same = (a, b) => dist(a, b) < .002;

// Envelopes, written separately from the engine: the cross-section around each straight piece.
// A run does not overhang its own tee or riser joint; sloped drainage is tested in 1 m pieces.
function envelopes(run) {
  const out = [];
  for (let i = 0; i < run.points.length - 1; i++) {
    const a = run.points[i], b = run.points[i + 1], [w, h] = run.sizes[i];
    const d = [0, 1, 2].map(k => Math.abs(b[k] - a[k])), k = d[0] >= d[1] && d[0] >= d[2] ? 0 : d[2] >= d[1] ? 2 : 1;
    const pieces = k !== 1 && d[1] > .02 ? Math.ceil(dist(a, b)) : 1;
    for (let j = 0; j < pieces; j++) {
      const p = a.map((v, q) => v + (b[q] - v) * j / pieces), q2 = a.map((v, q) => v + (b[q] - v) * (j + 1) / pieces);
      const half = k === 1 ? [Math.max(w, h) / 2, 0, Math.max(w, h) / 2] : k === 0 ? [Math.min(w, h) / 2, h / 2, w / 2] : [w / 2, h / 2, Math.min(w, h) / 2];
      const min = [0, 1, 2].map(q => Math.min(p[q], q2[q]) - half[q]), max = [0, 1, 2].map(q => Math.max(p[q], q2[q]) + half[q]);
      if (pieces === 1 && i === 0 && run.parent) { if (a[k] <= b[k]) min[k] = a[k]; else max[k] = a[k]; }
      if (pieces === 1 && i === run.points.length - 2 && run.riser) { if (b[k] >= a[k]) max[k] = b[k]; else min[k] = b[k]; }
      out.push({ run, level: run.level ?? i, min, max, clr: SYSTEMS[run.sys].clearance });
    }
  }
  if (run.terminal?.type === 'diffuser') {
    const t = run.terminal.at;
    out.push({ run, level: run.level, min: [t[0] - .3, t[1], t[2] - .3], max: [t[0] + .3, t[1] + .2, t[2] + .3], clr: SYSTEMS[run.sys].clearance });
  }
  return out;
}
function related(a, b) {
  if (!a.run || !b.run) { const r = a.run || b.run, o = a.run ? b : a; return r.riser === o.id; }
  const ra = a.run, rb = b.run;
  if (ra === rb || ra.parent === rb.id || rb.parent === ra.id || ra.riser === rb.id || rb.riser === ra.id) return true;
  if (ra.riser && ra.riser === rb.riser && same(ra.points.at(-1), rb.points.at(-1))) return true;
  return Boolean(ra.parent && ra.parent === rb.parent && same(ra.points[0], rb.points[0]));
}
function bruteForceClashes(runs, structure) {
  const byLevel = new Map();
  const put = e => { if (!byLevel.has(e.level)) byLevel.set(e.level, []); byLevel.get(e.level).push(e); };
  for (const r of runs) for (const e of envelopes(r)) put(e);
  for (const s of structure) put({ ...s, run: null, clr: s.clearance ?? .025 });
  const clashes = new Set();
  for (const els of byLevel.values()) for (let i = 0; i < els.length; i++) for (let j = i + 1; j < els.length; j++) {
    const a = els[i], b = els[j];
    if (!a.run && !b.run) continue;
    if (a.run?.kind === 'riser' && (!b.run || b.run.kind === 'riser')) continue;
    if (b.run?.kind === 'riser' && !a.run) continue;
    if (related(a, b)) continue;
    let g = -Infinity;
    for (let q = 0; q < 3; q++) g = Math.max(g, a.min[q] - b.max[q], b.min[q] - a.max[q]);
    if (g < Math.max(a.clr, b.clr) - 1e-4) clashes.add([a.run?.id ?? a.id, b.run?.id ?? b.id].sort().join('|'));
  }
  return clashes;
}

test('the study is a labelled synthetic building with rule-based agents', () => {
  assert.equal(result.schema, BUILDING_SCHEMA);
  assert.equal(result.study.synthetic, true);
  assert.equal(result.study.agents, 'rule-based');
  assert.match(result.building.note, /Not a real or measured building/);
  assert.equal(result.building.levels.length, 8);
  for (const L of result.building.levels) assert.ok(L.soffit - L.ceiling >= .8, `${L.id} has a ceiling void`);
  assert.deepEqual(result.specialists.map(s => s.id), ['ductwork', 'fire', 'water', 'drainage', 'electrical']);
});

test('the same building gives the same result', () => {
  const again = runBuildingCoordination();
  assert.equal(hash(buildingSummary(again)), hash(buildingSummary(result)));
  assert.equal(hash(again.final), hash(result.final));
});

test('independent specialists really do collide before coordination', () => {
  const { runs } = designBuilding(syntheticBuilding());
  const before = bruteForceClashes(runs, result.structure);
  assert.ok(before.size > 500, `first designs clash (${before.size})`);
  assert.equal(result.rounds[0].found.total, result.conflicts.firstRound);
});

test('a brute-force check without the spatial index finds no clash in the final model', () => {
  assert.equal(result.clean, true);
  assert.equal(result.rounds.at(-1).found.total, 0);
  const left = bruteForceClashes(result.final, result.structure);
  assert.deepEqual([...left].slice(0, 5), [], `${left.size} clashes left`);
});

test('the conflict counts add up', () => {
  const c = result.conflicts;
  assert.equal(c.resolved, c.raised - c.open);
  assert.ok(c.raised >= c.firstRound);
  assert.ok(result.iterations >= 1 && result.iterations <= 10);
  for (const r of result.rounds) assert.equal(r.found.total, r.found.hard + r.found.clearance);
  for (const r of result.rounds) assert.ok(r.fixed <= r.found.total, `round ${r.round} cannot fix more than it found`);
});

test('every service is square, attached and inside the ceiling void', () => {
  const byId = new Map(result.final.map(r => [r.id, r])), levels = result.building.levels;
  const onPath = (pts, p) => pts.some((a, i) => i < pts.length - 1 && [0, 1, 2].every(q => p[q] >= Math.min(a[q], pts[i + 1][q]) - .002 && p[q] <= Math.max(a[q], pts[i + 1][q]) + .002));
  for (const r of result.final) {
    for (let i = 0; i < r.points.length - 1; i++) {
      const a = r.points[i], b = r.points[i + 1], moving = [0, 1, 2].filter(q => Math.abs(b[q] - a[q]) > .002);
      // Only gravity drainage may slope; everything else runs along one axis at a time.
      if (r.sys === 'soil') assert.ok(moving.filter(q => q !== 1).length <= 1, `${r.id} runs square in plan`);
      else assert.ok(moving.length <= 1, `${r.id} segment ${i} is not diagonal: ${JSON.stringify([a, b])}`);
    }
    if (r.parent) assert.ok(onPath(byId.get(r.parent).points, r.points[0]), `${r.id} starts on its parent`);
    if (r.kind !== 'riser') {
      const L = levels[r.level];
      for (const p of r.points) assert.ok(p[1] >= L.ceiling - .002 && p[1] <= L.soffit + .002, `${r.id} stays in the void`);
    }
    if (r.terminal) assert.ok(same(r.points.at(-1), r.terminal.type === 'diffuser' ? [r.terminal.at[0], levels[r.level].ceiling + .2, r.terminal.at[2]] : r.terminal.at), `${r.id} reaches its terminal`);
  }
});

test('drainage, risers and structure never move; heads and diffusers move only a little', () => {
  const initial = new Map(result.initial.map(r => [r.id, r]));
  for (const r of result.final) {
    if (r.sys === 'soil' || r.kind === 'riser') assert.deepEqual(r.points, initial.get(r.id).points, `${r.id} unchanged`);
    if (r.terminal) {
      const was = initial.get(r.id).terminal.at, moved = Math.hypot(r.terminal.at[0] - was[0], r.terminal.at[2] - was[2]);
      assert.ok(moved <= (r.terminal.type === 'head' ? .3 : .45) * Math.SQRT2 + 1e-9, `${r.id} moved ${moved}`);
      assert.equal(r.terminal.at[1], was[1]);
    }
  }
});

test('quantities are recomputed from the final geometry', () => {
  const q = result.quantities;
  const total = result.final.reduce((s, r) => s + r.points.slice(1).reduce((t, p, i) => t + dist(r.points[i], p), 0), 0);
  assert.ok(Math.abs(q.lengths.total - total) < .05, `${q.lengths.total} vs ${total}`);
  assert.equal(q.terminals.heads, result.final.filter(r => r.terminal?.type === 'head').length);
  assert.equal(q.terminals.diffusers, result.final.filter(r => r.terminal?.type === 'diffuser').length);
  assert.equal(q.segments, result.final.reduce((s, r) => s + r.points.length - 1, 0));
  assert.equal(q.components, q.segments + q.fittings.total + q.terminals.heads + q.terminals.diffusers + q.terminals.fixtures + q.hangers);
  assert.ok(q.terminals.heads > 1000 && q.lengths.total > 10000, 'a building-scale model');
});

test('the reviewer rule checks pass on the final model', () => {
  for (const check of result.checks) assert.equal(check.passed, true, `${check.label}: ${check.detail}`);
});

test('the round timeline replays to the final model', () => {
  const key = runs => hash(runs.map(r => [r.id, r.points, r.terminal?.at ?? null]).sort((a, b) => a[0] < b[0] ? -1 : 1));
  assert.equal(key(buildingStateAt(result, 1)), key(result.initial));
  assert.equal(key(buildingStateAt(result, result.rounds.length)), key(result.final));
});

test('a round limit that is too small reports open conflicts instead of hiding them', () => {
  const short = runBuildingCoordination({ maxRounds: 1 });
  assert.equal(short.clean, false);
  assert.ok(short.conflicts.open > 0);
  assert.equal(short.conflicts.resolved, short.conflicts.raised - short.conflicts.open);
  assert.equal(short.rounds.at(-1).issues.length, short.conflicts.open);
  assert.ok(bruteForceClashes(short.final, short.structure).size > 0, 'the open conflicts are real');
});

test('the review summary is small and carries the honesty labels', () => {
  const summary = buildingSummary(result), text = JSON.stringify(summary);
  assert.ok(Buffer.byteLength(text) < 32 * 1024);
  assert.equal(summary.synthetic, true);
  assert.equal(summary.agents, 'rule-based');
  assert.equal(summary.conflicts.raised, result.conflicts.raised);
});

test('the 3D view draws exactly the parts that are counted', () => {
  const scene = buildingScene(result.building, result.final), q = result.quantities;
  assert.equal(scene.segments.length, q.segments);
  assert.equal(scene.fittings.length, q.fittings.total);
  assert.equal(scene.terminals.length, q.terminals.heads + q.terminals.diffusers + q.terminals.fixtures);
  assert.equal(scene.hangers.length, q.hangers);
  assert.equal(scene.segments.length + scene.fittings.length + scene.terminals.length + scene.hangers.length, q.components);
  const levels = result.building.levels;
  for (const h of scene.hangers) {
    if (h.to === null) { assert.equal(h.kind, 'riser'); continue; }
    assert.ok(h.to >= h.at[1] - .002, `${h.id} hanger rises to the slab`);
    assert.equal(h.to, levels[h.level].soffit);
  }
  for (const f of scene.fittings) assert.ok(f.half.every(v => v >= 0) && f.half.some(v => v > 0), `${f.id} fitting has a section`);
});

test('exports list every clash of every round and the counted quantities, safely', () => {
  const rows = buildingIssuesCSV(result).trim().split('\r\n');
  assert.equal(rows.length - 1, result.rounds.reduce((n, r) => n + r.issues.length, 0));
  assert.match(rows[0], /^round,level,severity,gap_m/);
  assert.ok(rows.slice(1).every(row => /,no$/.test(row)), 'nothing is still open in a clean result');
  const quantities = buildingQuantitiesCSV(result);
  assert.match(quantities, new RegExp(`components,${result.quantities.components}\\r\\n`));
  assert.match(quantities, /Not a real or measured building/);
  const hostile = structuredClone(result);
  hostile.rounds = [{ ...hostile.rounds[0], issues: [{ ...hostile.rounds[0].issues[0], aLabel: '=HYPERLINK("x")', bLabel: '+1,2' }] }];
  const line = buildingIssuesCSV(hostile).split('\r\n')[1];
  assert.ok(line.includes(`"'=HYPERLINK(""x"")"`) && line.includes(`"'+1,2"`), line);
});

test('AI reviewer answers are bounded and may only cite rounds and checks in the study', () => {
  const summary = buildingSummary(result);
  const ok = validateBuildingCritique(summary, { summary: 'Advisory.', findings: [{ severity: 'blocker', message: 'Needs a hydraulic calculation.', rounds: [1, 1], checks: ['schedule'] }], needsRevision: false });
  assert.equal(ok.needsRevision, true, 'a blocker always asks for revision');
  assert.deepEqual(ok.findings[0].rounds, [1]);
  const bad = [
    null, [], { summary: 'x', findings: [] },
    { summary: 'x', findings: [], needsRevision: false, approved: true },
    { summary: 'x', findings: [{ severity: 'approved', message: 'm', rounds: [], checks: [] }], needsRevision: false },
    { summary: 'x', findings: [{ severity: 'info', message: 'm', rounds: [42], checks: [] }], needsRevision: false },
    { summary: 'x', findings: [{ severity: 'info', message: 'm', rounds: [], checks: ['code-compliance'] }], needsRevision: false },
    { summary: 'x'.repeat(1201), findings: [], needsRevision: false },
    { summary: 'x', findings: Array.from({ length: 13 }, () => ({ severity: 'info', message: 'm', rounds: [], checks: [] })), needsRevision: false },
  ];
  for (const raw of bad) assert.throws(() => validateBuildingCritique(summary, raw), /Invalid building review/);
});
