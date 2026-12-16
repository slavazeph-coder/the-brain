import { parentPort, workerData } from 'node:worker_threads';
import { runSpatialEngine } from '../public/world/spatial-engine.mjs';

try {
  parentPort.postMessage({ result: runSpatialEngine(workerData) });
} catch (error) {
  parentPort.postMessage({ error: { code: error.code || 'engine-invalid-input',
    status: error.status || 422, message: error.message || 'The engine could not process this input.' } });
}
