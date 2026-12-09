/** Source-bound, explicitly entered service intent and finite design tools.
 * Geometry remains a trade-coordination.v1 model. Rules evaluate entered project
 * requirements; neither calculations nor model commentary approve a building.
 */
import {
  normalizeCoordination, checkCoordination, proposeReroute, routeSegments, routeLength,
} from './trade-coordination.mjs';
import {coordinationModelSha256} from './trade-coordination-export.mjs';
import {sha256} from './projects-sha256.mjs';

export const DESIGN_SCHEMA = 'brainsnn.trade-design-input.v1';
export const CONTEXT_SCHEMA = 'brainsnn.trade-design-context.v1';
export const RUN_SCHEMA = 'brainsnn.trade-design-run.v1';
export const DESIGN_ROLES = Object.freeze({
  'kitchen-exhaust': {label: 'Kitchen exhaust', trade: 'hvac'},
  hvac: {label: 'HVAC', trade: 'hvac'},
  gas: {label: 'Gas', trade: 'gas'},
  water: {label: 'Water', trade: 'water'},
  drainage: {label: 'Drainage', trade: 'drainage'},
  power: {label: 'Power', trade: 'power'},
  fire: {label: 'Fire protection', trade: 'fire'},
});
export const REVIEW_ROLES = Object.freeze({
  geometry: {label: 'Geometry reviewer'},
  systems: {label: 'Systems reviewer'},
  evidence: {label: 'Evidence reviewer'},
});
export const DESIGN_SERVICES = Object.freeze({
  'kitchen-exhaust': 'hvac', 'supply-air': 'hvac', 'return-air': 'hvac', 'exhaust-air': 'hvac',
  'natural-gas': 'gas', propane: 'gas', 'cold-water': 'water', 'hot-water': 'water',
  'gravity-drain': 'drainage', 'condensate-drain': 'drainage',
  'electrical-power': 'power', 'fire-water': 'fire',
});
export const DESIGN_LIMITS = Object.freeze({
  contextBytes: 512 * 1024, equipment: 64, ports: 128, connections: 48, zones: 32,
  rules: 128, operations: 48, requests: 8, questions: 12, stages: 11, reportBytes: 8 * 1024 * 1024,
});
const EPS = 1e-7;
const encoder = new TextEncoder();
const HASH = /^[a-f0-9]{64}$/;
const ID = /^[A-Za-z0-9_$.-]{1,80}$/;
const fail = message => { throw Error(message); };
const copy = value => structuredClone(value);
export const tradeDesignCanonical = value => JSON.stringify(value, (_key, item) =>
  item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
export function tradeDesignSha256(value) {
  return Array.from(sha256(encoder.encode(tradeDesignCanonical(value))), n => n.toString(16).padStart(2, '0')).join('');
}
export const tradeModelSha256 = model => coordinationModelSha256(normalizeCoordination(model));
const same = (a, b) => tradeDesignCanonical(a) === tradeDesignCanonical(b);
function object(value, fields, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).length !== fields.length || fields.some(key => !Object.hasOwn(value, key)))
    fail(`Use the exact ${label} fields.`);
}
function text(value, max = 160, empty = false) {
  if (typeof value !== 'string' || value.length > max || (!empty && !value.trim())
      || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)
      || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value))
    fail('Use bounded, well-formed plain text.');
  return value.trim();
}
function number(value, low, high) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < low || value > high)
    fail(`Use a finite number from ${low} to ${high}.`);
  return value;
}
function identifier(value) { if (typeof value !== 'string' || !ID.test(value)) fail('Use a bounded identifier.'); return value; }
function hash(value) { if (typeof value !== 'string' || !HASH.test(value)) fail('An exact SHA-256 digest is required.'); return value; }
function list(value, max, label) { if (!Array.isArray(value) || value.length > max) fail(`Use at most ${max} ${label}.`); return value; }
function unique(values, label) { if (new Set(values).size !== values.length) fail(`Use unique ${label}.`); }
function bounded(value, max, label) {
  let raw;
  try { raw = JSON.stringify(value, (_key, item) => {
    if (typeof item === 'number' && !Number.isFinite(item)) fail('Non-finite JSON.');
    return item;
  }); } catch { fail(`Use finite JSON for ${label}.`); }
  if (typeof raw !== 'string' || encoder.encode(raw).length > max) fail(`${label} exceeds its byte limit.`);
}
function point(value) {
  if (!Array.isArray(value) || value.length !== 3) fail('Use an X, Y, Z point in metres.');
  return value.map(n => number(n, -1e7, 1e7));
}
const samePoint = (a, b) => a.every((n, i) => Math.abs(n - b[i]) <= EPS);
const inside = (p, box) => p.every((n, i) => n >= box.min[i] - EPS && n <= box.max[i] + EPS);
const intersects = (a, b) => a.min.every((n, i) => Math.min(a.max[i], b.max[i]) - Math.max(n, b.min[i]) > EPS);
function volume(value, bounds) {
  const min = point(value.min), max = point(value.max);
  if (max.some((n, i) => n <= min[i]) || !inside(min, bounds) || !inside(max, bounds))
    fail('Keep a positive volume inside the building review bounds.');
  return {min, max};
}
function evidence(value) {
  object(value, ['label', 'sha256', 'locator'], 'evidence');
  return {label: text(value.label, 240, true), sha256: value.sha256 === null ? null : hash(value.sha256), locator: text(value.locator, 240, true)};
}
const evidencePresent = value => Boolean(value.label && value.locator);
function references(value, known, max, label) {
  const result = list(value, max, label).map(identifier);
  unique(result, label);
  if (result.some(id => !known.has(id))) fail(`Unknown ${label} reference.`);
  return result;
}

export function blankTradeContext(input) {
  const model = normalizeCoordination(input);
  return {schema: CONTEXT_SCHEMA, sourceSha256: model.source.sha256, sourceRevision: model.source.revision,
    equipment: [], ports: [], connections: [], zones: [], rules: []};
}

