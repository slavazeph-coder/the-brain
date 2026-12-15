import test from 'node:test';
import assert from 'node:assert/strict';
import { graceReviewInput, validateGraceDecisions } from '../../brainsnn-r3f-app/src/server/worldGraceService.js';

function fixture() {
  const review = (id, decision, at) => ({ id, decision, reason: `Fixture ${decision} review`,
    actor_id: 'actor_reviewer', actor_name: 'Evidence reviewer', at });
  const evidence = (id, revision, source, component, value, reviews = []) => ({ id, revision_id: revision,
    source_id: source, component_id: component, kind: 'measured', claim: 'Clearance measurement',
    value, unit: 'm', locator: { note: 'Authored fixture reference' }, uncertainty: .02,
    status: 'confirmed', reviews, physical_validated: false });
  const trial = (id, revision, kind, outcome, at, version) => ({ id, revision_id: revision,
    robot_model: 'Fixture robot', task: 'Authored route', kind, outcome, occurred_at: at,
    recorded_project_version: version, source_ids: ['source_context'], measurement_evidence_ids: ['evidence_counter'],
    notes: 'Retained authored trial context', prediction: 'unknown', origin: 'operator-reported', physical_validated: false });
  return {
    id: 'project_fixture', version: 20, current_as_is_revision_id: 'revision_baseline',
    revisions: [
      { id: 'revision_baseline', kind: 'as_is', label: 'Current', robot: { model: 'Fixture robot' }, task: { goal: 'Authored route' } },
      { id: 'revision_proposed', kind: 'proposed', label: 'Proposed', parent_revision_id: 'revision_baseline', robot: { model: 'Fixture robot' }, task: { goal: 'Authored route' } },
      { id: 'revision_unrelated', kind: 'proposed', label: 'Other task', robot: { model: 'Other robot' }, task: { goal: 'Other task' } },
    ],
    changes: [{ id: 'change_fixture', status: 'pending', title: 'Proposed route', reason: 'Review clearance',
      base_revision_id: 'revision_baseline', proposed_revision_id: 'revision_proposed',
      evidence_ids: ['evidence_attached'], proposed_by: 'actor_author' }],
    evidence: [
      evidence('evidence_counter', 'revision_proposed', 'source_context', 'doorway_a', .4, [
        review('review_old_entry', 'rejected', '2026-12-14T12:00:00Z'),
        review('review_latest_entry', 'confirmed', '2026-12-15T12:00:00Z'),
      ]),
      evidence('evidence_baseline', 'revision_baseline', 'source_baseline', 'doorway_a', .35),
      evidence('evidence_unrelated', 'revision_unrelated', 'source_unrelated', 'doorway_other', 3),
      evidence('evidence_attached', 'revision_proposed', 'source_attached', 'doorway_a', .9),
    ],
    sources: ['source_attached', 'source_context', 'source_baseline', 'source_unrelated'].map(id => ({
      id, name: `${id}.txt`, sha256: 'a'.repeat(64), media_type: 'text/plain', bytes: 100,
    })),
    trials: [
      trial('trial_old_pass', 'revision_proposed', 'physical', 'pass', '2026-12-14T12:00:00Z', 18),
      trial('trial_latest_fail', 'revision_proposed', 'physical', 'fail', '2026-12-15T12:00:00Z', 16),
      trial('trial_later_simulation', 'revision_proposed', 'simulation', 'pass', '2026-12-15T13:00:00Z', 19),
      trial('trial_base_earlier', 'revision_baseline', 'physical', 'pass', '2026-12-15T10:00:00Z', 6),
      trial('trial_base_latest', 'revision_baseline', 'physical', 'inconclusive', '2026-12-15T10:00:00Z', 7),
      trial('trial_other_revision', 'revision_unrelated', 'physical', 'pass', '2026-12-15T14:00:00Z', 20),
    ],
  };
}

function decision(input, evidenceIds = ['evidence_attached'], verdict = 'approve') {
  return { input_sha256: input.input_sha256, summary: 'Authored record review.', decisions: [{
    change_id: 'change_fixture', decision: verdict, reason: 'Review the supplied records.', evidence_ids: evidenceIds,
  }] };
}

