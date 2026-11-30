import { createHash } from 'node:crypto';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

import {
  MAX_CAMERA_EVIDENCE_BYTES, evaluateCameraZone, parseCameraEvidence, validateCameraZone,
} from '../../brainsnn-r3f-app/public/world/site-camera-zones.mjs';

const LABELS = 'brainsnn.site-camera-labels.v1';
const FREEZE = 'brainsnn.site-camera-calibration.v1';
const RESULT = 'brainsnn.site-camera-benchmark.v1';
const TARGET = Object.freeze({ occupiedRecall: 0.90, emptyFalsePositiveRate: 0.05,
  scorableTotal: 100, heldOutOccupied: 10, heldOutEmpty: 20 });
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]));
  }
  return value;
}

const fingerprint = value => sha256(JSON.stringify(canonical(value)));

function requireData(condition, message) {
  if (!condition) throw new Error(message);
}

function modelIdentity(bundle) {
  return fingerprint(bundle.model);
}

function verifyDistinctFrames(frames) {
  const seen = new Set();
  for (const frame of frames) {
    requireData(!seen.has(frame.image.sha256), 'Duplicate frame JPEG in a visit. Increase the sampling interval or remove duplicates.');
    seen.add(frame.image.sha256);
  }
}

// A template is bound to both the exact input bytes and the zone the reviewer saw.
export function labelTemplate(bundle, evidenceSha256, zone) {
  return {
    schema: LABELS, cameraId: bundle.cameraId, viewId: bundle.viewId, visitId: bundle.visitId,
    evidenceSha256, sourceSha256: bundle.source.sha256, zoneSha256: fingerprint(zone),
    captureKind: bundle.source.kind === 'authored' ? 'authored' : 'unconfirmed', reviewer: '',
    frames: bundle.frames.map(f => ({
      id: f.id, imageSha256: f.image.sha256, capturedAtUtc: f.capturedAtUtc, truth: 'unlabelled', reason: '',
    })),
  };
}

function labelledVisit(bundle, evidenceSha256, zone, labels) {
  verifyDistinctFrames(bundle.frames);
  const template = labelTemplate(bundle, evidenceSha256, zone);
  for (const key of ['schema', 'cameraId', 'viewId', 'visitId', 'evidenceSha256', 'sourceSha256', 'zoneSha256']) {
    requireData(labels?.[key] === template[key], 'Labels do not match this visit or zone (' + key + ').');
  }
  requireData(['site-visit', 'authored'].includes(labels.captureKind), 'Select site visit or authored example in the annotation form.');
  requireData(bundle.source.kind !== 'authored' || labels.captureKind === 'authored', 'An authored observation bundle cannot be designated a site visit.');
  requireData(typeof labels.reviewer === 'string' && labels.reviewer.trim().length > 0
    && labels.reviewer.trim().length <= 160, 'Provide a reviewer name up to 160 characters.');
  requireData(Array.isArray(labels.frames) && labels.frames.length === bundle.frames.length,
    'Supply one ground-truth label for every evidence frame.');
  const byId = new Map(labels.frames.map(f => [f?.id, f]));
  return bundle.frames.map(f => {
    const label = byId.get(f.id);
    requireData(label?.imageSha256 === f.image.sha256 && label.capturedAtUtc === f.capturedAtUtc,
      'Ground-truth label missing or bound to the wrong image or time: ' + f.id);
    requireData(['occupied', 'empty', 'unscorable'].includes(label.truth), 'Unlabelled or invalid ground truth for ' + f.id);
    requireData(typeof label.reason === 'string' && label.reason.length <= 500
      && (label.truth !== 'unscorable' || label.reason.trim()), 'Give each unscorable frame a short reason: ' + f.id);
    return { frame: f, truth: label.truth, reason: label.reason.trim() };
  });
}

function assess(bundle, zone, threshold, visit, details = false) {
  let occupied = 0, empty = 0, unscorable = 0, hit = 0, falseAlarm = 0;
  const frames = [];
  for (const { frame, truth, reason } of visit) {
    const assessment = evaluateCameraZone(bundle, frame.id, zone, { threshold });
    const candidate = assessment.status === 'occupied-candidate';
    requireData(candidate || assessment.status === 'unknown', 'Unrecognized zone evaluation status.');
    if (truth === 'occupied') { occupied++; if (candidate) hit++; }
    else if (truth === 'empty') { empty++; if (candidate) falseAlarm++; }
    else unscorable++;
    if (details) frames.push({ id: frame.id, imageSha256: frame.image.sha256, capturedAtUtc: frame.capturedAtUtc,
      truth, reason, status: assessment.status, matchingBoxes: assessment.matches.length });
  }
  return {
    occupied, empty, unscorable, scorable: occupied + empty, total: visit.length,
    coverage: (occupied + empty) / visit.length,
    flaggedOccupied: hit, missedOccupied: occupied - hit, flaggedEmpty: falseAlarm, unflaggedEmpty: empty - falseAlarm,
    occupiedRecall: occupied ? hit / occupied : null, emptyFalsePositiveRate: empty ? falseAlarm / empty : null,
    ...(details ? { frames } : {}),
  };
}