export function normalizeTradeContext(input, value) {
  const model = normalizeCoordination(input);
  bounded(value, DESIGN_LIMITS.contextBytes, 'Trade context');
  object(value, ['schema', 'sourceSha256', 'sourceRevision', 'equipment', 'ports', 'connections', 'zones', 'rules'], 'trade context');
  if (value.schema !== CONTEXT_SCHEMA || hash(value.sourceSha256) !== model.source.sha256
      || value.sourceRevision !== model.source.revision) fail('Trade context belongs to different source bytes or revision.');
  const obstacles = new Map(model.obstacles.map(row => [row.id, row]));
  const equipment = list(value.equipment, DESIGN_LIMITS.equipment, 'equipment records').map(row => {
    object(row, ['id', 'name', 'kind', 'componentId', 'evidence'], 'equipment');
    if (row.componentId !== null && !obstacles.has(row.componentId)) fail('Equipment must refer to a known source obstacle.');
    return {id: identifier(row.id), name: text(row.name), kind: identifier(row.kind),
      componentId: row.componentId, evidence: evidence(row.evidence)};
  });
  const equipmentById = new Map(equipment.map(row => [row.id, row]));
  const ports = list(value.ports, DESIGN_LIMITS.ports, 'ports').map(row => {
    object(row, ['id', 'name', 'equipmentId', 'trade', 'service', 'point'], 'port');
    const owner = equipmentById.get(row.equipmentId), at = point(row.point);
    if (!owner || typeof row.service !== 'string' || !Object.hasOwn(DESIGN_SERVICES, row.service) || DESIGN_SERVICES[row.service] !== row.trade)
      fail('A port needs known equipment and a supported service/trade pair.');
    if (!inside(at, model.bounds)) fail('Keep ports inside the review volume.');
    if (owner.componentId && inside(at, obstacles.get(owner.componentId)))
      fail('Use an external connection point outside the equipment envelope.');
    return {id: identifier(row.id), name: text(row.name), equipmentId: owner.id, trade: row.trade, service: row.service, point: at};
  });
  const portsById = new Map(ports.map(row => [row.id, row]));
  const connections = list(value.connections, DESIGN_LIMITS.connections, 'connections').map(row => {
    object(row, ['id', 'name', 'role', 'fromPortId', 'toPortId', 'routeId', 'width', 'height', 'clearance', 'unitCost'], 'connection');
    const from = portsById.get(row.fromPortId), to = portsById.get(row.toPortId), role = DESIGN_ROLES[row.role];
    if (typeof row.role !== 'string' || !Object.hasOwn(DESIGN_ROLES, row.role) || !from || !to || from.id === to.id
        || samePoint(from.point, to.point) || from.trade !== role.trade || to.trade !== role.trade || from.service !== to.service
        || (row.role === 'kitchen-exhaust') !== (from.service === 'kitchen-exhaust'))
      fail('A connection needs two distinct compatible ports and its owning trade role.');
    const routeId = identifier(row.routeId);
    if (obstacles.has(routeId)) fail('A design route cannot replace a source obstacle.');
    const normalized = {id: identifier(row.id), name: text(row.name), role: row.role,
      fromPortId: from.id, toPortId: to.id, routeId, width: number(row.width, .01, 3),
      height: number(row.height, .01, 3), clearance: number(row.clearance, 0, 3),
      unitCost: row.unitCost === null ? null : number(row.unitCost, 0, 1e7)};
    const route = model.routes.find(route => route.id === routeId);
    if (route && (route.trade !== role.trade || ['width', 'height', 'clearance', 'unitCost'].some(key => route[key] !== normalized[key])))
      fail('Existing route dimensions, trade and rate must match the entered connection.');
    return normalized;
  });
  unique(connections.map(row => row.routeId), 'connection route targets');
  const connectionsById = new Map(connections.map(row => [row.id, row]));
  const zones = list(value.zones, DESIGN_LIMITS.zones, 'zones').map(row => {
    object(row, ['id', 'name', 'min', 'max', 'temperatureC', 'evidence'], 'zone');
    return {id: identifier(row.id), name: text(row.name), ...volume(row, model.bounds),
      temperatureC: row.temperatureC === null ? null : number(row.temperatureC, -100, 150), evidence: evidence(row.evidence)};
  });
  const zoneIds = new Set(zones.map(row => row.id));
  const rules = list(value.rules, DESIGN_LIMITS.rules, 'rules').map(row => {
    const common = {id: identifier(row?.id), type: row?.type};
    if (['plan-dimension', 'plan-reservation', 'required-input'].includes(row?.type)) {
      if (!['architecture', 'structure'].includes(row.discipline)) fail('Choose architecture or structure for a plan requirement.');
      const named = {...common, name: text(row.name), discipline: row.discipline};
      if (row.type === 'plan-dimension') {
        object(row, ['id', 'type', 'name', 'discipline', 'from', 'to', 'expectedLengthM', 'toleranceM', 'evidence'], 'plan-dimension rule');
        const from = point(row.from), to = point(row.to);
        if (!inside(from, model.bounds) || !inside(to, model.bounds) || samePoint(from, to)) fail('A plan dimension needs two distinct points inside the source review bounds.');
        return {...named, from, to, expectedLengthM: row.expectedLengthM === null ? null : number(row.expectedLengthM, .001, 1e7),
          toleranceM: row.toleranceM === null ? null : number(row.toleranceM, 0, 100), evidence: evidence(row.evidence)};
      }
      if (row.type === 'plan-reservation') {
        object(row, ['id', 'type', 'name', 'discipline', 'min', 'max', 'allowedObstacleIds', 'excludeConnectionIds', 'evidence'], 'plan-reservation rule');
        return {...named, ...volume(row, model.bounds),
          allowedObstacleIds: references(row.allowedObstacleIds, obstacles, 128, 'allowed source obstacles'),
          excludeConnectionIds: references(row.excludeConnectionIds, connectionsById, DESIGN_LIMITS.connections, 'excluded connections'), evidence: evidence(row.evidence)};
      }
      object(row, ['id', 'type', 'name', 'discipline', 'value', 'evidence'], 'required-input rule');
      return {...named, value: row.value === null ? null : text(row.value, 1000), evidence: evidence(row.evidence)};
    }
    if (row?.type === 'protected-volume') {
      object(row, ['id', 'type', 'portId', 'min', 'max', 'excludeConnectionIds', 'evidence'], 'protected-volume rule');
      if (!portsById.has(row.portId)) fail('A protected volume needs a known port.');
      return {...common, portId: row.portId, ...volume(row, model.bounds),
        excludeConnectionIds: references(row.excludeConnectionIds, connectionsById, 48, 'excluded connections'), evidence: evidence(row.evidence)};
    }
    const connection = connectionsById.get(row?.connectionId);
    if (!connection) fail('A rule needs a known connection.');
    if (row.type === 'maximum-length') {
      object(row, ['id', 'type', 'connectionId', 'maxLengthM', 'evidence'], 'maximum-length rule');
      return {...common, connectionId: connection.id, maxLengthM: number(row.maxLengthM, .001, 10000), evidence: evidence(row.evidence)};
    }
    if (row.type === 'gravity-fall') {
      object(row, ['id', 'type', 'connectionId', 'minSlope', 'evidence'], 'gravity-fall rule');
      if (connection.role !== 'drainage') fail('Gravity-fall rules require a drainage connection.');
      return {...common, connectionId: connection.id, minSlope: number(row.minSlope, .0001, 1), evidence: evidence(row.evidence)};
    }
    if (row.type === 'freeze-exposure') {
      object(row, ['id', 'type', 'connectionId', 'zoneIds', 'protection', 'protectionEvidence', 'evidence'], 'freeze-exposure rule');
      if (!['water', 'drainage', 'fire'].includes(connection.role) || !['unknown', 'none', 'reviewed'].includes(row.protection))
        fail('Freeze exposure needs a water-bearing connection and an explicit protection state.');
      const selected = references(row.zoneIds, zoneIds, DESIGN_LIMITS.zones, 'freeze zones');
      if (!selected.length) fail('Select at least one zone for a freeze-exposure rule.');
      return {...common, connectionId: connection.id, zoneIds: selected, protection: row.protection,
        protectionEvidence: evidence(row.protectionEvidence), evidence: evidence(row.evidence)};
    }
    fail('Unsupported project rule type.');
  });
  unique([...equipment, ...ports, ...connections, ...zones, ...rules].map(row => row.id), 'trade context identifiers');
  return {schema: CONTEXT_SCHEMA, sourceSha256: value.sourceSha256, sourceRevision: value.sourceRevision,
    equipment, ports, connections, zones, rules};
}