test('Grace includes unattached evidence on both relevant revisions and its retained sources', () => {
  const input = graceReviewInput(fixture(), 'Review the proposed route.');
  assert.equal(input.evidence[0].id, 'evidence_attached');
  assert.deepEqual(new Set(input.evidence.map(item => item.id)), new Set([
    'evidence_attached', 'evidence_counter', 'evidence_baseline',
  ]));
  assert.deepEqual(new Set(input.sources.map(item => item.id)), new Set([
    'source_attached', 'source_context', 'source_baseline',
  ]));
  assert.equal(input.evidence.find(item => item.id === 'evidence_counter').value, .4);
  assert.notEqual(input.context_incomplete, true);
});

test('Grace keeps component identity and the full latest review, without earlier review history', () => {
  const project = fixture(), input = graceReviewInput(project, 'Review the proposed route.');
  const stored = project.evidence.find(item => item.id === 'evidence_counter');
  const supplied = input.evidence.find(item => item.id === stored.id);
  assert.equal(supplied.component_id, stored.component_id);
  assert.deepEqual(supplied.reviews, [stored.reviews.at(-1)]);
  assert.equal(supplied.reviews[0].actor_id, 'actor_reviewer');
  assert.equal(supplied.reviews[0].decision, 'confirmed');
});

test('Grace includes the latest full physical trial per involved revision, excluding later simulations and unrelated tasks', () => {
  const project = fixture(), input = graceReviewInput(project, 'Review the proposed route.');
  assert.equal(input.trials.length, 2);
  assert.deepEqual(new Set(input.trials.map(item => item.id)), new Set(['trial_latest_fail', 'trial_base_latest']));
  for (const supplied of input.trials) assert.deepEqual(supplied, project.trials.find(item => item.id === supplied.id));
  assert.equal(input.trials.find(item => item.revision_id === 'revision_proposed').outcome, 'fail');
});

test('Contradictory evidence, component identity, review context and trial outcome are part of the input digest', () => {
  const baseline = graceReviewInput(fixture(), 'Review the proposed route.');
  const alterations = [
    project => { project.evidence.find(item => item.id === 'evidence_counter').value = .2; },
    project => { project.evidence.find(item => item.id === 'evidence_counter').component_id = 'doorway_b'; },
    project => { project.evidence.find(item => item.id === 'evidence_counter').reviews.at(-1).reason = 'Source could not be verified.'; },
    project => { project.trials.find(item => item.id === 'trial_latest_fail').outcome = 'pass'; },
  ];
  for (const alter of alterations) {
    const project = fixture(); alter(project);
    assert.notEqual(graceReviewInput(project, 'Review the proposed route.').input_sha256, baseline.input_sha256);
  }
});

test('The evidence context cap retains attached evidence first and reports incomplete context', () => {
  const project = fixture();
  const attached = project.evidence.find(item => item.id === 'evidence_attached');
  const context = project.evidence.find(item => item.id === 'evidence_counter');
  project.evidence = [...Array.from({ length: 140 }, (_, index) => ({ ...context, id: `evidence_context_${index}` })), attached];
  const input = graceReviewInput(project, 'Review the proposed route.');
  assert.equal(input.evidence.length, 128);
  assert.equal(input.evidence[0].id, attached.id);
  assert.equal(input.context_incomplete, true);
  assert.deepEqual(input.changes[0].evidence_ids, [attached.id]);
});

test('Additional context cannot expand Grace citation authority or replace the attached approval evidence', () => {
  const input = graceReviewInput(fixture(), 'Review the proposed route.');
  assert.equal(validateGraceDecisions(input, decision(input)).decisions[0].decision, 'approve');
  for (const verdict of ['approve', 'reject', 'defer']) {
    for (const ids of [['evidence_counter'], ['evidence_attached', 'evidence_counter'], ['evidence_unrecognized']]) {
      assert.throws(() => validateGraceDecisions(input, decision(input, ids, verdict)), { code: 'grace-invalid-decision' });
    }
  }
  assert.throws(() => validateGraceDecisions(input, decision(input, [])), { code: 'grace-incomplete-evidence' });
  assert.throws(() => validateGraceDecisions(input, decision(input, ['evidence_attached', 'evidence_attached'])), { code: 'grace-invalid-decision' });
});

test('Grace rejects a reply for another input digest or an unsupported change even when evidence IDs exist', () => {
  const input = graceReviewInput(fixture(), 'Review the proposed route.');
  const wrongInput = decision(input); wrongInput.input_sha256 = '0'.repeat(64);
  assert.throws(() => validateGraceDecisions(input, wrongInput), { code: 'grace-invalid-decision' });
  const wrongChange = decision(input); wrongChange.decisions[0].change_id = 'change_unrecognized';
  assert.throws(() => validateGraceDecisions(input, wrongChange), { code: 'grace-invalid-decision' });
});
