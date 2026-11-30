import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import {
  cameraBoxAnchor, evaluateCameraZone, parseCameraEvidence, registerCameraZone, validateCameraZone,
  MAX_CAMERA_EVIDENCE_BYTES, WALDO_CLASSES,
} from '../../brainsnn-r3f-app/public/world/site-camera-zones.mjs';

// Uniform 8 x 6 grayscale JPEG; all boxes and visit records in these tests are authored.
const jpeg = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAAGAAgBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAABP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AO//Z';
const sha = value => createHash('sha256').update(value).digest('hex');
const jpegHash = sha(Buffer.from(jpeg, 'base64'));
const start = '2026-11-27T12:00:00.000Z';
const square = [[.1,.1],[.8,.1],[.8,.8],[.1,.8]];

function detection(box, score = .8, label = 'Truck') {
  return {classId: WALDO_CLASSES.indexOf(label), label, box, score};
}

function observations(detections = []) {
  return {
    schema: 'brainsnn.site-camera-observations.v1', cameraId: 'yard', viewId: 'fixed-east', visitId: 'one',
    sampling: {intervalSeconds: 1, maxFrames: 128},
    source: {kind: 'authored', name: 'test pattern', sha256: sha('fixture one'), captureStartUtc: start},
    model: {id: 'authored-fixture', minScore: 0},
    frames: [{
      id: 'f1', offsetMs: 0, capturedAtUtc: start,
      image: {mime: 'image/jpeg', width: 8, height: 6, sha256: jpegHash, base64: jpeg}, detections,
    }],
  };
}

function realShape(detections) {
  const raw = observations(detections);
  raw.source.kind = 'video';
  raw.model = {
    id: 'MirilAI/WALDO41-YOLOv26', variant: 'S', revision: '75add1ffe4cdb55e7519eccb5c58cf6e1ae44bb3',
    sha256: '03026e4b13f90cc2bac6d6d6ff422f921c67d78b6bb67ae00c32723d97de7aaf',
    provider: 'CPUExecutionProvider', minScore: .2,
  };
  return raw;
}
const parse = raw => parseCameraEvidence(JSON.stringify(raw));
const zoneFor = (b, polygon = square) => registerCameraZone(b, 'f1', {zoneName:'Delivery bay', polygon});

test('a bottom-center in a registered zone is a historical sighting candidate, including edges', async () => {
  const rows = [
    detection([.18,0,.22,.12]),                    // bottom inside, center above zone
    detection([.72,.6,.88,.8],.5),                 // bottom center exactly at corner
    detection([.2,.4,.3,.94]),                     // center inside; bottom outside
    detection([.12,.1,.14,.11],.49),
    detection([.15,.12,.25,.25],.99,'Person'),
  ];
  const b = await parse(observations(rows));
  const zone = zoneFor(b);
  const result = evaluateCameraZone(b,'f1',zone);
  assert.deepEqual(result, {status:'occupied-candidate',matches:rows.slice(0,2),frameId:'f1',capturedAt:start,zoneName:'Delivery bay'});
  assert.equal(evaluateCameraZone(b,'f1',zone,{threshold:.9}).status,'unknown');
  assert.equal(evaluateCameraZone(b,'f1',zone,{threshold:1}).matches.length,0);
  assert.equal(zone.threshold,.5);
  assert.equal(zone.referenceFrameSha256,jpegHash);
  assert.ok(Object.isFrozen(result.matches));
  assert.ok(Object.isFrozen(b.frames[0].detections[0].box));
});

test('an empty frame, poor score or detection outside a concave polygon stays unknown', async () => {
  const poly = [[.1,.1],[.9,.1],[.9,.4],[.4,.4],[.4,.9],[.1,.9]];
  for (const reverse of [false, true]) {
    const points = reverse ? [...poly].reverse() : poly;
    const b = await parse(observations([detection([.58,.2,.62,.6])]));
    assert.equal(evaluateCameraZone(b,'f1',zoneFor(b,points)).status,'unknown');
  }
  const b = await parse(observations());
  assert.equal(evaluateCameraZone(b,'f1',zoneFor(b)).status,'unknown');
  assert.throws(() => evaluateCameraZone(b,'missing',zoneFor(b)),/Frame/);
  assert.throws(() => zoneFor(structuredClone(b)),/verify/);
});