export async function prepareTradeDesign({model: rawModel, context: rawContext, brief = '', roles = Object.keys(DESIGN_ROLES)}) {
  const model = normalizeCoordination(rawModel), context = normalizeTradeContext(model, rawContext);
  const selected = references(roles, new Set(Object.keys(DESIGN_ROLES)), 7, 'designer roles');
  if (!selected.length) fail('Select at least one trade designer.');
  const orderedRoles = Object.keys(DESIGN_ROLES).filter(role => selected.includes(role));
  const modelSha256 = tradeModelSha256(model), contextSha256 = tradeDesignSha256(context), cleanBrief = text(brief, 2000, true);
  const inputSha256 = tradeDesignSha256({schema: DESIGN_SCHEMA, modelSha256, contextSha256, brief: cleanBrief, roles: orderedRoles});
  return {schema: DESIGN_SCHEMA, inputSha256, modelSha256, contextSha256, model, context, brief: cleanBrief, roles: orderedRoles};
}

function checkedInput(input) {
  object(input, ['schema', 'inputSha256', 'modelSha256', 'contextSha256', 'model', 'context', 'brief', 'roles'], 'prepared design input');
  const model = normalizeCoordination(input.model), context = normalizeTradeContext(model, input.context);
  const roles = references(input.roles, new Set(Object.keys(DESIGN_ROLES)), 7, 'designer roles');
  if (!roles.length || !same(roles, Object.keys(DESIGN_ROLES).filter(role => roles.includes(role)))
      || text(input.brief, 2000, true) !== input.brief || input.schema !== DESIGN_SCHEMA
      || !same(input.model, model) || !same(input.context, context)
      || input.modelSha256 !== tradeModelSha256(model) || input.contextSha256 !== tradeDesignSha256(context)
      || input.inputSha256 !== tradeDesignSha256({schema: DESIGN_SCHEMA, modelSha256: input.modelSha256,
        contextSha256: input.contextSha256, brief: input.brief, roles})) fail('The prepared design input is stale or modified.');
  return {model, context};
}

function gravityCheck(route, minSlope) {
  let minimumSlope = null, failingSegment = null;
  for (let i = 1; i < route.points.length; i++) {
    const a = route.points[i - 1], b = route.points[i], horizontal = Math.hypot(b[0] - a[0], b[2] - a[2]), fall = a[1] - b[1];
    const slope = horizontal > EPS ? fall / horizontal : null;
    if (slope !== null) minimumSlope = minimumSlope === null ? slope : Math.min(minimumSlope, slope);
    if (fall <= EPS || horizontal > EPS && slope + EPS < minSlope) failingSegment ??= i - 1;
  }
  return {pass: failingSegment === null, minimumSlope, failingSegment};
}

