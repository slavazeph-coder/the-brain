// The browser proposes inputs. Only the server's own bounded run can supply
// the forecast saved for a building. No connector secrets go into this worker.
import { parentPort, workerData } from 'node:worker_threads';
import { hotelSite, runGrace } from '../public/connect/replay/grace.mjs';
import { normalizeWorld } from '../public/world/core.mjs';

// Local imports tolerate extra fields. Do not persist fields that the world
// validator would silently discard, such as a camera payload on an obstacle.
function routeFieldsOnly(raw, normalized) {
  if (typeof raw !== 'object' || !raw) return raw === normalized;
  return normalized && typeof normalized === 'object' && Array.isArray(raw) === Array.isArray(normalized)
    && Object.keys(raw).every(key => Object.hasOwn(normalized, key) && routeFieldsOnly(raw[key], normalized[key]));
}

// A source declaration is not independent verification. Also catch accidental
// reimports of the example floor with edited names, ordering or provenance.
function footprint(world) {
  const objects = world.objects.map(({ x, z, w, d }) => [x, z, w, d]).sort();
  return JSON.stringify([world.width, world.depth, objects]);
}

try {
  const { site } = workerData;
  const { world, additions, robot } = site;
  const branch = { ...world, objects: [...world.objects, ...additions] };
  const normalized = normalizeWorld(branch);
  // A polygon may repeat its first vertex to close the boundary.
  if (normalized.floor && world.floor.length > normalized.floor.length) normalized.floor.push(normalized.floor[0]);
  if (!routeFieldsOnly(branch, { fleet: [], ...normalized }) || (robot.name !== undefined && typeof robot.name !== 'string')
    || footprint(world) === footprint(hotelSite().world)) throw new Error('Use only observed route geometry.');
  const { id, config, status, strategy, selected, reason, receipt } = runGrace(workerData.config, site);
  parentPort.postMessage({ result: {
    planId: id, config, status, strategy, selected, advice: reason, receiptId: receipt.receiptId,
  } });
} catch {
  parentPort.postMessage({ error: {
    status: 422, code: 'invalid-replay', message: 'Check the observed floor, route fields, robot dimensions and Replay settings.',
  } });
}
