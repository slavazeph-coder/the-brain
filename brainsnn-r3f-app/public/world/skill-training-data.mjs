import { sha256 } from './operational-twin.mjs';

export const SKILL_TRAINING_DEFAULTS = Object.freeze({ seed: 42, episodes: 1000, trainingBodyId: 'compact' });
export const SKILL_TRAINING_LIMITS = Object.freeze({ minEpisodes: 100, maxEpisodes: 4000, maxSeed: 0xffffffff, maxSteps: 48 });
export const SKILL_ACTIONS = Object.freeze(['forward', 'turn-left', 'turn-right', 'reverse']);
export const SKILL_BODIES = Object.freeze([
  Object.freeze({ id: 'compact', label: 'Compact rover', widthM: .28, lengthM: .36, stepDelay: .18, slipRate: .03 }),
  Object.freeze({ id: 'carrier', label: 'Cargo rover', widthM: .42, lengthM: .54, stepDelay: .28, slipRate: .10 }),
]);
export const SKILL_ARENA = Object.freeze({
  width: 7, height: 7, cellSizeM: .75,
  dock: Object.freeze({ x: 3, y: 1, heading: 0 }),
  obstacles: Object.freeze([{ x: 2, y: 2 }, { x: 5, y: 3 }, { x: 3, y: 4 }].map(Object.freeze)),
});

const SCHEMA = 'brainsnn.skill-training/v1';
const CONDITIONS = Object.freeze(['normal', 'reduced-response']);
const HELD_OUT_SEEDS = Object.freeze([2186243893, 2992043535, 1806829358, 3063725458, 3810483815, 556332370, 4115308460, 1859859778]);
const DELTAS = [[0, -1], [1, 0], [0, 1], [-1, 0]];
const { width, height, dock, obstacles } = SKILL_ARENA;
const CELL_HEADINGS = width * height * DELTAS.length;
const ACTION_COUNT = SKILL_ACTIONS.length;
const MAX_STEPS = SKILL_TRAINING_LIMITS.maxSteps;
const OBSTACLES = new Set(obstacles.map(({ x, y }) => y * width + x));
const HELD_OUT_SEED_SET = new Set(HELD_OUT_SEEDS);
const HELD_OUT_CASES = HELD_OUT_SEEDS.map((seed, index) => ({ seed, condition: index % CONDITIONS.length, start: heldOutStart(seed) }));
const HELD_OUT_STARTS = new Set(HELD_OUT_CASES.map(({ condition, start }) => actionOffset(start, condition)));

function inArena(x, y) {
  return x >= 0 && y >= 0 && x < width && y < height && !OBSTACLES.has(y * width + x);
}

function isDocked({ x, y, heading }) {
  return x === dock.x && y === dock.y && heading === dock.heading;
}

function stateIndex({ x, y, heading }) { return (y * width + x) * DELTAS.length + heading; }

function actionOffset(state, condition) { return (condition * CELL_HEADINGS + stateIndex(state)) * ACTION_COUNT; }

function move(state, action) {
  if (action === 1 || action === 2) {
    return { state: { ...state, heading: (state.heading + (action === 1 ? 3 : 1)) % 4 }, event: 'turned' };
  }
  const [dx, dy] = DELTAS[state.heading], sign = action === 3 ? -1 : 1;
  const x = state.x + sign * dx, y = state.y + sign * dy;
  if (!inArena(x, y)) return { state, event: 'blocked' };
  return { state: { x, y, heading: state.heading }, event: 'moved' };
}

function buildBehaviorBaseline() {
  // Traverse legal actions backwards once to make the shortest-action baseline exact in the nominal grid.
  const incoming = Array.from({ length: CELL_HEADINGS }, () => []);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!inArena(x, y)) continue;
    for (let heading = 0; heading < DELTAS.length; heading++) {
      const state = { x, y, heading }, from = stateIndex(state);
      for (let action = 0; action < ACTION_COUNT; action++) {
        const next = move(state, action);
        if (next.event !== 'blocked') incoming[stateIndex(next.state)].push({ from, action });
      }
    }
  }
  const goal = stateIndex(dock), queue = [goal], distance = new Int16Array(CELL_HEADINGS).fill(-1);
  const actionByState = new Uint8Array(CELL_HEADINGS);
  distance[goal] = 0;
  for (let index = 0; index < queue.length; index++) {
    const to = queue[index];
    for (const { from, action } of incoming[to]) {
      if (distance[from] === distance[to] + 1) actionByState[from] = Math.min(actionByState[from], action);
      if (distance[from] !== -1) continue;
      distance[from] = distance[to] + 1;
      actionByState[from] = action;
      queue.push(from);
    }
  }
  return { distance, actionByState };
}

