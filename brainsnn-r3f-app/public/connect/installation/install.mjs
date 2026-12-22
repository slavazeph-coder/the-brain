import { checks, defaults, planRooms, requirements, simulate } from './planner.mjs';
import { acknowledgeField, approveField, openField, photoSha256, recordField } from './field.mjs';
import { drawCabinet } from './cabinet.mjs';
import { runDrills } from './stress.mjs';
import { evaluatePhoneSpan, PHONE_MAX_BYTES } from '../../world/phone-span.mjs';

const el = id => document.getElementById(id);
const node = (name, text, cls = '') => {
  const n = document.createElement(name);
  n.textContent = text;
  n.className = cls;
  return n;
};
const show = (id, visible) => { el(id).hidden = !visible; };
const set = (id, value) => { el(id).textContent = value; };
const pressed = (btn, value) => btn.setAttribute('aria-pressed', String(value));
const pairs = (keys, fn) => Object.fromEntries(keys.map(k => [k, fn(k)]));
const money = n => 'C$' + n.toLocaleString('en-CA');
const axes = Object.keys(requirements.M40);
const labels = { width: 'Opening', height: 'Height', depth: 'Depth', swing: 'Door swing',
  vent: 'Air gap', service: 'Service', route: 'Route' };
const actions = { direct: 'Direct fit', stock: 'Use spare', modify: 'Alter', recheck: 'Hold' };
const prices = { stock: ['M30 stock', 200], budget: ['Cap · CAD', 10000000],
  moveCost: ['Move · CAD', 100000], modifyCost: ['Alteration · CAD', 100000] };
const afterChecks = { fit: 'Installed fit', swing: 'Full door travel', vent: 'Ventilation',
  service: 'Service access', route: 'Delivery route', modification: 'Changes completed or none needed' };
const ctx = document.querySelector('canvas').getContext('2d');
const modes = Array.from(el('views').children);
const phoneHelp = el('estimate').textContent;
let sample = simulate(), local = false, field = null, selected = 302, filter = '', editing = null;
let options = defaults, specs = requirements, mode = 'fit', animation = 0, pendingPhone = 0;
let traces = {}, drills = [];
const current = () => local ? field?.plan : sample;
const active = () => current()?.rows.find(r => r.room === selected);
const surveyRows = () => field?.plan.rows.map(({room, dimensions, sourceId, spans}) => ({room, dimensions, sourceId, spans})) ?? [];
const recorded = room => field?.records.some(r => r.room === room);
const isHeld = row => Boolean(row.problem);
function fieldNumber(id, title, min, max, required = true) {
  const input = document.createElement('input');
  Object.assign(input, { id, type: 'number', inputMode: 'numeric', min, max, required });
  input.setAttribute('aria-label', title);
  return input;
}
function labelled(container, title, input) {
  const label = node('label', title);
  label.append(input);
  el(container).append(label);
}
for (const key of axes) {
  el('axis').add(new Option(labels[key],key));
  const title = labels[key] + ' · mm';
  labelled('dimensions', title, fieldNumber(key, title, 0, 20000, false));
  el(key).oninput = () => { delete traces[key]; displayTraces(); };
  const row = node('div', '', 'specrow');
  row.append(node('span', labels[key]));
  for (const model of ['M40', 'M30']) row.append(fieldNumber(model + key, model + ' ' + labels[key], 1, 20000));
  el('mins').append(row);
}
for (const [key, [name, limit]] of Object.entries(prices)) labelled('prices', name, fieldNumber(key, name, 0, limit));
for (const key of checks) {
  const label = node('label','');
  label.append(Object.assign(document.createElement('input'), { type:'checkbox', name:key, required:true }),
    ' ' + afterChecks[key]);
  el('checks').append(label);
}

