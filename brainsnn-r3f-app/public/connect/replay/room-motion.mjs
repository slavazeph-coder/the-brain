// Learn the rhythm of a reviewed demonstration on this device. Moving pixels
// can include camera motion. They cannot prove object identity, contact,
// cleanliness or task completion. No joints or robot commands are inferred.
import { analyzeTaskVideo, motionThreshold } from './task-video.mjs';

export async function analyzeRoomVideo(file, {signal, onProgress} = {}) {
  return analyzeTaskVideo(file, {signal, onProgress, includeMotion:true});
}

const maxSteps = 6;
const minStepMs = 500;
const fraction = x => Number.isFinite(x) && x >= 0 && x <= 1;
const check = (ok, message) => { if (!ok) throw Error(message); };

function timeline(review) {
  const {durationSec, sampleCount, motion} = review ?? {};
  check(Number.isFinite(durationSec) && durationSec >= 2 && durationSec <= 180 &&
    Array.isArray(motion) && motion.length >= 2 && motion.length <= 120 &&
    sampleCount === motion.length + 1 && Array.from(motion).every(fraction),
    'Analyze a complete room video before marking its steps.');
  const duration = Math.round(durationSec * 1000);
  // Match the sampler's bin centres. Extend first/last differences to
  // the ends of the clip so the timeline has neither gaps nor overlaps.
  const edges = Array.from({length:sampleCount}, (_, i) => !i ? 0 : i === motion.length
    ? duration : Math.round((i + 0.5) * durationSec * 1000 / sampleCount));
  const active = motion.map(x => x >= motionThreshold);
  return {duration, edges, motion, active};
}

// Choose all boundaries together, favouring pauses but penalizing very
// uneven intervals. A valid step must include two adjacent moving samples.
// The number of actions comes from the reviewer, never the motion signal.
export function proposeCuts(review, n) {
  check(Number.isInteger(n) && n >= 1 && n <= maxSteps, 'Choose between one and six steps.');
  const {duration, edges, motion, active} = timeline(review);
  const length = motion.length, peak = Math.max(motionThreshold, ...motion);
  const cuts = Array.from({length:n + 1}, () => Array(length + 1));
  cuts[0][0] = {cost:0, marks:[0]};
  for (let step = 1; step <= n; step++) {
    for (let from = 0; from < length; from++) {
      const prefix = cuts[step - 1][from];
      if (!prefix) continue;
      let moving = false;
      for (let to = from + 2; to <= length; to++) {
        moving ||= active[to - 2] && active[to - 1];
        const span = edges[to] - edges[from];
        if (!moving || span < minStepMs) continue;
        const activity = to === length ? 0 : (motion[to - 1] + motion[to]) / (2 * peak);
        const cost = prefix.cost + activity + 0.45 * (span * n / duration - 1) ** 2;
        if (!cuts[step][to] || cost < cuts[step][to].cost) {
          cuts[step][to] = {cost, marks:[...prefix.marks, edges[to]]};
        }
      }
    }
  }
  const result = cuts[n][length];
  check(result, 'Too little sustained motion for that many steps. Choose fewer steps or record a longer take.');
  return result.marks;
}

function windowSamples({edges, duration, active}, start, end) {
  check(Number.isInteger(start) && Number.isInteger(end) && start >= 0 &&
    end <= duration && end - start >= minStepMs, 'Keep each step inside the clip and at least half a second long.');
  // A transition belongs to exactly one adjacent step, including after an
  // off-grid edit. Ignore isolated frame changes (for example a jump cut).
  const moving = active.map((value, i) => {
    const center = (edges[i] + edges[i + 1]) / 2;
    return value && center >= start && center < end;
  });
  const indices = [];
  for (let i = 0; i < moving.length; i++) {
    if (moving[i] && (moving[i - 1] || moving[i + 1])) indices.push(i);
  }
  check(indices.length >= 2, 'No sustained motion in this step. Adjust its marks or record a longer take.');
  return indices;
}