function visitIdentity(bundle, evidenceSha256, labels) {
  return {
    visitId: bundle.visitId, sourceSha256: bundle.source.sha256, evidenceSha256,
    labelsSha256: fingerprint(labels), reviewer: labels.reviewer.trim(), captureKind: labels.captureKind,
    captureStartUtc: bundle.source.captureStartUtc, lastFrameUtc: bundle.frames.at(-1).capturedAtUtc,
    sampling: { intervalSeconds: bundle.sampling.intervalSeconds, maxFrames: bundle.sampling.maxFrames },
  };
}

function thresholdRank(a, b) {
  const aRecall = a.occupiedRecall >= TARGET.occupiedRecall;
  const bRecall = b.occupiedRecall >= TARGET.occupiedRecall;
  if (aRecall !== bRecall) return Number(bRecall) - Number(aRecall);
  if (aRecall && a.emptyFalsePositiveRate !== b.emptyFalsePositiveRate) return a.emptyFalsePositiveRate - b.emptyFalsePositiveRate;
  return b.occupiedRecall - a.occupiedRecall || a.emptyFalsePositiveRate - b.emptyFalsePositiveRate || b.threshold - a.threshold;
}

export function calibrate(bundle, evidenceSha256, rawZone, labels) {
  const zone = validateCameraZone(rawZone, bundle);
  requireData(zone.referenceSourceSha256 === bundle.source.sha256 && bundle.frames.some(f =>
    f.image.sha256 === zone.referenceFrameSha256 && f.offsetMs === zone.referenceOffsetMs),
  'Draw the zone on an actual frame from the calibration visit.');
  const visit = labelledVisit(bundle, evidenceSha256, zone, labels);
  requireData(visit.some(x => x.truth === 'occupied') && visit.some(x => x.truth === 'empty'),
    'Calibration requires labelled occupied and empty frames.');
  const floor = bundle.model.minScore;
  const thresholds = new Set([floor, zone.threshold]);
  for (let n = 1; n <= 20; n++) if (n / 20 >= floor) thresholds.add(n / 20);
  const trials = [...thresholds].filter(t => t >= floor).sort((a, b) => a - b)
    .map(threshold => ({ threshold, ...assess(bundle, zone, threshold, visit) }));
  const chosen = [...trials].sort(thresholdRank)[0];
  const payload = {
    schema: FREEZE, zone, threshold: chosen.threshold, model: bundle.model, modelSha256: modelIdentity(bundle),
    calibration: { ...visitIdentity(bundle, evidenceSha256, labels), selected: chosen, trials,
      frameHashes: bundle.frames.map(f => f.image.sha256) },
  };
  return { ...payload, sha256: fingerprint(payload) };
}

function readFreeze(frozen) {
  requireData(frozen?.schema === FREEZE, 'Expected a site camera calibration.');
  const { sha256: stored, ...payload } = frozen;
  requireData(stored === fingerprint(payload), 'Frozen calibration checksum mismatch.');
  return payload;
}

