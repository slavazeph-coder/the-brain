import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { calibrate, labelTemplate, score } from '../../scripts/world-site-camera/benchmark.mjs';
import { parseCameraEvidence, registerCameraZone } from '../../brainsnn-r3f-app/public/world/site-camera-zones.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const cli = fileURLToPath(new URL('../../scripts/world-site-camera/benchmark.mjs', import.meta.url));
// Baseline 8 x 8 greyscale JPEG header. Each entropy-coded tail encodes a different
// solid grey pixel value, giving both visits genuinely distinct, authored images.
const jpeg = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAIBAQEBAQIBAQECAgICAgQDAgICAgUEBAMEBgUGBgYFBgYGBwkIBgcJBwYGCAsICQoKCgoKBggLDAsKDAkKCgr/wAALCAAIAAgBAREA/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/9oACAEBAAA/AA==', 'base64');
const model = {
  id: 'MirilAI/WALDO41-YOLOv26', variant: 'S', revision: '75add1ffe4cdb55e7519eccb5c58cf6e1ae44bb3',
  sha256: '03026e4b13f90cc2bac6d6d6ff422f921c67d78b6bb67ae00c32723d97de7aaf', provider: 'CPUExecutionProvider', minScore: .05,
};

async function visit(start, count, day, options = {}) {
  const startUtc = '2026-11-' + day + 'T10:00:00.000Z';
  const intervalSeconds = options.intervalSeconds ?? 1;
  const frames = Array.from({ length: count }, (_, i) => {
    const value = start + i;
    assert.ok(value >= 0 && value < 126);
    const tail = value < 63 ? [0xfc, 3 + value * 4, 0xaf] : [0xfd, 4 + (value - 63) * 4, 0xaf];
    const bytes = Buffer.concat([jpeg, Buffer.from([...tail, 0xff, 0xd9])]);
    return {
      id: 'frame-' + i, offsetMs: 1000 * intervalSeconds * i,
      capturedAtUtc: new Date(Date.parse(startUtc) + 1000 * intervalSeconds * i).toISOString(),
      image: { width: 8, height: 8, mime: 'image/jpeg', sha256: digest(bytes), base64: bytes.toString('base64') },
      detections: [{ label: 'Truck', classId: 7, score: options.truckScore?.(i) ?? (i % 2 ? .51 : .86), box: [.2, .2, .8, .8] }],
    };
  });
  const source = { name: 'clip.mp4', sha256: digest('clip' + day), captureStartUtc: startUtc,
    kind: options.authored ? 'authored' : 'video', ...options.source };
  const data = { schema: 'brainsnn.site-camera-observations.v1', cameraId: 'bay-camera', viewId: 'fixed-a', visitId: 'visit-' + day, frames, source,
    sampling: { intervalSeconds, maxFrames: count },
    model: options.authored ? { id: 'authored-fixture', minScore: 0 } : { ...model, ...options.model } };
  const raw = JSON.stringify(data);
  return { bundle: await parseCameraEvidence(raw), hash: digest(raw), raw };
}

function register({ bundle }) {
  return registerCameraZone(bundle, bundle.frames[0].id, { zoneName: 'Delivery B', polygon: [[0,0],[1,0],[1,1],[0,1]] });
}

function labels(v, zone) {
  const out = labelTemplate(v.bundle, v.hash, zone);
  // Field-declaration branches are exercised with test inputs only.
  out.reviewer = 'Fixture reviewer';
  out.captureKind = v.bundle.source.kind === 'authored' ? 'authored' : 'site-visit';
  out.frames.forEach((f, i) => { f.truth = i % 2 ? 'empty' : 'occupied'; });
  return out;
}

