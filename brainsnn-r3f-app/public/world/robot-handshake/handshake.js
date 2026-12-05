/* Offline robot handshake demonstration. Every response and sensor sample
   is synthesized on this device. No identity, command or hardware API is used. */
import { descriptorFor } from "./tag.js";

const channels = [
  {id:"vision", label:"Vision", signal:"Light intensity"},
  {id:"hearing", label:"Hearing", signal:"Sound envelope"},
  {id:"touch", label:"Touch", signal:"Contact vibration"},
  {id:"smell", label:"Smell", signal:"Air-sensor response"},
  {id:"taste", label:"Taste", signal:"Contact conductivity"},
];
const scenarios = [
  {id:"nominal", label:"Nominal exchange"},
  {id:"jitter", label:"Irregular reply timing"},
  {id:"divergent", label:"Different sensor scene"},
  {id:"missing", label:"Missing sensor evidence"},
  {id:"wrong-tag", label:"Different test tag"},
  {id:"stale", label:"Stale challenge response"},
  {id:"delayed", label:"Consistently late reply"},
  {id:"unregistered", label:"Unregistered device"},
];
const defaults = Object.freeze({
  minCorrelation:0.75, maxJitterMs:20, maxDelayMs:150, minChannels:3,
  enabledChannels:Object.freeze(["vision","hearing","touch","smell"]),
});
const count = 64;
const tagThreshold = 0.80;
const status = (result, detail) => ({status:result, detail});
const bound = (value, low, high) => Math.min(high, Math.max(low, value));

function cleanSettings(raw = {}) {
  function numeric(name, low, high) {
    const value = raw[name];
    return Number.isFinite(value) ? bound(value, low, high) : defaults[name];
  }
  const enabled = Array.isArray(raw.enabledChannels) ? raw.enabledChannels : defaults.enabledChannels;
  return {
    minCorrelation:numeric("minCorrelation", -1, 1), maxJitterMs:numeric("maxJitterMs",0,1000),
    maxDelayMs:numeric("maxDelayMs",0,5000), minChannels:Math.round(numeric("minChannels",1,5)),
    enabledChannels:channels.map(c => c.id).filter(id => enabled.includes(id)),
  };
}

function generator(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let n = Math.imul(state ^ state >>> 15, state | 1);
    n ^= n + Math.imul(n ^ n >>> 7, n | 61);
    return ((n ^ n >>> 14) >>> 0) / 4294967296;
  };
}

// Every channel uses a common normalized instrument range of [0,1].
// The floor rejects traces with <1% standard deviation of full scale.
function correlation(a,b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length < 3 || a.length !== b.length
      || !a.every(Number.isFinite) || !b.every(Number.isFinite)) return null;
  const mean = list => list.reduce((sum,x) => sum+x, 0) / list.length;
  const ma = mean(a), mb = mean(b);
  let va=0, vb=0, covariance=0;
  for (let i=0; i<a.length; i++) {
    const x = a[i]-ma, y = b[i]-mb;
    va += x*x; vb += y*y; covariance += x*y;
  }
  if (Math.min(va,vb) <= a.length * 0.01**2) return null;
  return bound(covariance / Math.sqrt(va*vb), -1, 1);
}

function simulateChannel(channel,index,seed,scenario,settings) {
  const rng = generator(seed + 3803*index);
  const phase1 = rng()*Math.PI*2, phase2 = rng()*Math.PI*2;
  const a = [], b = [];
  const available = settings.enabledChannels.includes(channel.id);
  const missing = scenario === "missing" && index !== 0 && index !== 2;
  for (let i=0; i<count && available; i++) {
    const t = (i/count)*2*Math.PI;
    const signal = 0.5 + 0.22*Math.sin((1 + index%3)*t + phase1)
                       + 0.11*Math.cos((2.5+index*0.5)*t + phase2);
    const localNoise = (rng()-0.5)*0.07, peerNoise = (rng()-0.5)*0.08;
    a.push(signal+localNoise);
    if (missing) continue;
    if (scenario === "missing" && index === 2) {
      b.push(0.5 + peerNoise*0.03);
    } else if (scenario === "divergent") {
      const other = 0.5 + 0.24*Math.sin((7+index)*t + phase2)
                        + 0.12*Math.cos((10+index)*t + phase1);
      b.push(other+peerNoise);
    } else {
      b.push(0.05+0.90*signal+peerNoise);
    }
  }
  return scoreChannel(channel, a, b, settings);
}