export function checkTradeSemantics(rawModel, rawContext) {
  const model = normalizeCoordination(rawModel), context = normalizeTradeContext(model, rawContext), checks = [];
  const routes = new Map(model.routes.map(row => [row.id, row])), ports = new Map(context.ports.map(row => [row.id, row]));
  const connectionById = new Map(context.connections.map(row => [row.id, row]));
  const add = (id, type, status, message, connectionIds = [], ruleId = null, details = {}) =>
    checks.push({id, type, status, message, connectionIds, ruleId, ...details});
  for (const connection of context.connections) {
    const route = routes.get(connection.routeId), from = ports.get(connection.fromPortId), to = ports.get(connection.toPortId);
    const connected = route && samePoint(route.points[0], from.point) && samePoint(route.points.at(-1), to.point);
    add('connection:' + connection.id, 'connection', !route ? 'not-evaluated' : connected ? 'pass' : 'fail',
      !route ? `${connection.name}: no design route exists.` : connected ? `${connection.name}: route reaches both entered ports.` : `${connection.name}: route endpoints do not match the entered ports.`, [connection.id]);
    if (connection.role === 'drainage' && !context.rules.some(rule => rule.type === 'gravity-fall' && rule.connectionId === connection.id))
      add('gravity-required:' + connection.id, 'gravity-fall', 'not-evaluated', `${connection.name}: enter a sourced minimum fall before designing drainage.`, [connection.id]);
  }
  for (const rule of context.rules) {
    const connection = connectionById.get(rule.connectionId), route = connection && routes.get(connection.routeId);
    const refs = connection ? [connection.id] : [];
    const result = (status, message, details = {}, connectionIds = refs) => add('rule:' + rule.id, rule.type, status, message, connectionIds, rule.id, {evidence: copy(rule.evidence), ...details});
    if (!evidencePresent(rule.evidence)) { result('not-evaluated', 'The entered requirement needs an evidence label and source locator.'); continue; }
    const planRule = ['plan-dimension', 'plan-reservation', 'required-input'].includes(rule.type);
    if (!planRule && rule.type !== 'protected-volume' && !route) { result('not-evaluated', 'No route is available to evaluate this requirement.'); continue; }
    if (!planRule && rule.type !== 'protected-volume') {
      const from = ports.get(connection.fromPortId), to = ports.get(connection.toPortId);
      if (!samePoint(route.points[0], from.point) || !samePoint(route.points.at(-1), to.point)) {
        result('not-evaluated', 'Connect the route to its declared ports before evaluating this requirement.'); continue;
      }
    }
    if (rule.type === 'plan-dimension') {
      const actualLengthM = Math.hypot(...rule.to.map((n, i) => n - rule.from[i]));
      const details = {discipline: rule.discipline, actualLengthM, expectedLengthM: rule.expectedLengthM, toleranceM: rule.toleranceM};
      if (rule.expectedLengthM === null || rule.toleranceM === null) result('not-evaluated', `${rule.name}: enter both the source dimension and its review tolerance.`, details);
      else {
        const differenceM = Math.abs(actualLengthM - rule.expectedLengthM), pass = differenceM <= rule.toleranceM + EPS;
        result(pass ? 'pass' : 'fail', `${rule.name}: ${actualLengthM.toFixed(3)} m between the entered points; source dimension ${rule.expectedLengthM} m ± ${rule.toleranceM} m.`, {...details, differenceM});
      }
    } else if (rule.type === 'required-input') {
      result(rule.value === null ? 'not-evaluated' : 'pass', rule.value === null
        ? `${rule.name}: the required ${rule.discipline} input is missing. No typical value has been substituted.`
        : `${rule.name}: an explicit value and source reference are recorded; engineering adequacy is not assessed.`, {discipline: rule.discipline, value: rule.value});
    } else if (rule.type === 'plan-reservation') {
      const allowed = new Set(rule.allowedObstacleIds), excluded = new Set(rule.excludeConnectionIds.map(id => connectionById.get(id).routeId));
      const obstacleIds = model.obstacles.filter(obstacle => !allowed.has(obstacle.id) && intersects(obstacle, rule)).map(row => row.id);
      const routeIds = model.routes.filter(candidate => !excluded.has(candidate.id) && routeSegments(candidate).some(segment => intersects(segment, rule))).map(row => row.id);
      const affected = context.connections.filter(row => routeIds.includes(row.routeId)).map(row => row.id);
      result(obstacleIds.length || routeIds.length ? 'fail' : 'pass', obstacleIds.length || routeIds.length
        ? `${rule.name}: a represented source or service envelope enters the reserved ${rule.discipline} volume.`
        : `${rule.name}: no non-exempt represented envelope enters the reserved volume.`,
      {discipline: rule.discipline, obstacleIds, routeIds}, affected);
    } else if (rule.type === 'maximum-length') {
      const actualLengthM = routeLength(route), pass = actualLengthM <= rule.maxLengthM + EPS;
      result(pass ? 'pass' : 'fail', `${connection.name}: ${actualLengthM.toFixed(3)} m of centreline against the entered ${rule.maxLengthM} m limit.`, {actualLengthM, maxLengthM: rule.maxLengthM});
    } else if (rule.type === 'gravity-fall') {
      const measured = gravityCheck(route, rule.minSlope);
      result(measured.pass ? 'pass' : 'fail', measured.pass ? 'Every segment falls at least as steeply as the entered requirement.' : 'A segment rises, is level or falls less steeply than the entered requirement.', {...measured, minSlope: rule.minSlope});
    } else if (rule.type === 'freeze-exposure') {
      const touched = context.zones.filter(zone => rule.zoneIds.includes(zone.id) && routeSegments(route).some(segment => intersects(segment, zone)));
      const unknown = touched.filter(zone => zone.temperatureC === null || !evidencePresent(zone.evidence));
      const cold = touched.filter(zone => zone.temperatureC !== null && zone.temperatureC < 0 && evidencePresent(zone.evidence));
      const details = {intersectedZoneIds: touched.map(zone => zone.id), coldZoneIds: cold.map(zone => zone.id), unknownZoneIds: unknown.map(zone => zone.id), protection: rule.protection, protectionEvidence: copy(rule.protectionEvidence)};
      if (cold.length && rule.protection === 'none') result('fail', 'The water-bearing route intersects a recorded sub-zero zone with no entered freeze protection.', details);
      else if (unknown.length || cold.length && (rule.protection === 'unknown' || !evidencePresent(rule.protectionEvidence))) result('not-evaluated', 'Temperature or freeze-protection evidence is incomplete for an intersected zone.', details);
      else result('pass', cold.length ? 'A reviewed protection record is present for the cold-zone exposure; its engineering performance remains unverified.' : 'The route avoids the recorded sub-zero zones in this rule.', details);
    } else if (rule.type === 'protected-volume') {
      const excluded = new Set(rule.excludeConnectionIds.map(id => connectionById.get(id).routeId));
      const obstacleIds = model.obstacles.filter(obstacle => intersects(obstacle, rule)).map(row => row.id);
      const routeIds = model.routes.filter(candidate => !excluded.has(candidate.id) && routeSegments(candidate).some(segment => intersects(segment, rule))).map(row => row.id);
      const affected = context.connections.filter(row => routeIds.includes(row.routeId) || row.fromPortId === rule.portId || row.toPortId === rule.portId).map(row => row.id);
      result(obstacleIds.length || routeIds.length ? 'fail' : 'pass', obstacleIds.length || routeIds.length
        ? 'Source geometry or a service envelope intersects this entered protected volume.'
        : 'No represented envelope intersects this entered protected volume; discharge coverage is not assessed.',
      {portId: rule.portId, obstacleIds, routeIds}, affected);
    }
  }
  const findings = checks.filter(check => check.status !== 'pass').map(check => ({...copy(check), severity: check.status === 'fail' ? 'blocker' : 'warning'}));
  return {schema: 'brainsnn.trade-semantics.v1', findings, checks,
    totals: {passed: checks.filter(row => row.status === 'pass').length, failed: checks.filter(row => row.status === 'fail').length,
      notEvaluated: checks.filter(row => row.status === 'not-evaluated').length, openFindings: findings.length}, codeCompliance: 'not-assessed'};
}