test('separate, reproducible calibration selects threshold without the holdout and reports exact-boundary rates', async () => {
  const first = await visit(0, 60, 20);
  const last = await visit(60, 40, 21, { truckScore: i => [0, 2].includes(i) ? .55 : i === 1 ? .87 : i % 2 ? .2 : .86 });
  const zone = register(first), truth = labels(first, zone);
  const frozen = calibrate(first.bundle, first.hash, zone, truth);
  assert.deepEqual(frozen, calibrate(first.bundle, first.hash, zone, truth));
  assert.equal(frozen.threshold, .85);
  const result = score(frozen, last.bundle, last.hash, labels(last, zone));
  assert.equal(result.decision, 'passed');
  assert.equal(result.heldOut.occupiedRecall, .9);
  assert.equal(result.heldOut.emptyFalsePositiveRate, .05);
  assert.equal(result.heldOut.missedOccupied, 2);
  assert.equal(result.heldOut.flaggedEmpty, 1);
  assert.equal(result.heldOut.frames[0].status, 'unknown');
  assert.equal(result.heldOut.unflaggedEmpty, 19);
  assert.equal(result.threshold, frozen.threshold);
  assert.deepEqual(frozen.calibration.sampling, { intervalSeconds: 1, maxFrames: 60 });
  assert.deepEqual(result.calibration.sampling, { intervalSeconds: 1, maxFrames: 60 });
  assert.deepEqual(result.heldOut.sampling, { intervalSeconds: 1, maxFrames: 40 });
  const missed = await visit(60, 40, 22, { truckScore: () => .1 });
  assert.equal(score(frozen, missed.bundle, missed.hash, labels(missed, zone)).decision, 'missed-target');
});

test('an opt-in box-center anchor stays frozen through holdout scoring and mismatched anchor labels fail', async () => {
  const first = await visit(0,60,20), last = await visit(60,40,21);
  const settings = { zoneName:'Delivery B', polygon:[[0,.3],[1,.3],[1,.7],[0,.7]] };
  const center = registerCameraZone(first.bundle,first.bundle.frames[0].id,{...settings,anchor:'box-center'});
  const bottom = registerCameraZone(first.bundle,first.bundle.frames[0].id,settings);
  assert.equal(center.anchor, 'box-center');
  assert.equal(Object.hasOwn(bottom,'anchor'), false);
  const frozen = calibrate(first.bundle,first.hash,center,labels(first,center));
  const centerResult = score(frozen,last.bundle,last.hash,labels(last,center));
  assert.equal(frozen.zone.anchor,'box-center');
  assert.equal(centerResult.anchor,'box-center');
  assert.equal(centerResult.heldOut.flaggedOccupied,20);
  assert.throws(() => score(frozen,last.bundle,last.hash,labels(last,bottom)),/zoneSha256/);
  assert.throws(() => score({...frozen,zone:bottom},last.bundle,last.hash,labels(last,bottom)),/checksum/);
  const oldFreeze = calibrate(first.bundle,first.hash,bottom,labels(first,bottom));
  const oldResult = score(oldFreeze,last.bundle,last.hash,labels(last,bottom));
  assert.equal(oldResult.heldOut.flaggedOccupied,0);
  assert.equal(Object.hasOwn(oldResult,'anchor'), false);
});

test('refuses changed weights/settings, reused visits, timestamps, calibration frames, bad labels and a modified frozen receipt', async () => {
  const first = await visit(0, 4, 20), zone = register(first), truth = labels(first, zone);
  const frozen = calibrate(first.bundle, first.hash, zone, truth);
  const cases = [
    [await visit(4,4,20), /separate holdout/],
    [await visit(4,4,21,{ source:{ sha256:first.bundle.source.sha256 } }), /separate holdout/],
    [await visit(4,4,19), /after the last/],
    [await visit(2,4,21), /reuses a calibration JPEG/],
    [await visit(4,4,21,{ model:{minScore:.3} }), /settings changed/],
    [await visit(4,4,21,{ intervalSeconds: 5 }), /sampling interval changed/],
  ];
  for (const [candidate, message] of cases) {
    assert.throws(() => score(frozen, candidate.bundle, candidate.hash, labels(candidate, zone)), message);
  }
  const candidate = await visit(4,4,21);
  const annotated = labels(candidate, zone);
  assert.throws(() => score({ ...frozen, threshold:.99 }, candidate.bundle, candidate.hash, annotated), /checksum/);
  assert.throws(() => score(frozen, candidate.bundle, candidate.hash, truth), /do not match/);
  annotated.frames[1].imageSha256 = annotated.frames[0].imageSha256;
  assert.throws(() => score(frozen, candidate.bundle, candidate.hash, annotated), /wrong image/);
  assert.throws(() => calibrate(first.bundle, first.hash, { ...zone, referenceSourceSha256:digest('other') }, truth), /calibration visit/);
  const dup = JSON.parse(candidate.raw); dup.frames[1].image = dup.frames[0].image;
  const bundle = await parseCameraEvidence(JSON.stringify(dup));
  assert.throws(() => score(frozen, bundle, digest(JSON.stringify(dup)), annotated), /Duplicate frame JPEG/);
});