function loadRules() {
  for (const key of Object.keys(prices)) el(key).value = (local ? options : sample.options)[key];
  for (const m of ['M40', 'M30']) for (const k of axes) el(m + k).value = specs[m][k];
  show('specs', local);
  set('optionsLabel', local ? '2   Check model limits, stock and pricing' : 'Inventory and cost assumptions');
  set('rulesError','');
}
function demoSummary() {
  const { counts, cost, stage, hold } = sample;
  const title = [
    counts.direct + ' rooms fit immediately. Review the rest.',
    hold || 'All rooms assigned. Review ' + money(cost) + ' in extra work.',
    'The sample manager approved ' + money(cost) + '.',
    hold,
    counts.verified + ' of 100 simulated installations passed review.',
  ];
  const detail = [
    'I need the air gap in 304, door swing in 604, back panel in 904 and delivery width in 1204.',
    hold ? 'Review the held rooms or adjust inventory and the cost cap.' : 'I updated the four missing views. Check the revised plan before approval.',
    'Compare each assigned unit to its delivery, inspection checklist, photo reference and sign-off.',
    'Room 1208 received an M30. Keep the room open until the M40, new evidence and sign-off arrive.',
    'Room 1208 retains both attempts. Select a room to trace its decision or export the complete record.',
  ];
  set('step', 'Grace   /   Simulation   /   ' + (stage + 1) + ' of 5');
  set('headline',title[stage]);
  set('explain',detail[stage]);
  set('next',['Add four rechecks','Simulate approval','Inspect deliveries','Review correction','Replay'][stage]);
  el('next').disabled = stage === 1 && !sample.canApprove;
}
function chooseDemo(stage, settings = sample.options) {
  sample = simulate(stage, settings);
  selected = [302,304,303,1208,1208][sample.stage];
  filter = '';
  loadRules();
  render();
}
el('next').onclick = () => chooseDemo((sample.stage + 1) % 5);
el('reset').onclick = () => chooseDemo(0, defaults);
function switchMode(useSite) {
  local = useSite;
  pressed(el('local'),local);
  pressed(el('example'),!local);
  show('demo',!local);
  show('survey',local);
  show('editTools',local);
  show('register',local);
  el('settings').open = false;
  loadRules();
  selected = local ? field?.plan.rows[0].room : sample.stage >= 3 ? 1208 : 302;
  filter = '';
  render();
}
el('example').onclick = () => switchMode(false);
el('local').onclick = () => switchMode(true);

function displayMap() {
  const plan = current();
  const groups = { '':'All', ...actions };
  if (!local && sample.stage >= 3) Object.assign(groups, { failed:'Mismatch', passed:'Passed' });
  if (local && field.records.length) groups.open = 'Unrecorded';
  const matches = (r, key) => key === '' || r.action === key || (key === 'passed' && r.verified)
    || (key === 'failed' && isHeld(r)) || (key === 'open' && !recorded(r.room));
  if (!plan.rows.some(r => matches(r,filter))) filter = '';
  el('filters').replaceChildren();
  for (const [key, label] of Object.entries(groups)) {
    const group = plan.rows.filter(r => matches(r,key));
    if (!group.length) continue;
    const btn = node('button', label + ' ' + group.length, key === 'failed' ? 'recheck' : key);
    pressed(btn, filter === key);
    btn.onclick = () => { filter = key; select(group[0].room); };
    el('filters').append(btn);
  }
  const map = el('map');
  map.replaceChildren();
  map.classList.toggle('field',local);
  for (const row of plan.rows.filter(r => matches(r,filter))) {
    const accepted = local ? recorded(row.room) : row.verified;
    const status = isHeld(row) ? 'recheck' : row.action;
    const btn = node('button', row.room, status);
    btn.title = 'Room ' + row.room + ' · ' + actions[status] + (accepted ? ' · Reviewed' : '');
    btn.setAttribute('aria-label',btn.title);
    pressed(btn,row.room === selected);
    btn.onclick = () => { select(row.room); el('map').querySelector('[aria-pressed=true]')?.focus({preventScroll:true}); };
    map.append(btn);
  }
  const focus = map.querySelector('[aria-pressed=true]');
  if (focus && map.scrollHeight > map.clientHeight) map.scrollTop =
    focus.getBoundingClientRect().top - map.getBoundingClientRect().top + map.scrollTop - map.clientHeight / 2 + 20;
}
function draw(animate = true) {
  const row = active();
  if (!row) return;
  cancelAnimationFrame(animation);
  const start = performance.now();
  const still = !animate || matchMedia('(prefers-reduced-motion: reduce)').matches;
  const d = row.dimensions;
  function paint(now) {
    const t = still ? 1 : Math.min(1, (now - start) / 760);
    const v = (1 - Math.cos(t * Math.PI)) / 2;
    ctx.clearRect(0,0,780,560);
    drawCabinet(ctx,780,560,{
      opening:d.width ?? undefined, depth:d.depth ?? undefined, height:d.height ?? undefined,
      unit:(row.proof?.model ?? row.model) === 'M30' ? 384 : 405, time:t,
      angle:.31 + .12*v, placement:mode === 'fit' ? v : 1, swing:mode === 'door' ? v : 0,
      mode:mode !== 'fit' ? mode : row.verified ? 'done' : isHeld(row) ? 'fail' : 'fit',
    });
    if (t < 1) animation = requestAnimationFrame(paint);
  }
  modes.forEach(btn => pressed(btn,btn.dataset.mode === mode));
  paint(start);
}
modes.forEach(btn => btn.onclick = () => { mode = btn.dataset.mode; draw(); });