const BASELINE = buildBehaviorBaseline();

function randomGenerator(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ state >>> 15, state | 1);
    mixed ^= mixed + Math.imul(mixed ^ mixed >>> 7, mixed | 61);
    return ((mixed ^ mixed >>> 14) >>> 0) / 4294967296;
  };
}

function integer(value, name, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) throw Error(`${name} must be an integer from ${min} to ${max}.`);
  return value;
}

function normalizeSettings(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Choose skill training settings.');
  const { seed, episodes, trainingBodyId } = { ...SKILL_TRAINING_DEFAULTS, ...input };
  const body = SKILL_BODIES.find(profile => profile.id === trainingBodyId);
  if (!body) throw Error('Choose a supported training body.');
  return {
    seed: integer(seed, 'Seed', 0, SKILL_TRAINING_LIMITS.maxSeed),
    episodes: integer(episodes, 'Episodes', SKILL_TRAINING_LIMITS.minEpisodes, SKILL_TRAINING_LIMITS.maxEpisodes),
    trainingBodyId,
  };
}

function trainingStart(random, condition) {
  // A held-out starting pose may still be encountered as a later state in another episode.
  for (;;) {
    const state = { x: Math.floor(random() * width), y: Math.floor(random() * height), heading: Math.floor(random() * 4) };
    if (inArena(state.x, state.y) && !isDocked(state) && !HELD_OUT_STARTS.has(actionOffset(state, condition))) return state;
  }
}

function trainingResponseSeed(random) {
  let seed;
  do { seed = (Math.floor(random() * 4294967296) ^ 0xc70f013b) >>> 0; } while (HELD_OUT_SEED_SET.has(seed));
  return seed;
}

function heldOutStart(seed) {
  const random = randomGenerator(seed ^ 0x1ade45ff);
  for (;;) {
    const state = { x: Math.floor(random() * width), y: 3 + Math.floor(random() * 4), heading: Math.floor(random() * 4) };
    if (inArena(state.x, state.y)) return state;
  }
}

function greedy(qValues, offset) {
  let best = 0;
  for (let action = 1; action < ACTION_COUNT; action++) if (qValues[offset + action] > qValues[offset + best]) best = action;
  return best;
}

function transition(state, action, body, condition, random) {
  const slip = body.slipRate + (condition === 1 ? .16 : 0) + (action === 3 ? .05 : 0);
  const next = random() < slip ? { state, event: 'unanswered' } : move(state, action);
  const success = isDocked(next.state);
  const reward = success ? 24 : next.event === 'blocked' ? -6 : -1;
  return { state: next.state, event: success ? 'docked' : next.event, success, reward };
}

function episode({ start, body, condition, seed, choose, learn, record = false }) {
  const random = randomGenerator(seed), trace = [];
  let state = start, reward = 0, collisions = 0, success = false, steps = 0;
  if (record) trace.push({ step: 0, ...state, action: null, event: 'start', reward: 0 });
  while (steps < MAX_STEPS && !success) {
    const offset = actionOffset(state, condition), action = choose(offset, state);
    const next = transition(state, action, body, condition, random);
    if (learn) learn(offset, action, state, next);
    steps++;
    success = next.success;
    reward += next.reward;
    if (next.event === 'blocked') collisions++;
    state = next.state;
    if (record) trace.push({ step: steps, ...state, action: SKILL_ACTIONS[action], event: next.event, reward: next.reward });
  }
  return { success, steps, reward, collisions, durationS: Number((steps * body.stepDelay).toFixed(4)), ...(record ? { trace } : {}) };
}

function summarize(runs) {
  const episodes = runs.length;
  let successes = 0, steps = 0, totalReward = 0, collisions = 0;
  for (const run of runs) {
    if (run.success) successes++;
    steps += run.steps;
    totalReward += run.reward;
    collisions += run.collisions;
  }
  return { episodes, successes, successRate: successes / episodes, meanSteps: steps / episodes, meanReward: totalReward / episodes, collisions };
}

function evaluateHeldOut(qValues, trainingBodyId) {
  const cases = SKILL_BODIES.flatMap(body => HELD_OUT_CASES.map(({ seed, condition, start }, index) => {
    const input = { start, body, condition, seed, record: true };
    return {
      id: `${body.id}-${index + 1}`, bodyId: body.id, seed, start: { ...start }, condition: CONDITIONS[condition],
      baseline: episode({ ...input, choose: (_, state) => BASELINE.actionByState[stateIndex(state)] }),
      trained: episode({ ...input, choose: offset => greedy(qValues, offset) }),
    };
  }));
  const summaries = entries => ({ baseline: summarize(entries.map(entry => entry.baseline)), trained: summarize(entries.map(entry => entry.trained)) });
  return {
    ...summaries(cases),
    byBody: SKILL_BODIES.map(body => ({ bodyId: body.id, independentOfTrainingBody: body.id !== trainingBodyId, ...summaries(cases.filter(entry => entry.bodyId === body.id)) })),
    cases,
  };
}