function seededRoute(context, connection) {
  const from = context.ports.find(port => port.id === connection.fromPortId);
  const to = context.ports.find(port => port.id === connection.toPortId);
  return {id: connection.routeId, name: connection.name, trade: DESIGN_ROLES[connection.role].trade,
    points: [copy(from.point), copy(to.point)], width: connection.width, height: connection.height,
    clearance: connection.clearance, locked: false, unitCost: connection.unitCost};
}

function workingInput(input, rawModel) {
  const {model: base, context} = checkedInput(input), model = normalizeCoordination(rawModel);
  if (!same({...base, routes: []}, {...model, routes: []})) fail('Design tools cannot alter source geometry, bounds, rates context or review notes.');
  const connections = new Map(context.connections.map(row => [row.routeId, row]));
  for (const original of base.routes) {
    const current = model.routes.find(route => route.id === original.id);
    const owner = connections.get(original.id);
    if (!current || (!owner || !input.roles.includes(owner.role) || original.locked) && !same(original, current))
      fail('Existing unrelated or locked routes must remain unchanged.');
  }
  for (const route of model.routes) {
    const original = base.routes.find(row => row.id === route.id), connection = connections.get(route.id);
    if (!original && (!connection || !input.roles.includes(connection.role))) fail('A new route must have a selected, entered connection.');
    const expected = original ?? seededRoute(context, connection);
    if (!same({...route, points: []}, {...expected, points: []}))
      fail('Design tools may edit points only; preserve entered names, dimensions, rates and locks.');
  }
  return {model, context};
}

/** Provider proposals are a small declarative tool request, never executable code. */
export function validateDesignerOutput(input, rawModel, role, raw) {
  const {model, context} = workingInput(input, rawModel);
  if (typeof role !== 'string' || !input.roles.includes(role)) fail('This designer was not selected for the run.');
  bounded(raw, 64 * 1024, 'Designer output');
  object(raw, ['summary', 'operations', 'requests', 'questions'], 'designer output');
  const connections = new Map(context.connections.map(row => [row.id, row]));
  const operations = list(raw.operations, DESIGN_LIMITS.operations, 'designer operations').map(operation => {
    if (!operation || !['route', 'reroute'].includes(operation.method)) fail('Use route or reroute operations.');
    object(operation, operation.method === 'route' ? ['connectionId', 'method', 'points'] : ['connectionId', 'method'], 'route operation');
    const connection = connections.get(operation.connectionId);
    if (!connection || connection.role !== role) fail('A designer may change only its owned connections.');
    const route = model.routes.find(row => row.id === connection.routeId);
    if (route?.locked) fail('A designer cannot change a locked route.');
    if (operation.method === 'reroute') {
      if (role === 'drainage') fail('Drainage requires explicit points and a reviewed continuous fall.');
      const seed = seededRoute(context, connection);
      if (route && (!samePoint(route.points[0], seed.points[0]) || !samePoint(route.points.at(-1), seed.points.at(-1))))
        fail('Use explicit points to reconcile route endpoints with the entered ports.');
      return {connectionId: connection.id, method: 'reroute'};
    }
    const points = list(operation.points, 25, 'route points').map(point), seed = seededRoute(context, connection);
    if (points.length < 2 || points.some(p => !inside(p, model.bounds))
        || !samePoint(points[0], seed.points[0]) || !samePoint(points.at(-1), seed.points.at(-1)))
      fail('Route points must stay in the review volume and meet the exact entered port endpoints.');
    // Also apply the geometry model's segment-length and aggregate size rules.
    const candidate = {...(route ?? seed), points};
    normalizeCoordination({...model, routes: [...model.routes.filter(row => row.id !== candidate.id), candidate]});
    if (role === 'drainage') {
      const rules = context.rules.filter(rule => rule.type === 'gravity-fall' && rule.connectionId === connection.id);
      if (!rules.length || rules.some(rule => !evidencePresent(rule.evidence)))
        fail('Drainage points require an entered gravity-fall rule with evidence.');
      if (rules.some(rule => !gravityCheck(candidate, rule.minSlope).pass))
        fail('Every drainage segment must preserve the entered continuous gravity fall.');
    }
    return {connectionId: connection.id, method: 'route', points};
  });
  unique(operations.map(row => row.connectionId), 'operation connections');
  const requests = list(raw.requests, DESIGN_LIMITS.requests, 'cross-trade requests').map(request => {
    object(request, ['toRole', 'connectionIds', 'message'], 'cross-trade request');
    if (typeof request.toRole !== 'string' || !Object.hasOwn(DESIGN_ROLES, request.toRole) || request.toRole === role)
      fail('Address a cross-trade request to another supported role.');
    const connectionIds = references(request.connectionIds, connections, 16, 'requested connections');
    if (!connectionIds.length || connectionIds.some(id => connections.get(id).role !== request.toRole))
      fail('A cross-trade request must reference connections owned by its recipient.');
    return {toRole: request.toRole, connectionIds, message: text(request.message, 500)};
  });
  return {summary: text(raw.summary, 1200), operations, requests,
    questions: list(raw.questions, DESIGN_LIMITS.questions, 'designer questions').map(question => text(question, 500))};
}