function detail() {
  const row = active(), plan = current();
  const info = el('decision'), comp = el('comparison');
  set('roomTitle','Room ' + row.room);
  set('assignment', row.problem ? 'On hold' : (row.stockId || row.model) + ' · ' + actions[row.action]);
  const decision = row.reason === row.issue ? row.reason : row.issue + ' ' + row.reason;
  info.replaceChildren(node('strong',row.problem || decision),node('p',
    row.sourceId + '  ·  ' + (row.action === 'recheck' ? 'Unpriced' : money(row.cost) + ' extra  ·  ' + row.hours + ' h')));
  for (const [axis, span] of Object.entries(row.spans ?? {})) {
    info.append(node('p',labels[axis] + ' · ' + span.source + ' estimate ' + Number(span.lengthMm.toFixed(2)) +
      ' mm · spread ' + span.spreadMm + ' mm · file ' + span.digest.slice(0,10)));
  }
  for (const { proof, problem } of row.attempts ?? []) {
    info.append(node('p',[proof.photoId,proof.serial,problem || 'Passed · ' + proof.signoff].join('  /  '),problem ? 'problem' : ''));
  }
  if (local) {
    const saved = field.records.find(r => r.room === row.room);
    if (saved) info.append(node('p','Inspection recorded by ' + saved.signoff + ' · ' + saved.serial));
  }
  info.append(node('p','Illustration only. Check the figures below for actual clearance inputs.'));
  const table = document.createElement('table');
  const heading = table.insertRow();
  for (const title of ['mm','Survey','M40','M30']) heading.append(node('th',title));
  for (const k of axes) {
    const tr = table.insertRow();
    for (const value of [labels[k],row.dimensions[k] ?? 'Unknown',plan.specs.M40[k],plan.specs.M30[k]]) tr.append(node('td',value));
  }
  comp.replaceChildren(table);
  for (const alt of row.alternatives) comp.append(node('p',actions[alt.action] + ' · ' +
    (alt.feasible ? money(alt.cost) : 'Unavailable') + ' · ' + alt.reason));
  draw();
}
function select(room) {
  selected = room;
  mode = 'fit';
  displayMap();
  detail();
  if (local) review();
}
function render() {
  const plan = current();
  if (!local) demoSummary();
  show('plan',Boolean(plan));
  if (!plan) return;
  if (!active()) selected = plan.rows[0].room;
  const totals = [[money(plan.cost),'Extra work'],[plan.hours + ' h','Extra labour'],
    [money(plan.savings),'Below allowance'],[local ? field.records.length : plan.counts.verified,local ? 'Inspections logged' : 'Simulated passes']];
  el('metrics').replaceChildren(...totals.map(([value,label]) => {
    const div = node('div','');
    div.append(node('strong',value),label);
    return div;
  }));
  set('caption',(plan.hold || 'No open planning holds.') + ' Comparison allowance ' + money(plan.baseline) +
    ' for resolved rooms. Plan ' + plan.planId.slice(0,10) + '.');
  select(selected);
}