export function score(frozen, bundle, evidenceSha256, labels) {
  const setup = readFreeze(frozen);
  const calibration = setup.calibration;
  requireData(calibration.visitId !== bundle.visitId && calibration.sourceSha256 !== bundle.source.sha256,
    'Use a separate holdout visit and source recording.');
  requireData(Date.parse(bundle.source.captureStartUtc) > Date.parse(calibration.lastFrameUtc),
    'Holdout capture must start after the last calibration frame.');
  requireData(setup.modelSha256 === modelIdentity(bundle), 'Detector, provider or extraction settings changed between visits.');
  requireData(calibration.sampling.intervalSeconds === bundle.sampling.intervalSeconds,
    'Nominal sampling interval changed between visits. Use the frozen calibration interval.');
  const zone = validateCameraZone(setup.zone, bundle);
  const prior = new Set(calibration.frameHashes);
  requireData(!bundle.frames.some(f => prior.has(f.image.sha256)), 'Holdout reuses a calibration JPEG frame.');
  const visit = labelledVisit(bundle, evidenceSha256, zone, labels);
  const measured = assess(bundle, zone, setup.threshold, visit, true);
  const limitations = [];
  const field = calibration.captureKind === 'site-visit' && labels.captureKind === 'site-visit'
    && bundle.source.kind !== 'authored' && bundle.model.id !== 'authored-fixture';
  if (!field) limitations.push('Authored or non-field input.');
  if (measured.scorable + calibration.selected.scorable < TARGET.scorableTotal) limitations.push('Fewer than 100 distinct scorable frames across both visits.');
  if (measured.occupied < TARGET.heldOutOccupied || measured.empty < TARGET.heldOutEmpty) limitations.push('Holdout requires at least 10 occupied and 20 empty reference frames.');
  const meetsRates = measured.occupiedRecall !== null && measured.emptyFalsePositiveRate !== null
    && measured.occupiedRecall >= TARGET.occupiedRecall && measured.emptyFalsePositiveRate <= TARGET.emptyFalsePositiveRate;
  return { schema: RESULT, decision: !field ? 'illustrative' : limitations.length ? 'insufficient-data' : meetsRates ? 'passed' : 'missed-target',
    limitations, criteria: TARGET, cameraId: zone.cameraId, viewId: zone.viewId, zoneName: zone.zoneName,
    ...(zone.anchor ? { anchor: zone.anchor } : {}),
    zoneSha256: fingerprint(zone), model: setup.model, threshold: setup.threshold, calibrationSha256: frozen.sha256,
    calibration: { visitId: calibration.visitId, reviewer: calibration.reviewer, sourceSha256: calibration.sourceSha256,
      evidenceSha256: calibration.evidenceSha256, labelsSha256: calibration.labelsSha256, sampling: calibration.sampling,
      selected: calibration.selected },
    heldOut: { ...visitIdentity(bundle, evidenceSha256, labels), ...measured } };
}

const commands = {
  annotate: ['evidence', 'zone', 'out'], calibrate: ['evidence', 'zone', 'labels', 'out'],
  score: ['evidence', 'frozen', 'labels', 'out'], 'export-zone': ['frozen', 'out'],
};
const usage = Object.entries(commands).map(([cmd, options]) => cmd + ' ' + options.map(k => '--' + k + ' FILE').join(' ')).join('\n');

async function textFile(path, limit) {
  requireData((await stat(path)).size <= limit, 'Input exceeds size limit: ' + path);
  return readFile(path, 'utf8');
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === '--help' || command === '-h') { console.log(usage); return; }
  requireData(Object.hasOwn(commands, command), 'Choose a command:\n' + usage);
  const keys = commands[command];
  const { values } = parseArgs({ args, options: Object.fromEntries(keys.map(k => [k, { type: 'string' }])) });
  requireData(keys.every(k => values[k]), 'Expected: ' + usage.split('\n').find(l => l.startsWith(command + ' ')));
  const frozen = values.frozen && JSON.parse(await textFile(values.frozen, 512 * 1024));
  let output;
  if (command === 'export-zone') {
    const setup = readFreeze(frozen);
    output = { ...setup.zone, threshold: setup.threshold };
  } else {
    const raw = await textFile(values.evidence, MAX_CAMERA_EVIDENCE_BYTES);
    const bundle = await parseCameraEvidence(raw);
    const evidenceSha256 = sha256(raw);
    const zone = validateCameraZone(values.zone ? JSON.parse(await textFile(values.zone, 64 * 1024)) : readFreeze(frozen).zone, bundle);
    if (command === 'annotate') {
      verifyDistinctFrames(bundle.frames);
      const template = await readFile(new URL('./label-visit.html', import.meta.url), 'utf8');
      const data = { labels: labelTemplate(bundle, evidenceSha256, zone), zoneName: zone.zoneName,
        classes: zone.classes, polygon: zone.polygon,
        images: bundle.frames.map(f => f.image.base64) };
      // Inject data as inert JSON. The only image bytes sent to the form are the original JPEGs.
      output = template.replace('<!--REVIEW-DATA-->', () => '<script type="application/json" id="data">' +
        JSON.stringify(data).replaceAll('<', '\\u003c') + '</script>');
    } else {
      const labels = JSON.parse(await textFile(values.labels, 512 * 1024));
      output = command === 'calibrate' ? calibrate(bundle, evidenceSha256, zone, labels) : score(frozen, bundle, evidenceSha256, labels);
    }
  }
  await writeFile(values.out, typeof output === 'string' ? output : JSON.stringify(output, null, 2) + '\n', { flag: 'wx' });
  console.log(command + ' wrote ' + values.out + (output?.decision ? ' (' + output.decision + ')' : ''));
  if (command === 'score' && output.decision !== 'passed') process.exitCode = 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
