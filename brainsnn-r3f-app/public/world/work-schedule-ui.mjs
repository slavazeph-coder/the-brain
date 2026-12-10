import {mountSiteCamera} from './site-camera-ui.mjs';
import {mountWorkSchedulePlan} from './work-schedule-plan-ui.mjs';
import {MAX_SCHEDULE_BYTES, SCHEDULE_HEADER, isScheduleDate, parseScheduleCsv} from './work-schedule.mjs';
import {MAX_REPLAY_BYTES, appendScheduleEvent, evaluateSchedule, exportScheduleReplay, exportScheduleTransitions, importScheduleReplay} from './work-schedule-events.mjs';

const symbols = {working:'●', waiting:'▲', blocked:'■', scheduled:'◇', complete:'✓', overdue:'!', unknown:'?'};
const priority = ['blocked', 'overdue', 'waiting', 'working', 'scheduled', 'complete'];
const eventNames = {hold:'Simulated hold', release:'Simulated release', complete:'Simulated completion', observe:'Field report', review:'Review decision', reschedule:'Revised plan'};
const typed = (tag, text) => Object.assign(document.createElement(tag), text === undefined ? {} : {textContent:text});
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const title = text => text.charAt(0).toUpperCase() + text.slice(1);
const button = (action, text) => `<button type="button" data-ws-action="${action}">${text}</button>`;
const option = (value, label) => `<option value="${esc(value)}">${esc(label)}</option>`;
const badge = status => `<span class="ws-status" data-ws-status="${esc(status)}"><b aria-hidden="true">${esc(symbols[status] || '?')}</b>${esc(title(status))}</span>`;
const displayTime = iso => iso.replace('T',' ').replace(/(:00)?(\.000)?Z$/, ' UTC');
const newId = () => 'event-' + crypto.randomUUID();
const inputTime = iso => iso.replace(/Z$/, '');
const utc = value => {
  if (!value || !isScheduleDate(value.slice(0,10))) throw Error('Choose a valid UTC date and time.');
  const instant = new Date(value + 'Z');
  if (!Number.isFinite(instant.valueOf())) throw Error('Invalid UTC date or time.');
  return instant.toISOString();
};
const minTime = Date.parse('0001-01-01T00:00:00.000Z');
const maxTime = Date.parse('9999-12-31T23:59:59.999Z');
const shiftTime = (at, delta) => new Date(Math.min(maxTime,Math.max(minTime,Date.parse(at) + delta))).toISOString();
const plusMinute = at => shiftTime(at,60000);
const formLabel = (text, control) => `<label>${text}${control}</label>`;
const fieldSelect = (field, options) => `<select data-ws-field="${field}" name="${field}">${options}</select>`;
const fieldInput = (field, type, attributes = '') => `<input data-ws-field="${field}" name="${field}" type="${type}" ${attributes}>`;
const selectedValue = (select, id) => { if ([...select.options].some(o => o.value === id)) select.value = id; };
function spreadsheetCell(value) {
  const safe = /^[=+@\-\t\r]/.test(value) ? "'" + value : value;
  return '"' + safe.replaceAll('"','""') + '"';
}

function planSvg(parts, frame) {
  const width = 400, height = 230, pad = 16;
  const dx = frame.max[0] - frame.min[0], dz = frame.max[2] - frame.min[2];
  const scale = Math.min((width - pad * 2) / Math.max(dx, 0.01), (height - pad * 2) / Math.max(dz, 0.01));
  const x = v => (width / 2 + (v - frame.centre[0]) * scale).toFixed(2);
  const z = v => (height / 2 + (v - frame.centre[2]) * scale).toFixed(2);
  // Draw smaller, higher envelopes and hosted openings last so they can be selected.
  const visible = parts.filter(part => part.centre && part.size).sort((a,b) =>
    Number(b.floor) - Number(a.floor) || Number(a.kind === 'opening') - Number(b.kind === 'opening') ||
    a.centre[1] - b.centre[1] || b.size[0] * b.size[2] - a.size[0] * a.size[2]);
  const shapes = visible.map(part => {
    const [cx,,cz] = part.centre, [sx,,sz] = part.size;
    const angle = (part.yaw || 0) * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle);
    const points = [[-.5,-.5],[.5,-.5],[.5,.5],[-.5,.5]].map(([i,j]) =>
      x(cx + c * i * sx + s * j * sz) + ',' + z(cz - s * i * sx + c * j * sz)).join(' ');
    return `<g role="button" tabindex="0" data-ws-part="${esc(part.componentId)}" data-kind="${esc(part.floor ? 'floor' : part.kind)}" aria-label="${esc(part.label)}"><title>${esc(part.label)}</title><polygon points="${points}"/><text x="${x(cx)}" y="${z(cz)}" text-anchor="middle" dominant-baseline="central" aria-hidden="true"></text></g>`;
  });
  return `<svg class="ws-map" viewBox="0 0 ${width} ${height}" role="group" aria-label="Work areas in plan view">${shapes.join('')}</svg>`;
}