function replaceSurvey(rows, nextOptions = options, nextSpecs = specs, room = selected) {
  const plan = rows.length ? planRooms(rows,nextOptions,nextSpecs) : null;
  if (!plan) planRooms([{room:1,dimensions:{}}],nextOptions,nextSpecs);
  if (field?.acknowledgment && field.plan.planId !== plan?.planId &&
      !confirm('This creates a new plan and clears the current review and inspections. Export first to keep a copy. Continue?')) return false;
  if (!plan || field?.plan.planId !== plan.planId) field = plan ? openField(plan) : null;
  options = nextOptions;
  specs = nextSpecs;
  selected = room;
  filter = '';
  loadRules();
  render();
  return true;
}
el('rules').onsubmit = e => {
  e.preventDefault();
  try {
    const values = pairs(Object.keys(prices), k => el(k).valueAsNumber);
    if (local) {
      const limits = pairs(['M40','M30'], m => pairs(axes, k => el(m+k).valueAsNumber));
      if (!replaceSurvey(surveyRows(),values,limits)) { loadRules(); return; }
    } else chooseDemo(0,values);
    el('settings').open = false;
  } catch (error) { set('rulesError',error.message); }
};
function clearForm() {
  editing = null;
  pendingPhone++;
  traces = {};
  displayTraces();
  el('entry').reset();
  el('add').disabled = false;
  set('estimate',phoneHelp);
  set('entryError','');
  set('add','Add room');
}
function displayTraces() {
  el('traces').replaceChildren(...Object.entries(traces).map(([key,span]) =>
    node('p',labels[key] + ' · ' + span.source + ' · ' + Number(span.lengthMm.toFixed(2)) +
      ' mm estimated · spread ' + span.spreadMm + ' mm · ' + span.digest.slice(0,10))));
}
el('phone').onchange = async e => {
  const file = e.target.files[0], token = ++pendingPhone, key = el('axis').value;
  if (!file) return;
  el('add').disabled = true;
  // A rejected replacement scan must not leave a previously accepted value.
  delete traces[key];
  el(key).value = '';
  displayTraces();
  try {
    if (file.size > PHONE_MAX_BYTES) throw new Error('Use an original phone span up to 16 KiB.');
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (token !== pendingPhone) return;
    const raw = JSON.parse(new TextDecoder().decode(bytes));
    const { spreadM, source, distanceM } = evaluatePhoneSpan(raw);
    const spreadMm = Math.round(spreadM * 10000) / 10;
    const lengthMm = distanceM * 1000;
    traces[key] = {source, spreadMm, lengthMm, digest:photoSha256(bytes)};
    el(key).value = Math.floor(lengthMm);
    displayTraces();
    set('estimate', labels[key] + ' rounded down to whole mm. Check independently. Editing a reading removes its phone reference.');
  } catch (error) {
    if (token === pendingPhone) set('estimate','No reading imported. ' + error.message);
  } finally {
    if (token === pendingPhone) { el('add').disabled = false; el('phone').value = ''; }
  }
};
el('entry').onsubmit = e => {
  e.preventDefault();
  try {
    const room = el('room').valueAsNumber;
    const dimensions = pairs(axes,k => el(k).value === '' ? null : el(k).valueAsNumber);
    const sourceId = el('reference').value.trim();
    const rows = surveyRows().filter(r => r.room !== editing);
    if (replaceSurvey([...rows,{ room, dimensions, sourceId, spans:traces }],options,specs,room)) {
      clearForm();
      el('inputs').open = false;
      el('plan').scrollIntoView({block:'start'});
    }
  } catch (error) { set('entryError',error.message); }
};
el('cancel').onclick = clearForm;
el('edit').onclick = () => {
  clearForm();
  const row = active();
  editing = row.room;
  traces = { ...row.spans };
  displayTraces();
  el('inputs').open = true;
  el('room').value = row.room;
  el('reference').value = row.sourceId;
  for (const k of axes) el(k).value = row.dimensions[k] ?? '';
  set('add','Update room');
  el('room').focus();
};
el('remove').onclick = () => {
  if (!confirm('Remove room ' + selected + ' from the survey?')) return;
  if (replaceSurvey(surveyRows().filter(r => r.room !== selected))) clearForm();
};
function review() {
  const { plan, acknowledgment, approval, records } = field;
  set('progress', [plan.hold, acknowledgment && 'Checked by ' + acknowledgment.operator,
    approval && 'Approved by ' + approval.approver, records.length + ' of ' + plan.rows.length + ' inspections logged.',
    recorded(selected) && 'Room ' + selected + ' already recorded.'].filter(Boolean).join(' · '));
  for (const form of ['ack','approve','after']) el(form).reset();
  show('ack',!plan.hold && !acknowledgment);
  show('approve',acknowledgment && !approval);
  show('after',approval && !recorded(selected));
  set('afterTitle','Room ' + selected + ' · ' + active().sourceId);
  set('registerError','');
}
for (const name of ['ack','approve','after']) {
  el(name).onsubmit = async e => {
    e.preventDefault();
    const start = field, row = active();
    const data = new FormData(el(name));
    const planId = start.plan.planId;
    try {
      if (name === 'ack') field = acknowledgeField(start,{planId, operator:data.get('operator'),
        dimensions:data.has('dimensions'), specs:data.has('specs')});
      if (name === 'approve') field = approveField(start,{planId, approver:data.get('approver')});
      if (name === 'after') {
        if (Number(data.get('observed')) !== row.room) throw new Error('Observed room differs from this assignment.');
        const photo = data.get('photo');
        if (!photo?.size || photo.size > 15000000 || !photo.type.startsWith('image/')) throw new Error('Choose a photo under 15 MB.');
        const digest = photoSha256(new Uint8Array(await photo.arrayBuffer()));
        if (!local || field !== start || active() !== row) throw new Error('Selection changed. Check the room and try again.');
        field = recordField(start,{planId, room:row.room, sourceId:row.sourceId, model:data.get('model'),
          serial:data.get('serial'), photoSha256:digest, checks:pairs(checks,k => data.has(k)), signoff:data.get('signoff')});
        filter = '';
      }
      render();
    } catch (error) { set('registerError',error.message); }
  };
}
el('export').onclick = () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(local ? field : { ...sample, drills },null,2)],{type:'application/json'}));
  a.download = 'BrainSNN-' + (local ? 'site-' : 'simulation-') + current().planId.slice(0,10) + '.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href),30000);
};
el('restore').onchange = async e => {
  const file = e.target.files[0];
  if (!file) return;
  set('restoreError','');
  try {
    if (file.size > 2000000) throw new Error('Choose a site register up to 2 MB.');
    const saved = JSON.parse(await file.text());
    const next = openField(saved.plan,saved);
    if (!local || (field && !confirm('Replace the current site register with this file?'))) return;
    field = next;
    options = next.plan.options;
    specs = next.plan.specs;
    clearForm();
    el('inputs').open = false;
    switchMode(true);
  } catch (error) { set('restoreError','Unable to open the site register. ' + error.message); }
  finally { e.target.value = ''; }
};
el('startTests').onclick = () => {
  const list = el('cases');
  list.replaceChildren();
  drills = [];
  try {
    drills = runDrills();
    const passed = drills.filter(d => d.detected && d.resolved).length;
    set('result',passed + ' of ' + drills.length + ' problems caught and resolved in simulation. Included in the demo JSON.');
    for (const phase of new Set(drills.map(d => d.phase))) {
      const group = drills.filter(d => d.phase === phase);
      const panel = node('details','');
      const total = group.filter(d => d.detected && d.resolved).length;
      panel.append(node('summary',phase[0].toUpperCase() + phase.slice(1) + ' · ' + total + ' of ' + group.length));
      for (const d of group) {
        const section = node('details','');
        section.append(node('summary',d.id + ' · Room ' + d.room + ' · ' + d.fault),
          node('p',d.finding),node('p',d.remedy),node('strong',d.detected && d.resolved ? 'Passed on retry' : 'Review needed'));
        panel.append(section);
      }
      list.append(panel);
    }
  } catch (error) { set('result','Test run incomplete. ' + error.message); }
};
loadRules();
render();
