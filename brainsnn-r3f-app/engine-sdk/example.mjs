import { sampleSpatialEngineRequest, runSpatialEngine, verifySpatialEngineReceipt } from './index.mjs';
const request = sampleSpatialEngineRequest();
const result = runSpatialEngine(request);
verifySpatialEngineReceipt(result, { request });
console.log(JSON.stringify({ engine: result.engine, status: result.status, receiptId: result.receiptId,
  routePoints: result.route?.route.length ?? 0, artifacts: result.manifest.artifacts, qualification: result.qualification }, null, 2));
