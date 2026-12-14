/** Local, metric design snapshots shared by Trade coordination and the AR viewer. */
import {
  COORDINATION_SCHEMA, normalizeCoordination, checkCoordination, proposeReroute, acceptReroute,
  coordinationFromIFC, coordinationFromScene, coordinationFromWorld,
} from './trade-coordination.mjs';
import {coordinationModelSha256} from './trade-coordination-export.mjs';
import {sha256} from './operational-twin.mjs';

const MAX_BYTES = 16 * 1024 ** 2;
const READY = 'brainsnn.field-ar-ready.v1';
const SNAPSHOT = 'brainsnn.field-ar-snapshot.v1';
const EXPIRED = 'Reopen the current design from Trade coordination or choose a saved review.';

function boundModel(snapshot) {
  const model = normalizeCoordination(snapshot.model);
  if (snapshot.modelSha256 !== coordinationModelSha256(model)) {
    throw Error('Saved model hash does not match the review.');
  }
  return model;
}

// Keep the coordinator and the field view on identical import rules. Design
// receipts are validated by each caller before the new design is displayed.
export async function readCoordinationFile(file, {height = 3, signal} = {}) {
  if (!file || !Number.isSafeInteger(file.size) || !file.size || file.size > MAX_BYTES) {
    throw Error('Choose a nonempty source file up to 16 MiB.');
  }
  signal?.throwIfAborted();
  const bytes = new Uint8Array(await file.arrayBuffer());
  signal?.throwIfAborted();
  if (bytes.length !== file.size) throw Error('The file changed during import. Choose it again.');
  if (/\.ifc$/i.test(file.name)) {
    const {readIfcPrior} = await import('./vendor/ifc-prior.js');
    signal?.throwIfAborted();
    const prior = await readIfcPrior(bytes, new URL('./vendor/', import.meta.url).href);
    return {model: coordinationFromIFC(prior, file.name)};
  }
  let value;
  try {
    value = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
  } catch {
    throw Error('Choose a valid JSON file or a building model with the .ifc extension.');
  }
  switch (value?.schema) {
    case COORDINATION_SCHEMA:
      return {model: normalizeCoordination(value)};
    case 'brainsnn.scene.v1':
      return {model: coordinationFromScene(value, await sha256(bytes))};
    case 'brainsnn.world.v1':
      return {model: await coordinationFromWorld(value, {height})};
    case 'brainsnn.trade-design-package.v1':
      if (value.codeCompliance !== 'not-assessed' || !value.design) throw Error('Invalid service design package.');
      return {model: boundModel(value), designState: value.design};
    case 'brainsnn.trade-session.v1':
    case 'brainsnn.trade-session.v2': {
      const hasDesign = value.schema === 'brainsnn.trade-session.v2';
      if (hasDesign && !value.design) throw Error('The saved review has no service design inputs.');
      const model = boundModel(value);
      if (!Array.isArray(value.journal) || value.journal.length > 32) throw Error('Use a bounded coordination history.');
      const steps = value.journal.map(entry => {
        if (typeof entry?.action !== 'string' || entry.action.length > 240 || !Number.isFinite(Date.parse(entry.at))) {
          throw Error('Invalid replay entry.');
        }
        const snapshot = normalizeCoordination(entry.model);
        if (JSON.stringify(snapshot.source) !== JSON.stringify(model.source)) {
          throw Error('Replay steps must belong to the same source.');
        }
        return {at: entry.at, action: entry.action, model: snapshot};
      });
      if (steps.length && coordinationModelSha256(steps.at(-1).model) !== value.modelSha256) {
        throw Error('The last replay step must match the saved design.');
      }
      return {model, steps, historyTruncated: value.historyTruncated === true, designState: hasDesign ? value.design : null};
    }
    default:
      throw Error('Choose a coordination review, floor map, metric scene.json or IFC.');
  }
}

export async function loadFieldModel(file, options = {}) {
  const {model, designState} = await readCoordinationFile(file, options);
  if (designState) {
    const {validateTradeDesignState} = await import('./trade-design-ui.mjs');
    await validateTradeDesignState(model, designState, options);
  }
  options.signal?.throwIfAborted();
  return model;
}

// Always recheck geometry locally. Imported findings, prices and manual review
// decisions are never evidence that a route is clear. Only edit a detached copy.
export function reviewFieldModel(input, routeId = null) {
  const original = normalizeCoordination(input);
  const proposal = routeId === null ? null : proposeReroute(original, routeId);
  const model = proposal?.status === 'proposal' ? acceptReroute(original, proposal) : original;
  return {model, issues: checkCoordination(model).issues, proposal};
}

// The address carries a one-use token only. Send a bounded design to the exact
// new window, with no project credentials, source files or service transcripts.
export function sendFieldModel(input, isCurrent, host = window) {
  const model = normalizeCoordination(input);
  const modelSha256 = coordinationModelSha256(model);
  if (!host.crypto?.randomUUID || host.location.origin === 'null') {
    throw Error('Open the secure site or save the review and open its JSON in the AR viewer.');
  }
  const nonce = host.crypto.randomUUID();
  const target = host.open('/world/field-ar.html#trade=' + nonce, '_blank');
  if (!target) throw Error('Allow a new tab or save the review and open its JSON in the AR viewer.');
  const {origin} = host.location;
  const timer = host.setTimeout(close, 30000);
  function close() {
    host.clearTimeout(timer);
    host.removeEventListener('message', receive);
    host.removeEventListener('pagehide', close);
  }
  function receive({source, origin: from, data}) {
    if (from !== origin || source !== target || data?.type !== READY || data.nonce !== nonce) return;
    close();
    const snapshot = isCurrent() ? {model, modelSha256} : {expired: true};
    target.postMessage({type: SNAPSHOT, nonce, ...snapshot}, origin);
  }
  host.addEventListener('message', receive);
  host.addEventListener('pagehide', close);
  return close;
}

export function receiveFieldModel(callback, host = window) {
  const token = /^#trade=([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.exec(host.location.hash);
  if (!host.location.hash.startsWith('#trade=')) return () => {};
  const {origin, pathname, search} = host.location;
  host.history.replaceState(host.history.state, '', pathname + search);
  const sender = host.opener;
  if (!token || !sender || sender.closed || origin === 'null') {
    callback(null, Error(EXPIRED));
    return () => {};
  }
  const nonce = token[1];
  const timer = host.setTimeout(() => {
    close();
    callback(null, Error(EXPIRED));
  }, 30000);
  function close() {
    host.clearTimeout(timer);
    host.removeEventListener('message', receive);
    host.removeEventListener('pagehide', close);
  }
  function receive({source, origin: from, data}) {
    if (from !== origin || source !== sender || data?.type !== SNAPSHOT || data.nonce !== nonce) return;
    close();
    let model;
    try {
      if (data.expired) throw Error(EXPIRED);
      model = boundModel(data);
    } catch (error) {
      callback(null, error);
      return;
    }
    callback(model);
  }
  host.addEventListener('message', receive);
  host.addEventListener('pagehide', close);
  sender.postMessage({type: READY, nonce}, origin);
  return close;
}