/** Train only the selected authored body and evaluate the frozen policy on paired held-out trials. */
export async function runSkillTraining(input = {}, { signal, onProgress } = {}) {
  const settings = normalizeSettings(input);
  signal?.throwIfAborted();
  const trainingBody = SKILL_BODIES.find(body => body.id === settings.trainingBodyId);
  const random = randomGenerator(settings.seed), qValues = new Float64Array(CONDITIONS.length * CELL_HEADINGS * ACTION_COUNT);
  const trainingRuns = [], checkpoints = [], checkpointEvery = Math.ceil(settings.episodes / 10), startCounts = new Map();
  let successes = 0, totalReward = 0;
  for (let index = 0; index < settings.episodes; index++) {
    const exploration = .76 - .68 * index / (settings.episodes - 1);
    const condition = Math.floor(random() * CONDITIONS.length), start = trainingStart(random, condition), seed = trainingResponseSeed(random);
    const startKey = actionOffset(start, condition), startCount = startCounts.get(startKey);
    if (startCount) startCount.episodes++;
    else startCounts.set(startKey, { ...start, condition: CONDITIONS[condition], episodes: 1 });
    const run = episode({
      start, body: trainingBody, condition, seed,
      choose: offset => random() < exploration ? Math.floor(random() * ACTION_COUNT) : greedy(qValues, offset),
      learn(offset, action, state, next) {
        const nextOffset = actionOffset(next.state, condition);
        const continuation = next.success ? 0 : .95 * qValues[nextOffset + greedy(qValues, nextOffset)];
        const progress = BASELINE.distance[stateIndex(state)] - BASELINE.distance[stateIndex(next.state)];
        const learned = next.reward + .75 * progress + continuation;
        qValues[offset + action] += .24 * (learned - qValues[offset + action]);
      },
    });
    trainingRuns.push(run);
    if (run.success) successes++;
    totalReward += run.reward;
    const completed = index + 1;
    if (completed % checkpointEvery === 0 || completed === settings.episodes) {
      checkpoints.push({ episode: completed, successRate: successes / completed, meanReward: totalReward / completed });
    }
    if (completed % 50 === 0 || completed === settings.episodes) {
      onProgress?.({ completed, total: settings.episodes, trainingSuccessRate: successes / completed });
      await new Promise(resolve => setTimeout(resolve, 0));
      signal?.throwIfAborted();
    }
  }
  const training = { ...summarize(trainingRuns), checkpoints, starts: [...startCounts.values()] };
  const heldOut = evaluateHeldOut(qValues, settings.trainingBodyId);
  const policy = {
    algorithm: 'tabular-q-learning', stateOrder: 'condition, y, x, heading', actions: SKILL_ACTIONS,
    conditions: CONDITIONS, stateCount: CONDITIONS.length * CELL_HEADINGS, qValues: Array.from(qValues),
    exploration: { first: .76, last: .08 }, discount: .95, learningRate: .24, baselineDistanceShaping: .75,
  };
  const split = {
    trainingBodyId: settings.trainingBodyId, transferBodyId: SKILL_BODIES.find(body => body.id !== settings.trainingBodyId).id,
    heldOutSeeds: HELD_OUT_SEEDS, heldOutUsedForTraining: false, heldOutStartingPoseConditionsExcluded: true, pairedResponseSeeds: true,
  };
  const source = { schema: SCHEMA, settings, arena: SKILL_ARENA, bodies: SKILL_BODIES, split };
  const [inputSha256, policySha256, evaluationSha256] = await Promise.all([
    sha256(JSON.stringify(source)), sha256(JSON.stringify(policy)), sha256(JSON.stringify({ training, heldOut })),
  ]);
  signal?.throwIfAborted();
  const receipt = {
    schema: `${SCHEMA}/receipt`, inputSha256, policySha256, evaluationSha256, split,
    execution: { backend: 'browser-cpu', learnedPolicyTrained: true, foundationModelExecuted: false, uploaded: false },
    baseline: 'shortest-action nominal grid navigation, re-evaluated from the current pose',
    bodyModel: 'Cell-centre robot with profile-specific command duration and unanswered-action rate. Width and length are profile metadata; geometry is not swept.',
    collisionMetric: 'Attempts to enter an occupied cell or leave the arena; no contact forces or damage are modelled.',
    qualifications: { simulationOnly: true, realRobotRun: false, deploymentReady: false, physicalSafetyVerified: false },
  };
  return { ...source, training, heldOut, policy, receipt };
}
