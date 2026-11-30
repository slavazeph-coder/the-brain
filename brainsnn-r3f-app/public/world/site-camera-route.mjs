/** Compare two simulated routes using a camera review and a separately placed no-go rectangle. */
import {LIMITS, RouteUnavailableError, normalizeWorld, numeric, planningGate, routeWorld} from './core.mjs';
import {sha256} from './operational-twin.mjs';
import {parseCameraEvidence, validateCameraZone, evaluateCameraZone} from './site-camera-zones.mjs';
import {validateScheduleBinding} from './work-schedule.mjs';

export const MAX_BAY_SIGHTING_BYTES = 1024 * 1024;
const reviewFields = ['schema','decision','reviewer','reviewedAtUtc','activityId','activityName','sceneBinding',
  'cameraId','viewId','visitId','source','sampling','model','frame','zone','candidate','scheduleSha256','receiptSha256'];
const digest = /^[0-9a-f]{64}$/u;

function exact(record, fields) {
  return record && typeof record === 'object' && !Array.isArray(record) &&
    Object.keys(record).length === fields.length && fields.every(key => Object.hasOwn(record, key));
}

function singleLine(value, limit) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= limit && !/[\u0000-\u001f\u007f]/u.test(value);
}

function freeze(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

/** Verify the locally entered review, its retained JPEG and its original image-space classification. */
export async function verifyBaySighting(receipt) {
  const encoded = JSON.stringify(receipt);
  if (!encoded || encoded.length > MAX_BAY_SIGHTING_BYTES ||
      new TextEncoder().encode(encoded).length > MAX_BAY_SIGHTING_BYTES) throw Error('Camera review exceeds the 1 MiB limit.');
  const record = JSON.parse(encoded);
  if (!exact(record, reviewFields) || record.schema !== 'brainsnn.site-camera-review.v1' ||
      ![record.receiptSha256, record.scheduleSha256].every(value => typeof value === 'string' && digest.test(value))) {
    throw Error('Invalid camera review receipt.');
  }
  const {receiptSha256, ...body} = record;
  if (await sha256(JSON.stringify(body)) !== receiptSha256) throw Error('Camera review checksum mismatch.');
  if (record.decision !== 'confirmed') throw Error('Only a confirmed sighting can support a simulated route comparison.');
  if (!singleLine(record.reviewer, 80) || !singleLine(record.activityName, 256) ||
      typeof record.activityId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u.test(record.activityId) ||
      typeof record.reviewedAtUtc !== 'string' || !Number.isFinite(Date.parse(record.reviewedAtUtc)) ||
      new Date(record.reviewedAtUtc).toISOString() !== record.reviewedAtUtc) throw Error('Invalid activity or local review details.');
  validateScheduleBinding(record.sceneBinding);
  const bundle = await parseCameraEvidence(JSON.stringify({
    schema:'brainsnn.site-camera-observations.v1', cameraId:record.cameraId, viewId:record.viewId,
    visitId:record.visitId, source:record.source, model:record.model, sampling:record.sampling, frames:[record.frame],
  }));
  const zone = validateCameraZone(record.zone, bundle);
  const result = evaluateCameraZone(bundle, record.frame.id, zone);
  if (!exact(record.candidate, ['status','matches']) || record.candidate.status !== 'occupied-candidate' ||
      result.status !== 'occupied-candidate' || JSON.stringify(record.candidate.matches) !== JSON.stringify(result.matches)) {
    throw Error('The retained frame and zone do not reproduce the reviewed occupied candidate.');
  }
  return freeze(record);
}

function reviewedWorld(input) {
  const world = normalizeWorld(input);
  const reason = planningGate(world);
  if (reason) throw Error(reason);
  return world;
}

/** Hash the normalized World v1 map whose metre coordinates the operator used to place the footprint. */
export async function reviewedMapSha256(input) {
  return sha256(JSON.stringify(reviewedWorld(input)));
}

function run(world, robot, goal) {
  try {
    const result = routeWorld(world, robot, goal);
    return {status:'routed', route:result.route, distanceM:result.distance, reason:null,
      travelSeconds:result.travelSeconds, turns:result.turns, cellM:result.cell};
  } catch (error) {
    if (!(error instanceof RouteUnavailableError)) throw error;
    return {status:'unreachable', route:[], distanceM:null, reason:error.message,
      travelSeconds:null, turns:null, cellM:null};
  }
}

export async function compareBayRoutes({world:input, expectedMapSha256, receipt, footprint, robot:profile, goal:target}) {
  const world = reviewedWorld(input);
  if (world.objects.length >= LIMITS.objects) throw Error('The map has no available object slot for a hypothetical no-go area.');
  if (!exact(footprint, ['x','z','w','d'])) throw Error('Place a rectangular footprint in the reviewed map in metres.');
  const w = numeric(footprint.w, 0.02, world.width, 'Footprint width');
  const d = numeric(footprint.d, 0.02, world.depth, 'Footprint depth');
  // Match normalizeWorld's tolerance at the far edges (e.g. 1 - 0.8 is below 0.2).
  const rect = {x:numeric(footprint.x, 0, world.width - w + 1e-8, 'Footprint X'),
    z:numeric(footprint.z, 0, world.depth - d + 1e-8, 'Footprint Z'), w, d};
  const robot = {width:numeric(profile?.width, .1, 5, 'Robot width'), depth:numeric(profile?.depth, .1, 5, 'Robot depth'),
    speed:numeric(profile?.speed, .01, 3, 'Robot speed'), margin:numeric(profile?.margin ?? .1, 0, 2, 'Clearance margin')};
  const goal = {x:numeric(target?.x, 0, world.width, 'Goal X'), z:numeric(target?.z, 0, world.depth, 'Goal Z')};
  const [mapSha256, review] = await Promise.all([sha256(JSON.stringify(world)), verifyBaySighting(receipt)]);
  if (mapSha256 !== expectedMapSha256) throw Error('The reviewed map changed. Place the footprint on the current map again.');
  let id = 'camera-bay-no-go';
  while (world.objects.some(object => object.id === id)) id += '-';
  const simulated = {...world, objects:[...world.objects, {id, kind:'no-go', name:review.zone.zoneName, ...rect}]};
  const before = run(world, robot, goal);
  const after = run(simulated, robot, goal);
  let outcome = 'baseline-unreachable';
  let distanceDeltaM = null;
  if (before.status === 'routed') {
    if (after.status === 'unreachable') outcome = 'blocked';
    else {
      outcome = JSON.stringify(before.route) === JSON.stringify(after.route) ? 'unaffected' : 'detour';
      const difference = after.distanceM - before.distanceM;
      distanceDeltaM = Math.abs(difference) < 1e-9 ? 0 : difference;
    }
  }
  const report = {
    schema:'brainsnn.site-camera-route-comparison.v1', outcome,
    mapSha256, mapName:world.name, mapProvenance:world.provenance,
    sourceReviewSha256:review.receiptSha256, scheduleSha256:review.scheduleSha256, sceneBinding:review.sceneBinding,
    cameraId:review.cameraId, viewId:review.viewId, visitId:review.visitId, frameId:review.frame.id,
    frameSha256:review.frame.image.sha256, sourceSha256:review.source.sha256, capturedAtUtc:review.frame.capturedAtUtc,
    sightingSourceKind:review.source.kind, reviewer:review.reviewer, reviewerAuthenticated:false,
    zoneName:review.zone.zoneName, activityId:review.activityId,
    footprint:rect, footprintSource:'operator-placed-map-metres', start:world.start, goal, robot,
    planner:'conservative-grid-bfs-route-v1', before, after,
    distanceDeltaM,
    physicalValidation:false, robotDispatched:false,
  };
  return freeze({...report, reportSha256:await sha256(JSON.stringify(report))});
}
