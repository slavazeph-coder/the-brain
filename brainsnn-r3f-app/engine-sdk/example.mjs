import { sampleSpatialEngineRequest, runSpatialEngine, verifySpatialEngineReceipt } from './index.mjs';
import { samplePhoneRoom, solvePhoneRoom, verifyPhoneRoom, exportPhoneRoomScene } from './index.mjs';
const request = sampleSpatialEngineRequest();
const result = runSpatialEngine(request);
verifySpatialEngineReceipt(result, { request });
console.log(JSON.stringify({ engine: result.engine, status: result.status, receiptId: result.receiptId,
  routePoints: result.route?.route.length ?? 0, artifacts: result.manifest.artifacts, qualification: result.qualification,
  phoneRoom: phoneRoomExample() }, null, 2));

function phoneRoomExample() {
  const marks = samplePhoneRoom();
  const report = solvePhoneRoom(marks);
  verifyPhoneRoom(report, marks);
  return { source: report.source.kind, areaM2: report.areaM2, cameras: report.cameras.length,
    editableParts: exportPhoneRoomScene(report).objects.length, warnings: report.warnings,
    mapReviewed: report.world.mapReviewed, scaleReviewed: report.world.scaleReviewed };
}