function constraintVolumes(context, connection) {
  const volumes = [];
  for (const rule of context.rules) {
    if (['protected-volume', 'plan-reservation'].includes(rule.type) && !rule.excludeConnectionIds.includes(connection.id)) volumes.push(rule);
    if (rule.type === 'freeze-exposure' && rule.connectionId === connection.id
        && !(rule.protection === 'reviewed' && evidencePresent(rule.protectionEvidence))) {
      for (const zone of context.zones.filter(zone => rule.zoneIds.includes(zone.id))) {
        if (zone.temperatureC === null || zone.temperatureC < 0 || !evidencePresent(zone.evidence)) volumes.push(zone);
      }
    }
  }
  return volumes;
}

function targetIssues(model, routeId) {
  return checkCoordination(model).issues.filter(issue => issue.routeId === routeId || issue.otherType === 'route' && issue.otherId === routeId);
}

/** Execute the same bounded geometry tools for local and provider-selected work.
 * Unresolved searches leave the working model exactly as it was.
 */
export function applyDesignerOutput(input, rawModel, role, raw) {
  const output = validateDesignerOutput(input, rawModel, role, raw);
  let {model, context} = workingInput(input, rawModel);
  const toolResults = [];
  for (const operation of output.operations) {
    const before = tradeModelSha256(model), connection = context.connections.find(row => row.id === operation.connectionId);
    const original = model.routes.find(row => row.id === connection.routeId), seed = original ?? seededRoute(context, connection);
    let points = operation.points, visited = 0, reason = '', candidate = null;
    const volumes = constraintVolumes(context, connection);
    try {
      if (operation.method === 'reroute') {
        const usedIds = new Set([...model.obstacles, ...model.routes].map(row => row.id));
        let nextId = 0;
        const blockers = volumes.map(box => {
          let id; do { id = 'design-constraint-' + nextId++; } while (usedIds.has(id));
          usedIds.add(id);
          return {id, name: 'Entered project constraint', min: copy(box.min), max: copy(box.max)};
        });
        const searchModel = normalizeCoordination({...model, obstacles: [...model.obstacles, ...blockers],
          routes: original ? model.routes : [...model.routes, seed]});
        const proposal = proposeReroute(searchModel, seed.id);
        visited = proposal.visited;
        if (proposal.status === 'proposal') points = proposal.points;
        else reason = proposal.reason;
      }
      if (points) {
        const route = {...seed, points: copy(points)};
        candidate = normalizeCoordination({...model, routes: original
          ? model.routes.map(row => row.id === seed.id ? route : row) : [...model.routes, route]});
        if (targetIssues(candidate, seed.id).length) reason = 'The candidate has an envelope, clearance or review-boundary conflict.';
        if (!reason && volumes.some(box => routeSegments(route).some(segment => intersects(segment, box))))
          reason = 'The candidate intersects an entered protected or unprotected cold/unknown volume.';
        if (!reason) {
          const failed = checkTradeSemantics(candidate, context).checks.find(check => check.connectionIds.includes(connection.id)
            && check.status === 'fail' && ['maximum-length', 'gravity-fall', 'freeze-exposure', 'connection'].includes(check.type));
          if (failed) reason = failed.message;
        }
      }
    } catch (error) {
      // The submitted intent was already validated. Resource/geometry limits in
      // the tool are an unresolved design, never permission to relax a constraint.
      reason = text(error.message, 1200);
    }
    if (candidate && !reason) model = candidate;
    const after = tradeModelSha256(model), applied = candidate && !reason;
    toolResults.push({connectionId: connection.id, routeId: connection.routeId, method: operation.method,
      status: applied ? before === after ? 'unchanged' : 'applied' : 'unresolved',
      reason: reason || (applied ? 'Entered dimensions and ports preserved; geometry and computable project constraints checked.' : 'No candidate was produced.'),
      points: applied ? copy(points) : [], visited, inputModelSha256: before, outputModelSha256: after});
  }
  return {model, toolResults};
}

export function validateTradeCritique(input, rawModel, raw) {
  const {context} = workingInput(input, rawModel);
  bounded(raw, 32 * 1024, 'Trade critique');
  object(raw, ['summary', 'findings', 'needsRevision'], 'trade critique');
  if (typeof raw.needsRevision !== 'boolean') fail('Declare whether the critique requests revision.');
  const connectionIds = new Set(context.connections.map(row => row.id)), ruleIds = new Set(context.rules.map(row => row.id));
  const findings = list(raw.findings, 16, 'review findings').map(finding => {
    object(finding, ['severity', 'message', 'connectionIds', 'ruleIds'], 'review finding');
    if (!['info', 'warning', 'blocker'].includes(finding.severity)) fail('Use a supported review severity.');
    return {severity: finding.severity, message: text(finding.message, 500),
      connectionIds: references(finding.connectionIds, connectionIds, 16, 'finding connections'),
      ruleIds: references(finding.ruleIds, ruleIds, 16, 'finding rules')};
  });
  return {summary: text(raw.summary, 1200), findings,
    needsRevision: raw.needsRevision || findings.some(finding => finding.severity === 'blocker')};
}

function timestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT/.test(value) || !Number.isFinite(Date.parse(value))) fail('Use a recorded ISO timestamp.');
  return value;
}
function providerName(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_./:-]{1,160}$/.test(value)) fail('Use a bounded declared provider/model identifier.');
  return value;
}

/** Validate a portable run by replaying every accepted tool request from its base.
 * This checks consistency, not provider authenticity: imported provider identity
 * remains a declaration and never becomes an approval or external attestation.
 */