test('explicit box-center registration excludes boxes entirely centered above the bay and includes center points on edges', async () => {
  const above = detection([.14, 0, .24, .12]);
  const below = detection([.18, .42, .3, .94]);
  const atCorner = detection([.75, .72, .85, .88]);
  const b = await parse(observations([above, below, atCorner]));
  const options = {zoneName:'A', polygon:square};
  const legacy = registerCameraZone(b, 'f1', options);
  assert.equal(legacy.schema,'brainsnn.site-camera-zone.v1');
  assert(!Object.hasOwn(legacy,'anchor'));
  assert.equal(JSON.stringify(legacy), JSON.stringify(registerCameraZone(b,'f1',{...options, anchor:'bottom-center'})));
  assert.deepEqual(evaluateCameraZone(b,'f1',legacy).matches, [above]);
  const center = registerCameraZone(b,'f1',{...options,anchor:'box-center'});
  assert.equal(center.schema,'brainsnn.site-camera-zone.v2');
  assert.equal(center.anchor,'box-center');
  assert.deepEqual(cameraBoxAnchor(atCorner.box,center.anchor),[.8,.8]);
  assert.deepEqual(evaluateCameraZone(b,'f1',JSON.parse(JSON.stringify(center))).matches, [below,atCorner]);
});

test('registration rejects unknown anchors, ambiguous versions and scoring-time substitutions', async () => {
  const b = await parse(observations());
  const settings = {zoneName:'A',polygon:square};
  const legacy = registerCameraZone(b,'f1',settings);
  const center = registerCameraZone(b,'f1',{...settings,anchor:'box-center'});
  const {anchor, ...missingAnchor} = center;
  for (const bad of [{...legacy,anchor:'box-center'}, {...legacy,anchor:'bottom-center'}, missingAnchor,
    {...center,anchor:'bottom-center'}, {...center,anchor:'top-left'}, {...legacy,schema:'brainsnn.site-camera-zone.v3'}]) {
    assert.throws(() => validateCameraZone(bad,b), /zone|anchor/i);
  }
  for (const invalid of [null, false, 'bottom', 'top-left']) {
    assert.throws(() => registerCameraZone(b,'f1',{...settings, anchor:invalid}), /anchor/);
  }
  assert.throws(() => evaluateCameraZone(b,'f1',legacy,{anchor:'box-center'}), /threshold/);
  assert.throws(() => evaluateCameraZone(b,'f1',center,{anchor:'bottom-center'}), /threshold/);
});

test('zone registration can move across visits on the same fixed view, never between camera setups or provenance kinds', async () => {
  const b = await parse(realShape());
  const zone = zoneFor(b);
  const saved = JSON.parse(JSON.stringify(zone));
  const later = realShape([detection([.3,.2,.5,.6])]);
  later.visitId = 'two'; later.source.sha256 = sha('another capture');
  later.source.captureStartUtc = later.frames[0].capturedAtUtc = '2026-11-29T15:01:22.000Z';
  const visit = await parse(later);
  assert.equal(evaluateCameraZone(visit,'f1',validateCameraZone(saved,visit)).status,'occupied-candidate');
  for (const bad of [{cameraId:'other'}, {viewId:'moved'}, {width:4}, {height:7}, {referenceSourceKind:'authored'},
    {referenceFrameSha256:sha('different preview')}, {referenceOffsetMs:-1}]) {
    assert.throws(() => validateCameraZone({...saved,...bad},b));
  }
  const authored = await parse(observations());
  assert.throws(() => validateCameraZone(saved,authored),/source kinds/);
  assert.throws(() => evaluateCameraZone(b,'f1',zone,{threshold:.19}),/extraction/);
  assert.throws(() => validateCameraZone({...saved,threshold:.19},b),/extraction/);
  assert.throws(() => validateCameraZone({...saved,approveHold:true},b),/fields/);
  assert.throws(() => evaluateCameraZone(visit,'f1',zone,{threshold:null}));
});

