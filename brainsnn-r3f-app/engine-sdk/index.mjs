export * from '../public/world/spatial-engine.mjs';
export * from '../public/world/operations-crew.mjs';
export * from '../public/world/site-rehearsal.mjs';
export * from '../public/world/site-assets.mjs';
export * from '../public/world/site-sensors.mjs';
export * from '../public/world/site-campaign.mjs';
export * from '../public/world/site-capture.mjs';
export * from '../public/world/site-stereo.mjs';
export * from '../public/world/site-loads.mjs';
export * from '../public/world/site-robot-bridge.mjs';
export { evaluatePhoneSpan, evaluatePhoneEstimate, PHONE_SOURCES, PHONE_MAX_BYTES } from '../public/world/phone-span.mjs';
export * from '../public/world/fleet-history.mjs';
export * from '../public/world/phone-room.mjs';
export * from '../public/world/phone-room-pose.mjs';
export * from '../public/world/phone-room-tracks.mjs';
export * from '../public/world/phone-room-blender.mjs';
export * from '../public/world/phone-room-studio.mjs';
import { SITE_CAMPAIGN_REQUEST, SITE_CAMPAIGN_RECEIPT, runSiteCampaign, verifySiteCampaign } from '../public/world/site-campaign.mjs';
export * from '../public/world/process-network.mjs';
export { createProjectsClient, createIdempotencyKey, ProjectsApiError } from '../public/world/projects-client.mjs';

import { runSpatialEngine, verifySpatialEngineReceipt } from '../public/world/spatial-engine.mjs';
import { runOperationsCrew, verifyOperationsCrewReceipt } from '../public/world/operations-crew.mjs';

/** Dispatch only the documented, versioned local engines. Each validates its input. */
export function runEngine(request) {
  if (request?.schema === SITE_CAMPAIGN_REQUEST) return runSiteCampaign(request);
  return request?.schema === 'brainsnn.operations-crew.request.v1'
    ? runOperationsCrew(request) : runSpatialEngine(request);
}

export function verifyEngineReceipt(receipt, options) {
  if (receipt?.schema === SITE_CAMPAIGN_RECEIPT) return verifySiteCampaign(receipt, options);
  return receipt?.schema === 'brainsnn.operations-crew.receipt.v1'
    ? verifyOperationsCrewReceipt(receipt, options) : verifySpatialEngineReceipt(receipt, options);
}