export async function validateTradeRun(input, raw) {
  checkedInput(input);
  bounded(raw, DESIGN_LIMITS.reportBytes, 'Trade run');
  object(raw, ['schema', 'inputSha256', 'baseModelSha256', 'contextSha256', 'candidateModelSha256',
    'execution', 'stages', 'model', 'geometry', 'semantics', 'reviews', 'codeCompliance'], 'trade run');
  if (raw.schema !== RUN_SCHEMA || raw.inputSha256 !== input.inputSha256 || raw.baseModelSha256 !== input.modelSha256
      || raw.contextSha256 !== input.contextSha256 || raw.codeCompliance !== 'not-assessed') fail('Trade run belongs to different inputs or makes an unsupported approval claim.');
  const execution = raw.execution;
  object(execution, ['mode', 'provider', 'model', 'identityStatus', 'callCount', 'maxCalls', 'startedAt', 'completedAt'], 'run execution');
  if (!['local-planner', 'ai-team'].includes(execution.mode)) fail('Unsupported run execution mode.');
  const local = execution.mode === 'local-planner';
  if (local ? execution.provider !== null || execution.model !== null || execution.callCount !== 0 || execution.maxCalls !== 0
      || execution.identityStatus !== 'deterministic-local-execution'
    : !Number.isInteger(execution.callCount) || !Number.isInteger(execution.maxCalls) || execution.callCount < 1
      || execution.maxCalls < execution.callCount || execution.maxCalls > DESIGN_LIMITS.stages
      || execution.identityStatus !== 'configured-provider-declaration') fail('Invalid execution identity or call budget.');
  if (!local) { providerName(execution.provider); providerName(execution.model); }
  const started = Date.parse(timestamp(execution.startedAt)), completed = Date.parse(timestamp(execution.completedAt));
  if (completed < started) fail('Run timestamps are out of order.');
  const stages = list(raw.stages, DESIGN_LIMITS.stages, 'run stages');
  const expectedRoles = input.roles.filter(role => input.context.connections.some(connection => connection.role === role));
  let model = copy(input.model), lastTime = started, designerIndex = 0, revisionSeen = false, reviewerIndex = 0;
  const reviews = [], ids = new Set();
  for (let index = 0; index < stages.length; index++) {
    const stage = stages[index];
    object(stage, ['id', 'kind', 'role', 'revision', 'inputModelSha256', 'outputModelSha256', 'output', 'toolResults',
      'execution', 'callIndex', 'provider', 'model', 'startedAt', 'completedAt'], 'run stage');
    identifier(stage.id); if (ids.has(stage.id)) fail('Stage identifiers must be unique.'); ids.add(stage.id);
    if (typeof stage.revision !== 'boolean' || !['designer', 'reviewer'].includes(stage.kind)) fail('Invalid stage kind.');
    const stageStart = Date.parse(timestamp(stage.startedAt)), stageEnd = Date.parse(timestamp(stage.completedAt));
    if (stageStart < lastTime || stageEnd < stageStart || stageEnd > completed) fail('Stage chronology does not match this run.');
    lastTime = stageEnd;
    if (stage.execution !== (local ? 'deterministic' : 'provider')
        || stage.callIndex !== (local ? null : index + 1) || stage.provider !== execution.provider || local && stage.model !== null)
      fail('Stages must record the actual execution mode, provider declaration and consecutive call index.');
    if (!local) providerName(stage.model);
    if (stage.inputModelSha256 !== tradeModelSha256(model)) fail('A stage used an older or modified working model.');
    if (stage.kind === 'designer') {
      if (reviewerIndex) fail('All design changes must finish before independent final reviews.');
      if (stage.revision) {
        if (local || revisionSeen || designerIndex !== expectedRoles.length || !expectedRoles.includes(stage.role)) fail('Only one selected designer may revise after the initial design stages.');
        revisionSeen = true;
      } else {
        if (revisionSeen || stage.role !== expectedRoles[designerIndex++]) fail('Initial designers must match the selected nonempty roles in order.');
      }
      const output = validateDesignerOutput(input, model, stage.role, stage.output);
      if (!same(output, stage.output)) fail('Designer output is not in canonical validated form.');
      if (local && !same(output, localDesignerOutput(input, model, stage.role))) fail('A local stage must match the deterministic local planner.');
      const applied = applyDesignerOutput(input, model, stage.role, output);
      if (!same(stage.toolResults, applied.toolResults)) fail('Tool results are stale or modified.');
      model = applied.model;
    } else {
      if (local || stage.revision || designerIndex !== expectedRoles.length || stage.role !== Object.keys(REVIEW_ROLES)[reviewerIndex++])
        fail('Final reviewers must run once each against the completed candidate.');
      const output = validateTradeCritique(input, model, stage.output);
      if (!same(output, stage.output) || !same(stage.toolResults, [])) fail('Reviewers cannot perform design operations or replace findings.');
      reviews.push({role: stage.role, modelSha256: tradeModelSha256(model), output});
    }
    if (stage.outputModelSha256 !== tradeModelSha256(model)) fail('A stage output hash does not match its actual tool result.');
  }
  if (designerIndex !== expectedRoles.length || (!local && reviewerIndex !== 3)
      || execution.callCount !== (local ? 0 : stages.length)) fail('The receipt omits required stages or invents provider calls.');
  if (!same(raw.model, model) || raw.candidateModelSha256 !== tradeModelSha256(model)
      || !same(raw.geometry, checkCoordination(model)) || !same(raw.semantics, checkTradeSemantics(model, input.context))
      || !same(raw.reviews, reviews)) fail('Candidate model, independent checks or reviews were modified.');
  return copy(raw);
}

function localDesignerOutput(input, rawModel, role) {
  const {model, context} = workingInput(input, rawModel), operations = [], questions = [];
  for (const connection of context.connections.filter(row => row.role === role)) {
    const existing = model.routes.find(route => route.id === connection.routeId);
    if (existing?.locked) { questions.push(`Review locked connection ${connection.id} manually; the local planner left it unchanged.`); continue; }
    const seed = seededRoute(context, connection);
    if (existing && (!samePoint(existing.points[0], seed.points[0]) || !samePoint(existing.points.at(-1), seed.points.at(-1)))) {
      questions.push(`Reconcile the entered ports and route endpoints for ${connection.id} before local rerouting.`);
      continue;
    }
    if (role !== 'drainage') { operations.push({connectionId: connection.id, method: 'reroute'}); continue; }
    const route = seed;
    const rules = context.rules.filter(rule => rule.type === 'gravity-fall' && rule.connectionId === connection.id);
    if (!rules.length || rules.some(rule => !evidencePresent(rule.evidence) || !gravityCheck(route, rule.minSlope).pass)) {
      questions.push(`Connection ${connection.id} needs an evidenced gravity requirement and a valid falling path; no drainage route was invented.`);
      continue;
    }
    operations.push({connectionId: connection.id, method: 'route', points: route.points});
  }
  return {summary: `${DESIGN_ROLES[role].label}: deterministic routing of entered connections; no model was called.`,
    operations, requests: [], questions: questions.slice(0, DESIGN_LIMITS.questions)};
}