test('normalized polygons reject backtracking edges, crossings, repeated vertices and zero area', async () => {
  const b = await parse(observations());
  for (const bad of [[],[[0,0],[1,1]],[[0,0],[1,1],[0,1],[1,0]],[[0,0],[.5,.5],[1,1]],
    [[0,0],[1,0],[.5,0],[1,1]], [[0,0],[1,0],[1,1],[0,0]], [[0,0],[1,0],[1,1],[0,1],[.5,0]],
    [[0,0],[1,0],[1.1,1]], Array(33).fill([0,0])]) assert.throws(() => zoneFor(b,bad));
  const polygon = structuredClone(square);
  const zone = zoneFor(b,polygon);
  polygon[0][0] = 0;
  assert.equal(zone.polygon[0][0],.1);
  assert.ok(Object.isFrozen(zone.polygon[0]));
  for (const classes of [[],['truck'],['Truck','Truck']]) {
    assert.throws(() => registerCameraZone(b,'f1',{zoneName:'bay',polygon,classes}));
  }
});

test('preserves actual variable-rate offsets and validates the sampling request and frame cap', async () => {
  const report = realShape();
  report.frames = [0, 1990, 2011].map((offsetMs, i) => ({
    ...report.frames[0], id: 'frame-' + i, offsetMs, capturedAtUtc: new Date(Date.parse(start) + offsetMs).toISOString(),
  }));
  const parsed = await parse(report);
  assert.deepEqual(parsed.frames.map(f => f.offsetMs), [0, 1990, 2011]);
  assert.deepEqual(parsed.sampling, {intervalSeconds: 1, maxFrames: 128});
  assert.ok(Object.isFrozen(parsed.sampling));
  for (const sampling of [null, undefined, {}, {intervalSeconds:0, maxFrames:3}, {intervalSeconds:'1', maxFrames:3},
    {intervalSeconds:1, maxFrames:2}, {intervalSeconds:1, maxFrames:129}, {intervalSeconds:1, maxFrames:2.5},
    {intervalSeconds:4, maxFrames:3}]) {
    await assert.rejects(parse({...report, sampling}));
  }
});

test('rejects altered inline bytes, misleading image dimensions, non-worker model identity, and malformed timing', async () => {
  for (const edit of [
    o => {o.frames[0].image.sha256 = sha('wrong');}, o => {o.frames[0].image.width = 2;},
    o => {o.frames[0].image.base64 = 'AA==';}, o => {o.frames[0].image.mime = 'image/png';},
    o => {o.frames[0].image.base64 = jpeg + ' ';}, o => {o.frames[0].image.base64 = 'A'.repeat(350000);},
    o => {o.model.sha256 = sha('other model');}, o => {o.model.variant = 'L';},
    o => {o.source.kind = 'authored';}, o => {o.model.provider = 'unknown';}, o => {o.model.minScore = 0;},
    o => {o.source.sha256 = 12;},
    o => {o.frames[0].capturedAtUtc = '2026-11-27T12:00:00.001Z';},
    o => {o.source.captureStartUtc = o.frames[0].capturedAtUtc = '2026-02-30T12:00:00.000Z';},
    o => {o.frames = [o.frames[0],structuredClone(o.frames[0])];},
    o => {o.frames[0].detections = [detection([0,0,1,1],.19)];},
    o => {o.frames[0].detections = [detection([.3,.2,.1,.8])];},
    o => {o.frames[0].detections = [{...detection([0,0,1,1]),classId:2}];},
    o => {o.frames[0].detections = [detection([0,0,1,1],.9,'Forklift')];},
    o => {o.frames[0].detections = Array(301).fill(detection([0,0,1,1]));},
    o => {o.frames[0].detections = [{...detection([0,0,1,1]),confirmed:true}];},
    o => {o.source.kind = 'image';o.frames[0].offsetMs = 1;o.frames[0].capturedAtUtc = '2026-11-27T12:00:00.001Z';},
  ]) {
    const raw = realShape();
    edit(raw);
    await assert.rejects(parse(raw));
  }
  await assert.rejects(parseCameraEvidence(' '.repeat(MAX_CAMERA_EVIDENCE_BYTES + 1)),/24 MiB/);
});
