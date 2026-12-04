import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { SKILL_ACTIONS, SKILL_ARENA, SKILL_BODIES, SKILL_TRAINING_DEFAULTS, SKILL_TRAINING_LIMITS, runSkillTraining } from '../../brainsnn-r3f-app/public/world/skill-training-data.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const poseKey = ({ x, y, heading, condition }) => `${x},${y},${heading},${condition}`;

test('default Q-learning runs actual trials, keeps an honest baseline and seals its evidence', async () => {
  const result = await runSkillTraining();
  const { schema, settings, arena, bodies, split, policy, training, heldOut, receipt } = result;
  assert.deepEqual(settings, SKILL_TRAINING_DEFAULTS);
  assert.equal(training.episodes, 1000);
  assert.equal(training.checkpoints.length, 10);
  assert.ok(training.checkpoints.at(-1).successRate > training.checkpoints[0].successRate);
  assert.equal(training.checkpoints.at(-1).meanReward, training.meanReward);
  assert.ok(policy.qValues.some(value => value > 10));
  assert.ok(policy.qValues.some(value => value < 0));
  assert.equal(policy.qValues.length, policy.stateCount * SKILL_ACTIONS.length);
  assert.equal(heldOut.baseline.successes, 16);
  assert.equal(heldOut.baseline.collisions, 0);
  assert.equal(heldOut.trained.episodes, 16);
  assert.ok(heldOut.trained.successes >= 12);
  assert.equal(receipt.inputSha256, hash({ schema, settings, arena, bodies, split }));
  assert.equal(receipt.policySha256, hash(policy));
  assert.equal(receipt.evaluationSha256, hash({ training, heldOut }));
  assert.deepEqual(receipt.qualifications, { simulationOnly: true, realRobotRun: false, deploymentReady: false, physicalSafetyVerified: false });
  assert.equal(receipt.execution.foundationModelExecuted, false);
  assert.equal(receipt.execution.uploaded, false);
  assert.match(receipt.bodyModel, /geometry is not swept/);
});

test('held-out pairs share starts and conditions across bodies and reserve those starts from training', async () => {
  const { training, heldOut, receipt } = await runSkillTraining({ seed: 2186243893, episodes: 400, trainingBodyId: 'carrier' });
  const [compact, carrier] = SKILL_BODIES.map(body => heldOut.cases.filter(run => run.bodyId === body.id));
  const inputOf = ({ start, seed, condition }) => ({ start, seed, condition });
  assert.deepEqual(compact.map(inputOf), carrier.map(inputOf));
  assert.equal(new Set(compact.map(run => run.seed)).size, 8);
  assert.equal(new Set(compact.map(run => run.condition)).size, 2);
  const startingPoses = new Set(compact.map(({ start, condition }) => poseKey({ ...start, condition })));
  assert.ok(training.starts.every(start => !startingPoses.has(poseKey(start))));
  assert.equal(training.starts.reduce((sum, start) => sum + start.episodes, 0), training.episodes);
  assert.equal(receipt.split.trainingBodyId, 'carrier');
  assert.equal(receipt.split.transferBodyId, 'compact');
  assert.equal(receipt.split.heldOutUsedForTraining, false);
  assert.deepEqual(heldOut.byBody.map(row => [row.bodyId, row.independentOfTrainingBody, row.baseline.episodes, row.trained.episodes]),
    [['compact', true, 8, 8], ['carrier', false, 8, 8]]);
});

test('recorded frames reconcile action rewards, attempts, bounds, timing and docking state', async () => {
  const { arena, heldOut } = await runSkillTraining({ episodes: 100 });
  const blocked = new Set(arena.obstacles.map(({ x, y }) => `${x},${y}`));
  for (const pair of heldOut.cases) {
    const profile = SKILL_BODIES.find(({ id }) => id === pair.bodyId);
    for (const run of [pair.baseline, pair.trained]) {
      assert.ok(run.steps <= SKILL_TRAINING_LIMITS.maxSteps);
      assert.equal(run.trace.length, run.steps + 1);
      assert.deepEqual(run.trace[0], { step: 0, ...pair.start, action: null, event: 'start', reward: 0 });
      assert.equal(run.trace.reduce((sum, frame) => sum + frame.reward, 0), run.reward);
      assert.equal(run.trace.filter(frame => frame.event === 'blocked').length, run.collisions);
      assert.ok(Math.abs(run.durationS - run.steps * profile.stepDelay) < 0.0001);
      for (const [index, frame] of run.trace.entries()) {
        assert.equal(frame.step, index);
        assert.ok(frame.x >= 0 && frame.y >= 0 && frame.x < SKILL_ARENA.width && frame.y < SKILL_ARENA.height);
        assert.ok(frame.heading >= 0 && frame.heading < 4);
        assert.ok(!blocked.has(`${frame.x},${frame.y}`));
        if (index) assert.ok(SKILL_ACTIONS.includes(frame.action));
      }
      const last = run.trace.at(-1);
      assert.equal(run.success, last.event === 'docked');
      if (run.success) assert.deepEqual({ x: last.x, y: last.y, heading: last.heading }, arena.dock);
    }
  }
});

test('identical inputs reproduce all outputs, while another training seed changes the policy', async () => {
  const fixed = { seed: 7, episodes: 100 };
  const [first, second, other] = await Promise.all([runSkillTraining(fixed), runSkillTraining(fixed), runSkillTraining({ ...fixed, seed: 8 })]);
  assert.deepEqual(first, second);
  assert.notEqual(first.receipt.policySha256, other.receipt.policySha256);
  assert.deepEqual(first.heldOut.cases.map(({ baseline }) => baseline), other.heldOut.cases.map(({ baseline }) => baseline));
});

test('invalid training inputs fail and the runner can cancel at a progress boundary', async () => {
  await assert.rejects(runSkillTraining({ episodes: 99 }), /Episodes/);
  await assert.rejects(runSkillTraining({ episodes: 4001 }), /Episodes/);
  await assert.rejects(runSkillTraining({ seed: SKILL_TRAINING_LIMITS.maxSeed + 1 }), /Seed/);
  await assert.rejects(runSkillTraining({ trainingBodyId: 'unknown' }), /training body/);
  const controller = new AbortController();
  const progress = [];
  await assert.rejects(runSkillTraining({}, {
    signal: controller.signal,
    onProgress(value) { progress.push(value); controller.abort(); },
  }), { name: 'AbortError' });
  assert.equal(progress.length, 1);
  assert.equal(progress[0].completed, 50);
  assert.equal(progress[0].total, 1000);
});