// Fit a monotone timing curve to the observed amount of visual change.
// Square-root weighting reduces the influence of a sudden large movement.
// A demonstrated pause remains a plateau in the simulated replay.
export function learnTrace(review, startMs, endMs) {
  const time = timeline(review);
  const indices = windowSamples(time, startMs, endMs);
  const integral = ms => indices.reduce((sum, i) => {
    const overlap = Math.min(ms, time.edges[i + 1]) - Math.max(startMs, time.edges[i]);
    return sum + Math.max(0, overlap) * Math.sqrt(time.motion[i]);
  }, 0);
  const total = integral(endMs);
  return Array.from({length:12}, (_, i) =>
    Math.round(1000 * integral(startMs + (endMs - startMs) * i / 11) / total));
}

// One-shot, same-viewpoint motion classification. Keep templates in memory
// behind opaque keys so a JSON download cannot accidentally serialize them.
const templates = new WeakMap();
const skills = ['towel', 'waste', 'supplies', 'pillow', 'wipe', 'personal'];

function signature(review, time, start, end) {
  check(Array.isArray(review.motionGrid) && review.motionGrid.length === time.motion.length,
    'Record video to compare motion patterns.');
  return windowSamples(time, start, end).map(i => {
    const cells = review.motionGrid[i];
    check(Array.isArray(cells) && cells.length === 32 && Array.from(cells).every(fraction) &&
      Math.abs(cells.reduce((sum, x) => sum + x, 0) - 1) < 1e-6,
      'Missing spatial motion measurements. Record a new clip.');
    return {area:time.motion[i], shape:cells.map(Math.sqrt)};
  });
}

function checkedSource(review) {
  check(typeof review?.sha256 === 'string' && /^[0-9a-f]{64}$/.test(review.sha256),
    'Teach from a recorded clip before trying a second take.');
  return review.sha256;
}

export function teachRoomSkills(review, steps) {
  const source = checkedSource(review), time = timeline(review);
  check(Array.isArray(steps) && steps.length > 0 && steps.length <= maxSteps, 'Review one to six examples.');
  const examples = [];
  let last = 0;
  for (const step of steps) {
    check(skills.includes(step?.skill) && step.startMs >= last, 'Use reviewed room skills in time order.');
    examples.push({skill:step.skill, frames:signature(review, time, step.startMs, step.endMs)});
    last = step.endMs;
  }
  const handle = Object.freeze({});
  templates.set(handle, {source, examples});
  return handle;
}

// Dynamic time warping compares the signed spatial distribution of changed
// pixels (squared Hellinger distance) and how much of the image moved.
// Weight diagonal steps twice so each path has the same total weight.
function distance(a, b) {
  let prev = Array(b.length + 1).fill(Infinity);
  prev[0] = 0;
  for (const x of a) {
    const row = [Infinity];
    for (let j = 0; j < b.length; j++) {
      const y = b[j];
      const overlap = x.shape.reduce((sum, v, k) => sum + v * y.shape[k], 0);
      const size = Math.abs(x.area - y.area) / Math.max(x.area, y.area);
      const cost = 0.85 * Math.max(0, 1 - overlap) + 0.15 * size;
      row.push(Math.min(prev[j] + 2 * cost, Math.min(prev[j + 1], row[j]) + cost + 0.04));
    }
    prev = row;
  }
  return Math.min(1, prev.at(-1) / (a.length + b.length));
}

export function recognizeRoomSkills(model, review, cuts) {
  const taught = templates.get(model);
  check(taught, 'Teach Grace a reviewed example first.');
  check(checkedSource(review) !== taught.source, 'Use a different recording for the second take.');
  const time = timeline(review);
  check(Array.isArray(cuts) && cuts.length >= 2 && cuts.length <= maxSteps + 1,
    'Mark one to six steps to compare.');
  return Array.from({length:cuts.length - 1}, (_, i) => {
    const frames = signature(review, time, cuts[i], cuts[i + 1]);
    const matches = taught.examples.map(example =>
      ({skill:example.skill, distance:distance(example.frames, frames)})).sort((a,b) => a.distance - b.distance);
    const best = matches[0], other = matches.find(x => x.skill !== best.skill);
    // Heuristic rejection thresholds, not calibrated confidence. Even a
    // strong match is a suggestion requiring explicit human confirmation.
    const clear = best.distance <= 0.28 && (!other || other.distance - best.distance >= 0.08);
    return {skill:clear ? best.skill : null, distance:Math.round(best.distance * 1000) / 1000};
  });
}
