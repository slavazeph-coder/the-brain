import { runSpatialEngine } from './spatial-engine.mjs';
self.onmessage = event => {
  try { self.postMessage({ result: runSpatialEngine(event.data) }); }
  catch (error) { self.postMessage({ error: { code: error.code || 'invalid-input', message: error.message } }); }
};