function scoreChannel(channel, a, b, settings) {
  const available = settings.enabledChannels.includes(channel.id);
  const r = available ? correlation(a,b) : null;
  let result = "DISABLED";
  if (available) {
    if (!b.length) result = "MISSING";
    else if (r === null) result = "FLAT";
    else result = r >= settings.minCorrelation ? "PASS" : "FAIL";
  }
  return {...channel, a, b, correlation:r, status:result};
}

function checkSenses(traces,settings) {
  const valid = traces.filter(c => c.correlation !== null);
  if (valid.some(c => c.status === "FAIL")) {
    const failed = valid.filter(c => c.status === "FAIL").map(c => c.label).join(", ");
    return status("FAIL", failed+" fell below the correlation threshold.");
  }
  if (valid.length < settings.minChannels) {
    return status("INCONCLUSIVE", valid.length+" comparable channels; "+settings.minChannels+" required.");
  }
  return status("PASS", valid.length+" comparable channels met the threshold.");
}

function descriptor(raw) {
  if (!raw || raw.length !== 256) return null;
  const values = Array.from(raw);
  if (!values.every(v => Number.isFinite(v) && v >= 0 && v <= 1)) return null;
  return Math.max(...values)-Math.min(...values) > 0.001 ? values : null;
}

function simulateTag(presented,enrolled,scenario,seed) {
  const base = descriptor(enrolled?.descriptor);
  let sample = descriptor(presented?.descriptor);
  const result = {
    enrolledSeed:enrolled?.seed ?? null, presentedSeed:presented?.seed ?? null,
    reference:base, observed:null, similarity:null, threshold:tagThreshold, source:"Simulated reread of generated branch occupancy",
  };
  if (!sample || !base) {
    return {...result, check:status("INCONCLUSIVE","A readable tag and an enrolled reference are required.")};
  }
  if (scenario === "wrong-tag") {
    let alternateSeed = ((presented.seed ?? 0) + 1) >>> 0;
    if (alternateSeed === enrolled.seed) alternateSeed = (alternateSeed + 1) >>> 0;
    const alternate = descriptorFor(alternateSeed,presented.params);
    sample = descriptor(alternate);
    result.source = "Independently grown substitute tag";
    result.presentedSeed = alternateSeed;
    if (!sample) {
      return {...result, check:status("INCONCLUSIVE","Substitute tag evidence unavailable.")};
    }
  }
  const rng = generator(seed ^ 0x892b7d);
  result.observed = sample.map(value => bound(value * (0.94 + 0.12 * rng()), 0, 1));
  result.similarity = tagOverlap(base, result.observed);
  return {...result, check: tagDecision(result.similarity)};
}

function tagOverlap(reference, observed) {
  if (!reference || !observed) return null;
  let intersection = 0, union = 0;
  for (let i = 0; i < reference.length; i++) {
    intersection += Math.min(observed[i], reference[i]);
    union += Math.max(observed[i], reference[i]);
  }
  return union > 0 ? intersection / union : null;
}

function tagDecision(similarity) {
  if (similarity === null) return status("INCONCLUSIVE","A readable tag and an enrolled reference are required.");
  return status(similarity >= tagThreshold ? "PASS" : "FAIL",
    "Occupancy overlap " + Math.round(similarity * 100) + "% against an 80% model threshold.");
}

function makeChallenge() {
  const bytes = new Uint8Array(16);
  let fresh = false;
  try {
    globalThis.crypto.getRandomValues(bytes);
    fresh = true;
  } catch {
    // An illustrative sequence keeps the timing panel usable if local entropy is unavailable.
    bytes.set([31,83,12,159,21,67,137,207,38,111,178,59,91,34,201,144]);
  }
  return {
    issued:Array.from(bytes, x=>x.toString(16).padStart(2,"0")).join(""),
    bytes, fresh, source:fresh?"Local random challenge":"Illustrative fixed challenge",
  };
}

