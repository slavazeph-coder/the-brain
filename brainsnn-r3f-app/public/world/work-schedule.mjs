/** Planner-entered construction activities bound to one compiled scene revision. */
export const SCHEDULE_SCHEMA = 'brainsnn.work-schedule.v1';
export const SCHEDULE_HEADER = 'id,name,start,finish,predecessors,crew,equipment,zone,componentIds';
export const MAX_SCHEDULE_BYTES = 1024 * 1024;
const columns = SCHEDULE_HEADER.split(',');
const maxActivities = 512;
const bindingFields = ['sceneSha256', 'sourceSha256', 'contentSha256', 'revision', 'units', 'coordinateFrame'];
const activityId = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const digest = /^[0-9a-f]{64}$/;

export function isScheduleDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) return false;
  const date = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function requireFields(record, fields, label) {
  if (!record || typeof record !== 'object' || Array.isArray(record) ||
      Object.keys(record).length !== fields.length ||
      !fields.every(field => Object.hasOwn(record, field))) {
    throw Error(`Unexpected or missing fields in ${label}.`);
  }
}

export function validateScheduleBinding(binding) {
  requireFields(binding, bindingFields, 'scene binding');
  for (const key of ['sceneSha256', 'sourceSha256', 'contentSha256']) {
    if (typeof binding[key] !== 'string' || !digest.test(binding[key])) throw Error('Invalid scene binding digest.');
  }
  if (!Number.isInteger(binding.revision) || binding.revision < 0 || binding.revision > 1e6 ||
      binding.units !== 'm' || binding.coordinateFrame !== 'right-handed-y-up') {
    throw Error('Invalid scene binding revision, units or coordinate frame.');
  }
}

function plainText(value, field, optional = false) {
  if (typeof value !== 'string' || value.length > 256 ||
      (!optional && !value.trim()) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) {
    throw Error(`Invalid ${field}. Use up to 256 characters of plain text.`);
  }
  return value.trim();
}

function idList(list, field, limit) {
  if (!Array.isArray(list) || list.length > limit || new Set(list).size !== list.length ||
      !list.every(id => typeof id === 'string' && activityId.test(id))) {
    throw Error(`Invalid or repeated ID in ${field}.`);
  }
  return Object.freeze([...list]);
}

// A predecessor may appear after its successor in the file. CSV row order has no scheduling meaning.
function checkDependencies(activities) {
  const activitiesById = new Map(activities.map(activity => [activity.id, activity]));
  if (activitiesById.size !== activities.length) throw Error('Activity IDs must be unique.');
  const checked = new Set();
  const visiting = new Set();
  function visit(id) {
    if (checked.has(id)) return;
    if (visiting.has(id)) throw Error(`Cyclic activity dependencies at ${id}.`);
    const activity = activitiesById.get(id);
    if (!activity) throw Error(`Unknown predecessor ${id}.`);
    visiting.add(id);
    activity.predecessors.forEach(visit);
    visiting.delete(id);
    checked.add(id);
  }
  activities.forEach(activity => visit(activity.id));
}

export function validateBaseline(value, binding, parts) {
  requireFields(value, ['schema', 'binding', 'activities'], 'schedule baseline');
  if (value.schema !== SCHEDULE_SCHEMA) throw Error('Unsupported work schedule schema.');
  validateScheduleBinding(binding);
  validateScheduleBinding(value.binding);
  if (bindingFields.some(key => binding[key] !== value.binding[key])) {
    throw Error('The schedule belongs to different scene bytes, source geometry or component revision.');
  }
  if (!Array.isArray(parts) || !parts.length || parts.length > 1024) throw Error('Open a compiled component inventory.');
  const componentIds = new Set(parts.map(part => part.componentId));
  if (!Array.isArray(value.activities) || !value.activities.length || value.activities.length > maxActivities) {
    throw Error(`Use between 1 and ${maxActivities} activities.`);
  }
  const activities = value.activities.map(activity => {
    requireFields(activity, columns, 'activity');
    if (typeof activity.id !== 'string' || !activityId.test(activity.id)) {
      throw Error('Activity IDs need 1 to 64 letters, digits, underscores, periods or hyphens and must begin with a letter or digit.');
    }
    if (!isScheduleDate(activity.start) || !isScheduleDate(activity.finish) || activity.start > activity.finish) {
      throw Error(`Invalid dates for ${activity.id}. Use YYYY-MM-DD with finish on or after start.`);
    }
    const predecessors = idList(activity.predecessors, 'predecessors', maxActivities - 1);
    const linkedComponents = idList(activity.componentIds, 'componentIds', 1024);
    if (!linkedComponents.length || !linkedComponents.every(id => componentIds.has(id))) {
      throw Error(`Activity ${activity.id} must link to components in this scene.`);
    }
    return Object.freeze({
      id: activity.id, name: plainText(activity.name, 'activity name'), start: activity.start, finish: activity.finish,
      predecessors, crew: plainText(activity.crew, 'crew', true), equipment: plainText(activity.equipment, 'equipment', true),
      zone: plainText(activity.zone, 'work area'), componentIds: linkedComponents,
    });
  });
  checkDependencies(activities);
  return Object.freeze({schema: SCHEDULE_SCHEMA, binding: Object.freeze({...binding}), activities: Object.freeze(activities)});
}

function csvRows(text) {
  if (typeof text !== 'string' || text.length > MAX_SCHEDULE_BYTES ||
      new TextEncoder().encode(text).byteLength > MAX_SCHEDULE_BYTES) {
    throw Error('Schedule CSV limit is 1 MiB.');
  }
  const rows = [];
  let row = [], field = '', quoted = false, closed = false;
  function finishField() {
    if (row.length >= columns.length) throw Error('Unexpected extra CSV column.');
    row.push(field);
    field = '';
    closed = false;
  }
  function finishRow() {
    finishField();
    if (row.length !== columns.length) throw Error(`Schedule CSV row ${rows.length + 1} needs ${columns.length} columns.`);
    if (rows.length >= maxActivities + 1) throw Error(`Use at most ${maxActivities} activities.`);
    rows.push(row);
    row = [];
  }
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const character = text[i];
    if (quoted) {
      if (character !== '"') field += character;
      else if (text[i + 1] === '"') { field += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (character === ',') {
      finishField();
    } else if (character === '\r' || character === '\n') {
      if (character === '\r' && text[i + 1] === '\n') i++;
      finishRow();
    } else if (closed) {
      throw Error('Unexpected text after quoted CSV field.');
    } else if (character === '"') {
      if (field) throw Error('Misplaced quote in CSV field.');
      quoted = true;
    } else {
      field += character;
    }
  }
  if (quoted) throw Error('Unterminated quoted CSV field.');
  if (field || row.length || closed) finishRow();
  return rows;
}

function splitIds(field) {
  return field.trim() ? field.split('|').map(id => id.trim()) : [];
}

export function parseScheduleCsv(text, binding, parts) {
  const [header, ...rows] = csvRows(text);
  if (!header || !columns.every((name, index) => header[index] === name)) {
    throw Error(`Expected CSV header: ${SCHEDULE_HEADER}`);
  }
  const activities = rows.map(row => {
    const activity = Object.fromEntries(columns.map((name, index) => [name, row[index].trim()]));
    activity.predecessors = splitIds(activity.predecessors);
    activity.componentIds = splitIds(activity.componentIds);
    return activity;
  });
  return validateBaseline({schema: SCHEDULE_SCHEMA, binding, activities}, binding, parts);
}