export async function localTradeDesign(input) {
  checkedInput(input);
  const startedAt = new Date().toISOString(), stages = [];
  let model = copy(input.model);
  for (const role of input.roles.filter(role => input.context.connections.some(connection => connection.role === role))) {
    const start = new Date().toISOString(), inputModelSha256 = tradeModelSha256(model);
    const output = validateDesignerOutput(input, model, role, localDesignerOutput(input, model, role));
    const applied = applyDesignerOutput(input, model, role, output);
    model = applied.model;
    stages.push({id: 'local-' + role, kind: 'designer', role, revision: false, inputModelSha256,
      outputModelSha256: tradeModelSha256(model), output, toolResults: applied.toolResults,
      execution: 'deterministic', callIndex: null, provider: null, model: null,
      startedAt: start, completedAt: new Date().toISOString()});
  }
  const report = {schema: RUN_SCHEMA, inputSha256: input.inputSha256, baseModelSha256: input.modelSha256,
    contextSha256: input.contextSha256, candidateModelSha256: tradeModelSha256(model),
    execution: {mode: 'local-planner', provider: null, model: null, identityStatus: 'deterministic-local-execution',
      callCount: 0, maxCalls: 0, startedAt, completedAt: new Date().toISOString()},
    stages, model, geometry: checkCoordination(model), semantics: checkTradeSemantics(model, input.context),
    reviews: [], codeCompliance: 'not-assessed'};
  return validateTradeRun(input, report);
}

/** Authored restaurant study, deliberately containing three review problems.
 * Its beam obstruction requires an explicit human port/volume change. The local
 * planner can shorten the water route and avoid the cold zone without editing
 * either source geometry or semantic evidence.
 */
export async function tradeDesignExample() {
  const sourceSha256 = tradeDesignSha256({example: 'Authored restaurant service study v1', units: 'm'});
  const model = normalizeCoordination({schema: 'brainsnn.trade-coordination.v1', name: 'Restaurant services · authored design study',
    source: {kind: 'authored', name: 'Authored restaurant fixture', sha256: sourceSha256, revision: 0,
      units: 'm', coordinateFrame: 'right-handed-y-up', scaleStatus: 'Authored dimensions; no measured building'},
    bounds: {min: [0, 0, 0], max: [20, 6, 16]},
    obstacles: [{id: 'beam-source', name: 'Source beam above service area', min: [7, 3.4, 11], max: [9, 3.8, 13]}],
    routes: [], currency: 'CAD', review: {jurisdiction: '', codeEdition: '', reviewer: '', notes: 'Authored example; project requirements are illustrative inputs.'}});
  const context = blankTradeContext(model);
  const proof = locator => ({label: 'Authored restaurant design brief', sha256: sourceSha256, locator});
  const specs = [
    ['kitchen-exhaust', 'Hood exhaust', 'kitchen-exhaust', [1, 4, 2], [18, 4, 2], .3, .3],
    ['hvac', 'Supply air', 'supply-air', [1, 4, 4], [18, 4, 4], .4, .3],
    ['gas', 'Cooking gas', 'natural-gas', [1, 1, 6], [18, 1, 6], .06, .06],
    ['water', 'Hot water to sink', 'hot-water', [1, 1.5, 8], [8, 1.5, 8], .05, .05],
    ['drainage', 'Freezer service drain', 'gravity-drain', [1, 1.2, 10], [10, .6, 10], .08, .08],
    ['power', 'Kitchen power', 'electrical-power', [1, 3, 14], [18, 3, 14], .1, .1],
    ['fire', 'Sprinkler branch', 'fire-water', [2, 4.5, 12], [8, 4.5, 12], .08, .08],
  ];
  for (const [role, name, service, start, end, width, height] of specs) {
    const fromId = role + '-source', toId = role + '-terminal';
    context.equipment.push({id: fromId, name: name + ' source', kind: role === 'drainage' ? 'freezer' : 'service-source', componentId: null, evidence: proof(role + ' source')},
      {id: toId, name: name + ' terminal', kind: role === 'fire' ? 'sprinkler' : 'service-terminal', componentId: null, evidence: proof(role + ' terminal')});
    context.ports.push({id: fromId + '-port', name: 'External source connection', equipmentId: fromId, trade: DESIGN_ROLES[role].trade, service, point: start},
      {id: toId + '-port', name: 'External terminal connection', equipmentId: toId, trade: DESIGN_ROLES[role].trade, service, point: end});
    const connection = {id: role + '-connection', name, role, fromPortId: fromId + '-port', toPortId: toId + '-port',
      routeId: role + '-route', width, height, clearance: .08, unitCost: null};
    context.connections.push(connection);
    const route = seededRoute(context, connection);
    if (role === 'water') route.points = [start, [1, 1.5, 10], [8, 1.5, 10], end];
    if (role === 'drainage') route.points = [start, [3, 1.05, 9], [7, .8, 9], end];
    model.routes.push(route);
  }
  context.zones.push({id: 'cold-zone', name: 'Sub-zero freezer service area', min: [3.5, .3, 8.5], max: [6.5, 2, 9.5], temperatureC: -18, evidence: proof('Declared freezer service temperature')});
  context.rules.push(
    {id: 'hot-water-limit', type: 'maximum-length', connectionId: 'water-connection', maxLengthM: 8, evidence: proof('Entered hot-water path limit; illustrative project rule')},
    {id: 'drain-fall', type: 'gravity-fall', connectionId: 'drainage-connection', minSlope: .02, evidence: proof('Entered minimum drain fall; illustrative project rule')},
    {id: 'drain-freeze', type: 'freeze-exposure', connectionId: 'drainage-connection', zoneIds: ['cold-zone'], protection: 'none',
      protectionEvidence: {label: '', sha256: null, locator: ''}, evidence: proof('Avoid unprotected sub-zero exposure')},
    {id: 'sprinkler-volume', type: 'protected-volume', portId: 'fire-terminal-port', min: [7.5, 3, 11.5], max: [8.5, 4.4, 12.5],
      excludeConnectionIds: ['fire-connection'], evidence: proof('Entered sprinkler obstruction review volume; no coverage certification')},
  );
  return {model: normalizeCoordination(model), context: normalizeTradeContext(model, context)};
}