function timingRun(scenario,settings,seed) {
  const {bytes,issued,source,fresh} = makeChallenge();
  // Timestamps are synthetic offsets. New challenge bytes choose the pulse intervals.
  const sentMs=[0];
  for (let i=1;i<8;i++) sentMs.push(sentMs[i-1]+240+(bytes[i]%101));
  const rng=generator(seed ^ 0x1725f9);
  const delaysMs=sentMs.map((_,i)=>{
    if (scenario === "jitter") return [32,132,45,143,55,138,41,125][i];
    return (scenario === "delayed"?240:78) + Math.round((rng()-0.5)*12);
  });
  const receivedMs=sentMs.map((t,i)=>t+delaysMs[i]);
  const returned=scenario==="stale" ? (issued==="0".repeat(32)?"f":"0").repeat(32) : issued;
  const challenge={issued,returned,source,fresh,matched:issued===returned};
  const timing = pulseMetrics(sentMs, receivedMs);
  return {timing, challenge, check: timingDecision(challenge, timing, settings)};
}

function pulseMetrics(sentMs, receivedMs) {
  const delaysMs = receivedMs.map((received, i) => received - sentMs[i]);
  const sorted = [...delaysMs].sort((a, b) => a - b);
  const medianDelayMs = (sorted[3] + sorted[4]) / 2;
  const jitterMs = Math.sqrt(delaysMs.reduce((total, value) => total + (value - medianDelayMs) ** 2, 0) / delaysMs.length);
  return {sentMs, receivedMs, delaysMs, medianDelayMs, jitterMs};
}

function timingDecision(challenge, {medianDelayMs, jitterMs}, settings) {
  const failures=[];
  if (challenge.issued !== challenge.returned) failures.push("Challenge differs");
  if (medianDelayMs > settings.maxDelayMs) failures.push("Reply delay exceeds limit");
  if (jitterMs > settings.maxJitterMs) failures.push("Timing jitter exceeds limit");
  if (failures.length) return status("FAIL",failures.join(". ")+".");
  if (!challenge.fresh) return status("INCONCLUSIVE","Local random challenge unavailable.");
  return status("PASS","Challenge echoed within both timing limits.");
}

function registrationDecision(deviceId) {
  return deviceId === "R-B" ? status("PASS","Robot B matches the demo registration.") :
    status("FAIL","Device absent from the demo registration.");
}

function overallDecision(checks) {
  const states = Object.values(checks).map(c => c.status);
  return states.includes("FAIL") ? "FAIL" : states.includes("INCONCLUSIVE") ? "INCONCLUSIVE" : "PASS";
}

function run(options={}) {
  const scenario=options.scenario ?? "nominal";
  if (!scenarios.some(entry => entry.id===scenario)) throw new RangeError("Unknown scenario");
  const settings=cleanSettings(options.settings);
  const sampleSeed=Number.isFinite(options.sampleSeed)?options.sampleSeed>>>0:42;
  const traces=channels.map((c,i)=>simulateChannel(c,i,sampleSeed,scenario,settings));
  const {check:tagCheck,...tag}=simulateTag(options.tag,options.enrolledTag,scenario,sampleSeed);
  const {timing,challenge,check:timingCheck}=timingRun(scenario,settings,sampleSeed);
  const registered=scenario!=="unregistered";
  const credential={registered, deviceId:registered?"R-B":"R-X", source:"Scripted local registration fixture"};
  const checks={
    tag:tagCheck, senses:checkSenses(traces,settings), timing:timingCheck,
    credential:registrationDecision(credential.deviceId),
  };
  const outcome = overallDecision(checks);
  return {
    schemaVersion:1, simulated:true, outcome, scenario, sampleSeed, settings,
    checks, channels:traces, sampleWindowMs:2000, tag, timing, challenge, credential,
  };
}
export {run, correlation, defaults, scenarios, channels, scoreChannel, checkSenses,
  tagOverlap, tagDecision, pulseMetrics, timingDecision, registrationDecision, overallDecision};