test('keeps unscorable labels visible, enforces minimum sample counts, and never passes authored footage', async () => {
  const first = await visit(0, 4, 20), zone = register(first);
  const truth = labels(first, zone);
  truth.frames[1].truth = 'unscorable';
  assert.throws(() => calibrate(first.bundle, first.hash, zone, truth), /short reason/);
  truth.frames[1].reason = 'Zone partly hidden';
  const frozen = calibrate(first.bundle, first.hash, zone, truth);
  const last = await visit(4,4,21), annotated = labels(last, zone);
  annotated.frames.forEach(f => { f.truth = 'unscorable'; f.reason = 'Heavy occlusion'; });
  const r = score(frozen, last.bundle, last.hash, annotated);
  assert.equal(r.decision, 'insufficient-data');
  assert.equal(r.heldOut.coverage, 0);
  assert.equal(r.heldOut.unscorable, 4);
  assert.equal(r.heldOut.occupiedRecall, null);
  assert.equal(r.heldOut.emptyFalsePositiveRate, null);
  assert.equal(r.heldOut.frames[0].reason, 'Heavy occlusion');
  const example = await visit(0,60,20,{ authored:true });
  const exampleLast = await visit(60,40,21,{ authored:true });
  const authorZone = register(example);
  const exampleFreeze = calibrate(example.bundle,example.hash,authorZone,labels(example,authorZone));
  const authorLabels = labels(exampleLast,authorZone);
  assert.equal(score(exampleFreeze,exampleLast.bundle,exampleLast.hash,authorLabels).decision, 'illustrative');
  authorLabels.captureKind='site-visit';
  assert.throws(() => score(exampleFreeze,exampleLast.bundle,exampleLast.hash,authorLabels), /authored observation/);
});

test('offline CLI creates a blind annotation sheet, frozen threshold, per-frame report and importable zone', async t => {
  const dir = await mkdtemp(join(tmpdir(),'brainsnn-bay-'));
  t.after(() => rm(dir,{recursive:true, force:true}));
  const first = await visit(0,60,20), last = await visit(60,40,21);
  const zone = register(first);
  const files = {'a.json':first.raw,'b.json':last.raw,'zone.json':JSON.stringify(zone),
    'a-labels.json':JSON.stringify(labels(first,zone)), 'b-labels.json':JSON.stringify(labels(last,zone))};
  await Promise.all(Object.entries(files).map(([name,contents])=>writeFile(join(dir,name),contents)));
  const run = (...args) => execFileSync(process.execPath,[cli,...args],{cwd:dir, encoding:'utf8', stdio:'pipe'});
  run('annotate','--evidence','b.json','--zone','zone.json','--out','review.html');
  const html = await readFile(join(dir,'review.html'),'utf8');
  const form = JSON.parse(html.match(/<script type="application\/json" id="data">([^<]+)<\/script>/u)[1]);
  assert.equal(form.images.length,40);
  assert.equal(form.labels.frames[0].truth,'unlabelled');
  assert.equal(JSON.stringify(form).includes('"detections"'),false);
  run('calibrate','--evidence','a.json','--zone','zone.json','--labels','a-labels.json','--out','frozen.json');
  run('score','--evidence','b.json','--frozen','frozen.json','--labels','b-labels.json','--out','result.json');
  assert.equal(JSON.parse(await readFile(join(dir,'result.json'),'utf8')).decision,'passed');
  run('export-zone','--frozen','frozen.json','--out','tuned.json');
  assert.deepEqual(JSON.parse(await readFile(join(dir,'tuned.json'),'utf8')),{...zone,threshold:.85});
  assert.throws(()=>run('export-zone','--frozen','frozen.json','--out','tuned.json'),/EEXIST/);
});
