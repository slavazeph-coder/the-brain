import { SITE_CAMPAIGN_REQUEST, runSiteCampaign } from '../public/world/site-campaign.mjs';
import { parentPort, workerData } from 'node:worker_threads';
import { runSpatialEngine } from '../public/world/spatial-engine.mjs';
import { runOperationsCrew } from '../public/world/operations-crew.mjs';

try {
  const result = workerData?.schema === SITE_CAMPAIGN_REQUEST ? runSiteCampaign(workerData)
    : workerData?.schema === 'brainsnn.operations-crew.request.v1'
    ? runOperationsCrew(workerData) : runSpatialEngine(workerData);
  parentPort.postMessage({ result });
} catch (error) {
  parentPort.postMessage({ error: { code: error.code || 'engine-invalid-input',
    status: error.status || 422, message: error.message || 'The engine could not process this input.' } });
}