export function mountWorkSchedule({host, review, displayParts = review.parts, onFocus = () => {}, onSelect = () => {}, onStatuses = () => {}, onPhase = () => {}, isCurrent = () => true, download, exampleCsv, cameraMode = false}) {
  const root = typed('section');
  root.className = 'work-schedule';
  root.dataset.workSchedule = '';
  root.dataset.ready = 'false';
  root.setAttribute('aria-label', 'Work schedule');
  host.append(root);
  const q = selector => root.querySelector(selector);
  const action = name => q(`[data-ws-action="${name}"]`);
  const field = name => q(`[data-ws-field="${name}"]`);
  const inventory = new Map(displayParts.map(part => [part.componentId, part]));
  const stop = new AbortController();
  const listen = (target,type,callback) => target.addEventListener(type,callback,{signal:stop.signal});
  let baseline = null, example = null, events = [], rows = [], cursor, step = 0;
  let activeId = null, componentId = null, fileEpoch = 0, saveRevision = 0, dirty = false, planningDirty = false, pending = null;
  let linked = new Map(), byId = new Map(), byState = new Map(), mapNodes = new Map();
  let transitionRangeEdited = false;
  let closeCamera, cameraDraft = null;
  const current = () => !stop.signal.aborted && isCurrent();
  const ready = () => { if (!current()) throw Error('Reopen the compiled model to continue with its schedule.'); };
  function status(text, error = false) {
    if (stop.signal.aborted) return;
    const node = q('[data-ws-message]');
    node.textContent = text;
    node.classList.toggle('error', error);
  }

  root.innerHTML = `<header class="ws-header"><div><h3>Work schedule</h3><p>Find the work that depends on a location and inspect what happens when it closes.</p></div></header>
    <div class="ws-files"><label>Import planner CSV<input type="file" accept=".csv,text/csv" data-ws-input="csv"></label>
    <label>Open journal replay<input type="file" accept=".json,application/json" data-ws-input="replay"></label>
    ${button('template','Download CSV template')}</div>
    <details class="ws-help"><summary>CSV columns and component IDs</summary><p>Use one row per activity and dates in YYYY-MM-DD format. Separate multiple predecessor or component IDs with a vertical bar (|). Every activity needs a work area and at least one component from this scene.</p><code>${SCHEDULE_HEADER}</code>
    <label>Component IDs for this scene<select data-ws-inventory>${review.parts.map(p => option(p.componentId, p.label + ' · ' + p.sourceName)).join('')}</select></label>
    <output class="ws-id" data-ws-component-id></output>${button('inventory','Download component IDs (CSV)')}</details>
    <p class="ws-message" data-ws-message role="status" aria-live="polite">Choose a schedule to begin. The template includes editable starter activities linked to this scene.</p>
    <div class="ws-pending" data-ws-pending hidden>Replace this schedule and its unexported changes? ${button('replace','Replace schedule')} ${button('cancel-replace','Keep this schedule')}</div>
    <div data-ws-planning></div>
    <div class="ws-body" data-ws-body hidden>
      <div class="ws-toolbar"><label>Review time (UTC)<input data-ws-input="cursor" type="datetime-local" step="0.001"></label>
      <div class="ws-step">${button('previous','Previous step')}<output data-ws-position></output>${button('next','Next step')}</div></div>
      <div class="ws-example" data-ws-example hidden><div><strong>Doorway rehearsal</strong><p>Test a simulated closure during the delivery.</p></div>
      ${button('close-doorway','Simulate doorway closure')}${button('release-doorway','Release doorway hold')}</div>
      <div class="ws-main"><div class="ws-activities"><h4>Activities</h4><p class="ws-note">Scenario status at the selected time</p><div data-ws-list role="group" aria-label="Scheduled activities"></div></div>
      <div class="ws-plan"><h4>Work areas</h4><div data-ws-map></div><p class="ws-note" data-ws-map-note></p></div></div>
      <section class="ws-inspector" data-ws-inspector aria-label="Selected activity"></section>
      <div data-ws-camera></div>
      <details class="ws-resources"><summary>Crews and equipment</summary><div data-ws-resources></div></details>
      <details class="ws-events"><summary>Record an event</summary><p>Field reports and review decisions keep the source you enter. Simulated holds affect the scenario only.</p><form data-ws-form>
      <div class="ws-grid">${formLabel('Event type',fieldSelect('kind',Object.entries(eventNames).map(([v,l])=>option(v,l)).join('')))}
      ${formLabel('Effective time (UTC)',fieldInput('at','datetime-local','step="0.001" required'))}</div>
      <div data-ws-fields class="ws-grid"></div><div class="ws-grid">
      ${formLabel('Source or evidence reference',fieldInput('source','text','maxlength="256" required placeholder="Person, field report, or scenario reference"'))}
      ${formLabel('Reason',fieldInput('reason','text','maxlength="512" required placeholder="What changed and why?"'))}</div>
      <button data-ws-action="record" type="submit">Record event</button></form></details>
      <details class="ws-log"><summary>Event history <span data-ws-event-count></span></summary><ol data-ws-log></ol></details>
      <details class="ws-transitions"><summary>Export status changes</summary><p>Choose the UTC dates for a report of changes by activity, crew and equipment.</p>
      <div class="ws-grid">${formLabel('From date', fieldInput('from','date','required'))}${formLabel('Through date', fieldInput('through','date','required'))}</div>
      ${button('transitions','Download transitions JSON')}</details>
      <div class="ws-footer">${button('export','Export journal replay JSON')}<p>Stores the frozen baseline, dated events and model identity. Use “Save planning replay” above to also keep component roles, resources, quantities and alternatives.</p></div>
    </div>`;
  if (cameraMode) q('[data-ws-body]').prepend(q('[data-ws-camera]'));
  q('[data-ws-component-id]').textContent = q('[data-ws-inventory]').value;
  q('[data-ws-map]').innerHTML = planSvg(displayParts, review.frame);
  mapNodes = new Map([...q('[data-ws-map]').querySelectorAll('[data-ws-part]')].map(node => [node.dataset.wsPart,node]));
  const missing = displayParts.length - mapNodes.size;
  q('[data-ws-map-note]').textContent = 'Tap a footprint to inspect linked work.' + (missing ? ` ${missing} component(s) have no projectable envelope and remain available in the list.` : '');
  const exampleTime = '2026-12-01T09:00:00.000Z';
  const sampleMatches = () => example && JSON.stringify(baseline) === JSON.stringify(example);
  const sampleDoor = () => byId.get('delivery')?.componentIds.find(id => inventory.get(id)?.kind === 'opening');
  const planning = mountWorkSchedulePlan({
    host:q('[data-ws-planning]'),review,isCurrent:current,getRevision:()=>saveRevision,download,onPhase,
    beginImport:()=>++fileEpoch,isImportCurrent:epoch=>epoch===fileEpoch,
    onSelectActivity:selectActivity,
    onChange:()=>{saveRevision++;dirty=true;planningDirty=true;pending=null;q('[data-ws-pending]').hidden=true;},
    onSaved:()=>{dirty=false;planningDirty=false;},
    onDate:at=>{cursor=at;step=events.filter(event=>event.at<=at).length;update();},
    onInstall:(payload,text)=>{
      ready();
      if (dirty) {pending={...payload,message:text};q('[data-ws-pending]').hidden=false;status('The planning replay is ready. Replace the current schedule to open it, or export the current session first.');return;}
      install(payload.baseline,payload.events,false,payload);status(text);
    },
    onRecordQuantity:(data,commit)=>{
      ready();
      const at=plusMinute(events.length && events.at(-1).at>cursor?events.at(-1).at:cursor);
      const event={id:newId(),kind:'observe',at,...data};
      add(event,commit);
      planningDirty=true;
      field('kind').value='review';drawFields();field('observationId').value=event.id;
      field('source').value='';field('reason').value='';q('.ws-events').open=true;
      status('Quantity report recorded. Review its exact quantity descriptor below before accepting it as field evidence.');
    },
  });

  function install(nextBaseline, nextEvents, isSample = false, planState = null) {
    ready();
    fileEpoch++;
    closeCamera?.();
    clearCameraDraft();
    baseline = nextBaseline;
    events = nextEvents;
    byId = new Map(baseline.activities.map(a => [a.id,a]));
    linked = new Map();
    for (const a of baseline.activities) for (const id of a.componentIds) {
      if (!linked.has(id)) linked.set(id, []);
      linked.get(id).push(a);
    }
    step = planState?.eventCount ?? events.length;
    const minDate = baseline.activities.map(a => a.start).sort()[0];
    cursor = planState?.asOf || events.at(-1)?.at || (isSample || sampleMatches() ? exampleTime : minDate + 'T09:00:00.000Z');
    activeId = baseline.activities[0].id;
    const activity = byId.get(activeId);
    componentId = activity.componentIds[0];
    saveRevision++;
    dirty = false;
    planningDirty = false;
    transitionRangeEdited = false;
    pending = null;
    q('[data-ws-pending]').hidden = true;
    root.dataset.ready = 'true';
    q('[data-ws-body]').hidden = false;
    field('kind').value = 'hold';
    field('source').value = '';
    field('reason').value = '';
    q('[data-ws-example]').hidden = !sampleMatches() || !sampleDoor();
    planning.reset(planState);
    update();
    drawFields();
    onSelect(componentId);
    closeCamera = mountSiteCamera({
      host:q('[data-ws-camera]'), baseline, download, isCurrent:current,
      onDraft:prepareCameraDraft, onInvalidateDraft:clearCameraDraft, cameraMode, loadExample:cameraMode && isSample,
    });
  }

  function clearCameraDraft() {
    if (!cameraDraft) return;
    cameraDraft = null;
    field('source').readOnly = false;
    field('source').value = '';
    field('reason').value = '';
  }

  function prepareCameraDraft(kind, receipt) {
    ready();
    const a = byId.get(receipt.activityId);
    const authored = receipt.source.kind === 'authored';
    if (receipt.decision !== 'confirmed' || (kind !== 'hold' && (kind !== 'observe' || authored)) ||
        receipt.sceneBinding !== baseline.binding || !a || a.zone !== receipt.zone.zoneName) {
      throw Error('This sighting cannot be used with the selected schedule activity.');
    }
    const source = (authored ? 'Authored camera review ' : 'Camera review ') + receipt.receiptSha256 +
      ' / frame ' + receipt.frame.image.sha256;
    if (events.some(event=>event.kind === kind && event.source === source)) {
      throw Error('This review already has that event in the schedule journal.');
    }
    clearCameraDraft();
    selectActivity(a.id);
    field('kind').value = kind;
    drawFields();
    if (kind === 'hold') {
      field('targetType').value = 'activity';
      drawTargets();
      field('targetId').value = a.id;
    } else {
      field('activityId').value = a.id;
      field('state').value = 'unknown';
    }
    // Preserve capture time in the reason even when the journal has already advanced.
    const captured = receipt.frame.capturedAtUtc;
    const effective = events.length && events.at(-1).at > captured ? events.at(-1).at : captured;
    field('at').value = inputTime(effective);
    field('source').value = source;
    field('source').readOnly = true;
    field('reason').value = (receipt.reviewer + ' confirmed a sighting at ' + captured + ' in ' + a.zone +
      (authored ? ' in the authored rehearsal.' : '.')).slice(0,512);
    cameraDraft = {activityId:a.id, kind};
    q('.ws-events').open = true;
    field('reason').focus();
  }

  function selectActivity(id, notify = true) {
    const a = byId.get(id);
    if (!a) return;
    if (cameraDraft && cameraDraft.activityId !== id) clearCameraDraft();
    activeId = id;
    if (!a.componentIds.includes(componentId)) componentId = a.componentIds[0];
    drawSelection();
    syncEventSelection();
    if (notify) onSelect(componentId);
  }

  function highestPriority(activities) {
    return activities.reduce((best,activity) =>
      !best || priority.indexOf(byState.get(activity.id).status) < priority.indexOf(byState.get(best.id).status)
        ? activity : best, null);
  }

  function selectComponent(id, notify = false, inspect = false) {
    if (!current() || !baseline || (id !== null && !inventory.has(id))) return;
    componentId = id;
    const matches = linked.get(id) || [];
    if (inspect || !matches.some(a => a.id === activeId)) activeId = highestPriority(matches)?.id ?? null;
    drawSelection();
    syncEventSelection();
    if (cameraDraft && cameraDraft.activityId !== activeId) clearCameraDraft();
    if (notify && id) onSelect(id);
  }

  function syncEventSelection() {
    if (field('activityId') && activeId) {
      selectedValue(field('activityId'),activeId);
      if (field('kind').value === 'reschedule') setRevisionDates();
    }
    if (field('targetType')) drawTargets();
  }

  function drawSelection() {
    for (const node of q('[data-ws-list]').children) node.setAttribute('aria-pressed', String(node.dataset.wsActivity === activeId));
    for (const [id,node] of mapNodes) node.setAttribute('aria-pressed',String(id === componentId));
    if (componentId) {
      q('[data-ws-inventory]').value = componentId;
      q('[data-ws-component-id]').textContent = componentId;
    }
    const a = byId.get(activeId), part = inventory.get(componentId);
    const linkedActivities = linked.get(componentId) || [];
    const componentPicker = a && a.componentIds.length > 1
      ? formLabel('Linked component', `<select data-ws-linked-part>${a.componentIds.map(id=>option(id,inventory.get(id).label)).join('')}</select>`)
      : '';
    const partInfo = part ? `<p class="ws-component-name">Selected component · ${esc(part.label)}</p>` : '';
    const focus = part?.centre ? button('focus','Show in 3D') : '';
    const box = q('[data-ws-inspector]');
    if (!a) {
      box.innerHTML = part ? `${partInfo}<p>No activity on the imported schedule links to this component.</p>${focus}`
        : '<p>Select an activity or a work area to inspect its schedule.</p>';
      return;
    }
    const row = byState.get(a.id);
    const causes = (row.causeEventIds || []).map(id => events.find(ev=>ev.id===id)).filter(Boolean);
    const obs = row.observation, decision = row.review;
    box.innerHTML = `<div class="ws-inspector-top"><div><p class="ws-small">${esc(a.zone)}</p><h4>${esc(a.name)}</h4>${partInfo}</div>${focus}</div>
      <div class="ws-reasons"><div>${badge(row.status)}<strong>Scenario</strong><p>${esc(row.reason)}</p>
      ${causes.map(ev=>`<p class="ws-evidence">${esc(eventNames[ev.kind])} · ${esc(ev.source)} · ${esc(ev.reason)}</p>`).join('')}</div>
      <div>${badge(row.observedStatus)}<strong>Reviewed field status</strong><p>${obs ? esc(`Reported ${obs.state} · ${obs.source} · ${obs.reason}`) : 'No field report at this time.'}</p>
      ${obs ? `<p class="ws-evidence">${decision ? esc(`${title(decision.decision)} · ${decision.source} · ${decision.reason}`) : 'Awaiting a review decision.'}</p>` : ''}</div></div>
      <dl class="ws-details"><div><dt>Crew</dt><dd>${esc(a.crew || 'Unassigned')}</dd></div><div><dt>Equipment</dt><dd>${esc(a.equipment || 'Unassigned')}</dd></div>
      <div><dt>Baseline dates</dt><dd>${esc(a.start)} to ${esc(a.finish)}</dd></div><div><dt>Current plan</dt><dd>${esc(row.currentStart)} to ${esc(row.currentFinish)}</dd></div>
      <div><dt>Predecessors</dt><dd>${esc(a.predecessors.map(id=>byId.get(id).name).join(', ') || 'None')}</dd></div><div><dt>Activity ID</dt><dd>${esc(a.id)}</dd></div></dl>
      ${componentPicker}${linkedActivities.length > 1 ? `<div class="ws-related"><span>At this component</span>${linkedActivities.map(item=>`<button type="button" data-ws-related="${esc(item.id)}" aria-pressed="${item.id===activeId}">${esc(item.name)}</button>`).join('')}</div>` : ''}`;
    if (q('[data-ws-linked-part]')) q('[data-ws-linked-part]').value = componentId;
  }

  function drawMap() {
    const statuses = new Map();
    for (const [id,activities] of linked) {
      const strongest = byState.get(highestPriority(activities).id);
      const label = activities.map(a => a.name + ' · ' + byState.get(a.id).status).join(', ');
      statuses.set(id,{status:strongest.status,label,reason:strongest.reason});
    }
    for (const [id,node] of mapNodes) {
      const entry = statuses.get(id), part = inventory.get(id);
      node.dataset.status = entry?.status || 'unassigned';
      const name = part.label + (entry ? ' · ' + entry.label : '');
      node.setAttribute('aria-label',name);
      node.querySelector('title').textContent = name;
      node.querySelector('text').textContent = entry ? symbols[entry.status] : '';
    }
    onStatuses(statuses);
  }

  function drawResources() {
    const groups = [];
    for (const type of ['crew','equipment']) {
      const grouped = new Map();
      for (const activity of baseline.activities) {
        const name = activity[type];
        if (!name) continue;
        if (!grouped.has(name)) grouped.set(name, []);
        grouped.get(name).push(activity);
      }
      for (const [name,activities] of grouped) {
        const links = activities.map(a=>`<button type="button" data-ws-related="${esc(a.id)}">${esc(a.name)} ${badge(byState.get(a.id).status)}</button>`).join('');
        groups.push(`<div><strong>${esc(name)}</strong><small>${title(type)}</small><div>${links}</div></div>`);
      }
    }
    q('[data-ws-resources]').innerHTML = groups.join('') || '<p>No crews or equipment assigned in this schedule.</p>';
  }

  function sampleHold() {
    const door = sampleDoor(), released = new Set(events.filter(ev=>ev.kind==='release').map(ev=>ev.holdId));
    return events.findLast(ev=>ev.kind==='hold' && ev.targetType==='component' && ev.targetId===door &&
      ev.source==='Authored doorway rehearsal' && !released.has(ev.id));
  }

  function update() {
    const visible = events.slice(0,step);
    rows = evaluateSchedule(baseline,visible,cursor);
    byState = new Map(rows.map(row=>[row.id,row]));
    q('[data-ws-input="cursor"]').value = inputTime(cursor);
    q('[data-ws-position]').textContent = `${step} / ${events.length}`;
    action('previous').disabled = step === 0;
    action('next').disabled = step === events.length;
    const atLatest = step === events.length && (!events.length || cursor >= events.at(-1).at);
    const hold = sampleHold();
    action('close-doorway').disabled = !atLatest || !!hold;
    action('release-doorway').disabled = !atLatest || !hold;
    field('at').value = inputTime(plusMinute(atLatest ? cursor : events.at(-1).at));
    if (!transitionRangeEdited) {
      const starts = baseline.activities.map(a => a.start);
      const finishes = baseline.activities.map(a => a.finish);
      let latestEvent = '';
      for (const event of events) {
        starts.push(event.at.slice(0,10));
        latestEvent = event.at.slice(0,10);
        if (event.kind === 'reschedule') { starts.push(event.start); finishes.push(event.finish); }
      }
      field('from').value = starts.sort()[0];
      const lastFinish = finishes.sort().at(-1);
      const nextDay = shiftTime(lastFinish + 'T00:00:00.000Z',86400000).slice(0,10);
      field('through').value = latestEvent > nextDay ? latestEvent : nextDay;
    }
    q('[data-ws-list]').innerHTML = baseline.activities.map(a => {
      const row = byState.get(a.id);
      return `<button type="button" data-ws-activity="${esc(a.id)}" data-status="${esc(row.status)}" data-observed="${esc(row.observedStatus)}"><span>${esc(a.name)}</span>${badge(row.status)}<small>${esc(a.crew || a.id)} · ${esc(a.zone)}</small></button>`;
    }).join('');
    q('[data-ws-event-count]').textContent = `(${events.length})`;
    q('[data-ws-log]').innerHTML = events.length ? events.map((ev,index) =>
      `<li><button type="button" data-ws-step="${index+1}" aria-pressed="${index+1===step}">${esc(displayTime(ev.at))} · ${esc(eventNames[ev.kind])}</button><span>${esc(ev.source)} · ${esc(ev.reason)}</span></li>`).join('') : '<li>No events recorded.</li>';
    drawMap();
    if (q('.ws-resources').open) drawResources();
    drawSelection();
    planning.update({baseline,events,asOf:cursor,step});
  }

  function moveStep(next) {
    if (next < 0 || next > events.length) return;
    step = next;
    if (step) cursor = events[step-1].at;
    else if (events.length) cursor = shiftTime(events[0].at,-1);
    update();
  }

  function add(event, beforeCommit) {
    const nextEvents = appendScheduleEvent(baseline, events, event);
    beforeCommit?.(event,nextEvents);
    events = nextEvents;
    clearCameraDraft();
    cursor = events.at(-1).at;
    step = events.length;
    saveRevision++;
    dirty = true;
    pending = null;
    q('[data-ws-pending]').hidden = true;
    update();
    drawFields();
    status(`${eventNames[event.kind]} recorded. Showing step ${step}.`);
  }

  function targetOptions(type) {
    if (type === 'activity') return baseline.activities.map(a=>option(a.id,a.name)).join('');
    if (type === 'component') return [...linked.keys()].map(id=>option(id,inventory.get(id).label + ' · ' + inventory.get(id).sourceName)).join('');
    return [...new Set(baseline.activities.map(a=>a[type]).filter(Boolean))].map(name=>option(name,name)).join('');
  }

  function drawTargets() {
    const type = field('targetType').value, select = field('targetId');
    select.innerHTML = targetOptions(type);
    const a = byId.get(activeId);
    selectedValue(select, type==='component' ? componentId : type==='activity' ? activeId : a?.[type]);
    action('record').disabled = !select.options.length;
  }

  function drawFields() {
    if (!baseline) return;
    const kind = field('kind').value, group = q('[data-ws-fields]');
    action('record').disabled = false;
    const activities = formLabel('Activity',fieldSelect('activityId',targetOptions('activity')));
    if (kind === 'hold') {
      group.innerHTML = formLabel('Hold applies to',fieldSelect('targetType',[['component','Component'],['activity','Activity'],['zone','Work area'],['crew','Crew'],['equipment','Equipment']].map(([v,l])=>option(v,l)).join(''))) +
        formLabel('Target',fieldSelect('targetId',''));
      drawTargets();
    } else if (kind === 'release' || kind === 'review') {
      const release = kind === 'release';
      const closed = new Set(events.filter(ev=>ev.kind==='release').map(ev=>ev.holdId));
      const choices = events.filter(ev=>release ? ev.kind==='hold' && !closed.has(ev.id) : ev.kind==='observe');
      group.innerHTML = formLabel(release ? 'Active hold' : 'Field report',fieldSelect(release?'holdId':'observationId',choices.map(ev=>option(ev.id,`${displayTime(ev.at)} · ${ev.source} · ${ev.reason}`)).join(''))) +
        (release ? '' : formLabel('Decision',fieldSelect('decision',option('accepted','Accept') + option('rejected','Reject'))));
      if (!choices.length) {
        action('record').disabled = true;
        group.append(typed('p',release?'Record a hold before releasing it.':'Record a field report before reviewing it.'));
      }
    } else {
      group.innerHTML = activities;
      selectedValue(field('activityId'),activeId);
      if (kind === 'observe') group.insertAdjacentHTML('beforeend',formLabel('Reported state',fieldSelect('state',['unknown','working','waiting','blocked','complete'].map(state=>option(state,title(state))).join(''))));
      if (kind === 'reschedule') {
        group.insertAdjacentHTML('beforeend',formLabel('Revised start',fieldInput('start','date','required')) + formLabel('Revised finish',fieldInput('finish','date','required')));
        setRevisionDates();
      }
    }
  }
  function setRevisionDates() {
    const a = byState.get(field('activityId').value);
    field('start').value = a.currentStart;
    field('finish').value = a.currentFinish;
  }

  function record(event) {
    event.preventDefault();
    try {
      ready();
      const {at,...data} = Object.fromEntries(new FormData(event.target));
      if (cameraDraft && (data.kind !== cameraDraft.kind ||
          (data.kind === 'hold' ? data.targetType !== 'activity' || data.targetId !== cameraDraft.activityId
            : data.activityId !== cameraDraft.activityId))) throw Error('Review the sighting again after changing the activity.');
      add({id:newId(),...data,at:utc(at)});
      field('reason').value = '';
    } catch(error) { status(error.message,true); }
  }

  function template() {
    const id = q('[data-ws-inventory]').value;
    const other = review.parts.find(p=>p.componentId!==id && !p.floor);
    const now = new Date().toISOString();
    const today = now.slice(0,10), tomorrow = shiftTime(now,86400000).slice(0,10);
    const lines = [SCHEDULE_HEADER,
      `inspect,Inspect selected area,${today},${today},,Inspection crew,,Area A,${id}`,
      `review,Review inspection,${tomorrow},${tomorrow},inspect,Reviewer,,Area A,${id}`];
    if (other) lines.push(`inventory,Check a second area,${today},${tomorrow},,Inventory crew,,Area B,${other.componentId}`);
    download('work-schedule-template.csv', lines.join('\r\n') + '\r\n', 'text/csv;charset=utf-8');
  }

  async function click(event) {
    const node = event.target.closest('button,[data-ws-part]');
    if (!node || !root.contains(node)) return;
    try {
      ready();
      if (node.dataset.wsActivity) { selectActivity(node.dataset.wsActivity); return; }
      if (node.dataset.wsRelated) { selectActivity(node.dataset.wsRelated); return; }
      if (node.dataset.wsPart) { selectComponent(node.dataset.wsPart,true,true); return; }
      if (node.dataset.wsStep) { moveStep(Number(node.dataset.wsStep)); return; }
      const key = node.dataset.wsAction;
      if (key === 'cancel-replace') {
        pending = null;
        q('[data-ws-pending]').hidden = true;
        status('Current schedule kept.');
      } else if (key === 'replace' && pending) {
        const payload = pending;
        install(payload.baseline,payload.events,false,payload.plan ? payload : null);
        status(payload.message || 'Replacement schedule opened.');
      } else if (key === 'template') template();
      else if (key === 'inventory') {
        const lines = review.parts.map(p => [p.componentId,p.label,p.sourceName,p.kind].map(spreadsheetCell).join(','));
        download('work-schedule-components.csv','componentId,label,sourceName,kind\r\n' + lines.join('\r\n') + '\r\n','text/csv;charset=utf-8');
      }
      else if (key === 'focus') onFocus(componentId);
      else if (key === 'previous') moveStep(step-1);
      else if (key === 'next') moveStep(step+1);
      else if (key === 'close-doorway' || key === 'release-doorway') {
        if (!sampleMatches() || !sampleDoor() || step !== events.length) return;
        const props = key === 'close-doorway'
          ? {kind:'hold',targetType:'component',targetId:sampleDoor(),reason:'The delivery doorway is closed in this simulation.'}
          : {kind:'release',holdId:sampleHold()?.id,reason:'The delivery doorway has reopened in this simulation.'};
        add({id:newId(),at:plusMinute(cursor),source:'Authored doorway rehearsal',...props});
      } else if (key === 'transitions') {
        const revision = saveRevision;
        const data = await exportScheduleTransitions(baseline,events,field('from').value,field('through').value);
        if (!current() || revision !== saveRevision) return;
        download('work-schedule-transitions.json',JSON.stringify(data),'application/json');
        status('Status transitions exported for the selected dates.');
      } else if (key === 'export') {
        const revision = saveRevision;
        const payload = await exportScheduleReplay(baseline,events);
        if (!current() || revision !== saveRevision) return;
        download('work-schedule-replay.json',JSON.stringify(payload),'application/json');
        dirty = planningDirty;
        status('Replay exported with its baseline, event history and scene binding.');
      }
    } catch(error) { status(error.message,true); }
  }

  async function loadFile(input) {
    const file = input.files?.[0];
    if (!file) return;
    const epoch = ++fileEpoch, revision = saveRevision;
    pending = null;
    q('[data-ws-pending]').hidden = true;
    input.value = '';
    try {
      ready();
      const csv = input.dataset.wsInput === 'csv';
      if (file.size > (csv ? MAX_SCHEDULE_BYTES : MAX_REPLAY_BYTES)) throw Error(csv ? 'CSV exceeds 1 MiB.' : 'Replay exceeds 4 MiB.');
      const text = new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
      const result = csv ? {baseline:parseScheduleCsv(text,review.binding,review.parts),events:[]}
        : await importScheduleReplay(JSON.parse(text),review.binding,review.parts);
      if (!current() || fileEpoch !== epoch || saveRevision !== revision) return;
      if (dirty) {
        pending = result;
        q('[data-ws-pending]').hidden = false;
        status('The incoming file is ready. Export any changes you want to keep before replacing this session.');
        return;
      }
      install(result.baseline,result.events);
      status(`${result.baseline.activities.length} activities opened from ${file.name}.`);
    } catch(error) { if (current() && fileEpoch === epoch) status(`File refused. ${error.message}`,true); }
  }

  listen(root,'click',click);
  listen(q('.ws-resources'),'toggle',()=>{ if (baseline && q('.ws-resources').open && current()) drawResources(); });
  listen(q('[data-ws-form]'),'submit',record);
  listen(root,'keydown',event=>{
    if ([' ','Enter'].includes(event.key) && event.target.hasAttribute('data-ws-part')) {
      event.preventDefault();
      selectComponent(event.target.dataset.wsPart,true,true);
    }
  });
  listen(root,'change',event=>{
    const target = event.target;
    try {
      ready();
      if (cameraDraft && ['kind','targetType','targetId','activityId'].includes(target.dataset.wsField)) clearCameraDraft();
      if (target.matches('[data-ws-inventory]')) q('[data-ws-component-id]').textContent = target.value;
      else if (target.matches('[data-ws-input="csv"],[data-ws-input="replay"]')) void loadFile(target);
      else if (target === field('from') || target === field('through')) transitionRangeEdited = true;
      else if (target.matches('[data-ws-linked-part]')) selectComponent(target.value,true);
      else if (target === field('kind')) drawFields();
      else if (target === field('targetType')) drawTargets();
      else if (target === field('activityId') && field('kind').value === 'reschedule') setRevisionDates();
      else if (target.dataset.wsInput === 'cursor') {
        const at = utc(target.value);
        step = events.filter(ev=>ev.at<=at).length;
        cursor = at;
        update();
      }
    } catch(error) { status(error.message,true); }
  });

  if (exampleCsv) {
    try {
      example = parseScheduleCsv(exampleCsv,review.binding,review.parts);
      install(example,[],true);
      status('Authored rehearsal loaded. Field status starts unknown.');
    } catch(error) { status(`Example unavailable. ${error.message}`,true); }
  }

  return {
    select: id=>selectComponent(id),
    inspect: id=>selectComponent(id,false,true),
    clearPhase:()=>planning.clearPhase(),
    dispose() { fileEpoch++; closeCamera?.(); planning.dispose(); stop.abort(); root.remove(); },
  };
}
