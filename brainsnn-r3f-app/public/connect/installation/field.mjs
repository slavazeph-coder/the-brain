/**
 * Local operator register. These are self-reported observations, not
 * authenticated signatures, work orders or physical verification. A photo
 * digest lets the operator match a retained file, not assess its contents.
 */
import { sha256 } from '../../world/projects-sha256.mjs';
import { checks, planRooms } from './planner.mjs';

const schema = 'brainsnn.installation.field.v1';
function requireValue(ok, message) { if (!ok) throw new Error(message); }

export function photoSha256(bytes) {
  requireValue(bytes instanceof Uint8Array && bytes.length > 0, 'Choose a nonempty completion photo.');
  return Array.from(sha256(bytes), n => n.toString(16).padStart(2, '0')).join('');
}

function text(value, label) {
  requireValue(typeof value === 'string' && value.trim() && value.length <= 96 &&
    !/[\u0000-\u001f\u007f]/.test(value), 'Enter ' + label + ' (1–96 characters).');
  return value.trim();
}

function fields(value, names) {
  requireValue(value && typeof value === 'object' && !Array.isArray(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value))
    && Object.keys(value).every(key => names.includes(key)), 'Check the register fields.');
}

function event(state, input, names) {
  fields(input, ['planId', 'recordedAt', ...names]);
  requireValue(input.planId === state.plan.planId, 'The plan changed. Review the current plan.');
  requireValue(!state.plan.hold, state.plan.hold);
  const { recordedAt } = input;
  requireValue(typeof recordedAt === 'string' && Number.isFinite(Date.parse(recordedAt)) &&
    new Date(recordedAt).toISOString() === recordedAt, 'Invalid register date.');
  return { planId: state.plan.planId, recordedAt };
}

function acknowledge(state, input) {
  const entry = event(state, input, ['dimensions', 'specs', 'operator']);
  requireValue(!state.acknowledgment, 'This plan has already been checked.');
  requireValue(input.dimensions === true && input.specs === true,
    'Check site dimensions independently and confirm the project specifications.');
  state.acknowledgment = { ...entry, dimensions: true, specs: true, operator: text(input.operator, 'an operator name') };
}

function approve(state, input) {
  const entry = event(state, input, ['approver']);
  requireValue(state.acknowledgment, 'Record the site and specifications check first.');
  requireValue(!state.approval, 'Approval already recorded.');
  state.approval = { ...entry, approver: text(input.approver, 'an approver name') };
}

function record(state, input) {
  const entry = event(state, input, ['room', 'sourceId', 'model', 'serial', 'photoSha256', 'checks', 'signoff']);
  requireValue(state.approval, 'Record approval for this plan first.');
  const row = state.plan.rows.find(r => r.room === input.room);
  requireValue(row && row.sourceId === input.sourceId, 'Room and survey must match the current plan.');
  requireValue(row.model === input.model, 'Wrong model. Expected ' + row.model + '.');
  const serial = text(input.serial, 'the installed serial number').toUpperCase();
  requireValue(typeof input.photoSha256 === 'string' && /^[0-9a-f]{64}$/i.test(input.photoSha256),
    'A valid photo SHA-256 reference is required.');
  const photo = input.photoSha256.toLowerCase();
  for (const prior of state.records) {
    requireValue(prior.room !== row.room, 'This room already has a record.');
    requireValue(prior.serial !== serial, 'That serial is already assigned to another room.');
    requireValue(prior.photoSha256 !== photo, 'Each room requires its own photo.');
  }
  fields(input.checks, checks);
  for (const k of checks) requireValue(input.checks[k] === true, 'Check failed or missing for ' + k + '.');
  const signoff = text(input.signoff, 'the inspector sign-off');
  state.records.push({ ...entry, room: row.room, sourceId: row.sourceId, model: row.model,
    serial, photoSha256: photo, checks: { ...input.checks }, signoff });
  state.complete = state.records.length === state.plan.rows.length;
}

// Rebuild all computed values from the survey and replay only admissible
// operator events. Never trust a saved total, completion flag or assignment.
export function openField(currentPlan, saved = null) {
  requireValue(currentPlan?.simulationOnly === false && Array.isArray(currentPlan.rows),
    'Use an entered project plan, separate from the simulation.');
  const plan = planRooms(currentPlan.rows.map(({ room, dimensions, sourceId, spans }) => ({ room, dimensions, sourceId, spans })),
    currentPlan.options, currentPlan.specs);
  requireValue(plan.planId === currentPlan.planId, 'The plan changed. Recalculate the project.');
  const state = { schema, plan, acknowledgment: null, approval: null, records: [],
    complete: false, physicalValidated: false, hardwareCommands: false };
  if (saved === null) return state;
  requireValue(saved?.schema === schema && saved.plan?.planId === plan.planId, 'Saved register belongs to another plan.');
  requireValue(Array.isArray(saved.records) && saved.records.length <= plan.rows.length, 'Check register size.');
  if (saved.acknowledgment !== null) acknowledge(state, saved.acknowledgment);
  if (saved.approval !== null) approve(state, saved.approval);
  for (const item of saved.records) record(state, item);
  return state;
}

function append(state, action, input) {
  const current = openField(state?.plan, state);
  action(current, { ...input, recordedAt: new Date().toISOString() });
  return current;
}

export const acknowledgeField = (state, input) => append(state, acknowledge, input);
export const approveField = (state, input) => append(state, approve, input);
export const recordField = (state, input) => append(state, record, input);
