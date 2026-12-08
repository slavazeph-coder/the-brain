// Runs the building-scale study off the main thread so the page keeps responding. No network, no storage.
import { runBuildingCoordination } from './building-coordination.mjs';

self.onmessage = event => {
  try {
    const started = performance.now();
    const result = runBuildingCoordination({ maxRounds: event.data?.maxRounds });
    self.postMessage({ ok: true, result, ms: Math.round(performance.now() - started) });
  } catch (error) {
    self.postMessage({ ok: false, message: error?.message || 'The building study could not run.' });
  }
};
