import {isScheduleDate} from './work-schedule.mjs';
import {createDefaultPlan, validatePlan, evaluatePlan, comparePlanScenarios, exportPlanReplay, importPlanReplay, quantityObservationReason} from './work-schedule-plan.mjs';
import {hasConstructionPlanExample, makeConstructionPlanExample} from './work-schedule-plan-example.mjs';

const ROLES = {'construction-output':'Construction output','demolition-input':'Demolition input',context:'Context',access:'Access','inspection-target':'Inspection target'};
const UNITS = {count:'count',length:'m',area:'m2',volume:'m3',mass:'kg',time:'h'};
const DAY = 86400000;
const esc = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const opt = (value,label) => `<option value="${esc(value)}">${esc(label)}</option>`;
const label = (text,control) => `<label>${text}${control}</label>`;
const input = (key,type='text',extra='') => `<input data-wsp-field="${key}" name="${key}" type="${type}" ${extra}>`;
const select = (key,choices='') => `<select data-wsp-field="${key}" name="${key}">${choices}</select>`;
const button = (action,text,extra='') => `<button type="button" data-wsp-action="${action}" ${extra}>${text}</button>`;
const source = key => label('Declaration or evidence reference',input(key,'text','maxlength="256" required placeholder="Document, person, or authored example reference"'));
const submit = text => `<button type="submit">${text}</button>`;
const num = value => value === null || value === undefined ? 'Unknown' : Number(value).toLocaleString(undefined,{maximumFractionDigits:4});
const day = value => Date.parse(value.slice(0,10)+'T00:00:00.000Z') / DAY;
const isoDay = value => new Date(value * DAY).toISOString().slice(0,10);
const range = (start,finish) => start && finish ? start === finish ? start : `${start} → ${finish}` : 'Unresolved';
const table = (heads,rows,empty='No entries yet.') => rows.length ? `<div class="wsp-scroll" tabindex="0"><table><thead><tr>${heads.map(h=>`<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>` : `<p class="ws-note">${empty}</p>`;
const requiredNumber = (value,name) => {
  if (value.trim() === '' || !Number.isFinite(Number(value))) throw Error(`Enter a finite number for ${name}.`);
  return Number(value);
};

/** All editing stays in a source-bound planning sidecar. The scene is never mutated. */
export function mountWorkSchedulePlan({host,review,isCurrent,getRevision,beginImport,isImportCurrent,onInstall,onChange,onSaved,onDate,onSelectActivity,onPhase,onRecordQuantity,download}) {
  const root = document.createElement('section');
  root.className = 'work-schedule-plan';
  root.dataset.workSchedulePlan = '';
  root.dataset.ready = 'false';
  root.setAttribute('aria-label','4D construction plan');
  host.append(root);
  const q = selector => root.querySelector(selector);
  const f = name => q(`[data-wsp-field="${name}"]`);
  const a = name => q(`[data-wsp-action="${name}"]`);
  const stop = new AbortController();
  const listen = (target,type,callback) => target.addEventListener(type,callback,{signal:stop.signal});
  const current = () => !stop.signal.aborted && isCurrent();
  const ready = () => { if (!current()) throw Error('Open the matching compiled model before using this plan.'); };
  const parts = new Map(review.parts.map(part=>[part.componentId,part]));
  let baseline=null,events=[],eventCount=0,asOf=null,plan=null,result=null,scenarioId='baseline',generation=0,phaseEnabled=false,restore=null;
  let activities=new Map();
  const args = () => ({baseline,events,eventCount,plan,asOf,scenarioId});
  const selectedScenario = () => plan.scenarios.find(item=>item.id===scenarioId);
  const activityName = id => activities.get(id)?.name || id;
  const componentName = id => parts.get(id)?.label || id;
  const resourceName = id => plan.resources.find(item=>item.id===id)?.name || id;

  root.innerHTML = `<header class="wsp-heading"><div><p class="wsp-eyebrow">PLANNING · QUANTITIES · ALTERNATIVES</p><h4>4D construction plan</h4><p>Connect explicit construction roles to an earliest-date forecast. Compare resource limits and keep accepted field quantities separate.</p></div><span class="wsp-tag" data-wsp-origin>PLANNER DECLARATIONS</span></header>
    <div class="ws-files wsp-files"><label>Open planning replay<input type="file" data-wsp-input="replay" accept=".json,application/json"></label>${button('export','Save planning replay', 'disabled')}${button('example','Try authored fit-out plan',hasConstructionPlanExample(review.binding)?'':'hidden')}</div>
    <p class="ws-message" data-wsp-message role="status" aria-live="polite">Import a planner CSV above, or open a saved planning replay. Links begin as context until you assign a construction role.</p>
    <div data-wsp-body hidden>
      <div class="wsp-view-controls">${label('Forecast alternative',select('scenario',opt('baseline','Baseline forecast')))}${label('Phase date (UTC)',input('date','date','required'))}<label class="wsp-check"><input type="checkbox" data-wsp-field="phase"> Show planned phases in 3D</label></div>
      <label class="wsp-date-slider">Move through the plan<input type="range" data-wsp-field="date-slider" step="1" aria-label="Construction phase day"></label>
      <p class="ws-note" data-wsp-phase-note>All model components are visible. Turn on the phase view to apply declared lifecycle roles.</p>
      <div class="wsp-metrics" data-wsp-metrics></div>
      <section class="wsp-timeline"><h4>Earliest calendar-day forecast</h4><p class="ws-note">Original planner dates stay frozen. Dependencies set the computed earliest dates; use a scenario's “Not before” date for an intentional release constraint. Critical and float refer to dependency CPM; resource delay is separate.</p><div data-wsp-gantt></div></section>
      <details class="wsp-section" data-wsp-section="roles"><summary>Component roles and planned phases</summary><p>Only construction outputs appear as work begins; demolition inputs disappear after their planned finish. Context, access and inspection targets remain present. Unresolved work stays visible as unknown.</p>
        <form data-wsp-form="role"><div class="ws-grid">${label('Activity',select('role-activity'))}${label('Linked component',select('role-component'))}${label('Component role',select('role',Object.entries(ROLES).map(([v,t])=>opt(v,t)).join('')))}${source('role-source')}</div>${submit('Save component role')}</form><div data-wsp-roles></div>
      </details>
      <details class="wsp-section" data-wsp-section="resources"><summary>Resources and capacity</summary><p>Declare concurrent units and per-activity demand. Unassigned activities have unknown resource coverage. Zero capacity means unavailable. Leveling uses a deterministic bounded sequence; it does not find a guaranteed optimum.</p>
        <label class="wsp-check"><input type="checkbox" data-wsp-field="level"> Level resources in the baseline forecast</label><div data-wsp-resource-summary></div>
        <form data-wsp-form="resource"><h5>Resource declaration</h5><div class="ws-grid">${label('Edit resource',select('resource-picker',opt('','New resource')))}${label('Resource ID',input('resource-id','text','maxlength="64" required pattern="[A-Za-z0-9][A-Za-z0-9_.-]*" placeholder="fitout-crew"'))}${label('Name',input('resource-name','text','maxlength="256" required'))}${label('Unit',input('resource-unit','text','maxlength="64" required placeholder="people or machines"'))}${label('Concurrent capacity',input('resource-capacity','number','min="0" step="any" required'))}${source('resource-source')}</div>${submit('Save resource')} ${button('remove-resource','Remove selected resource')}</form>
        <form data-wsp-form="assignment"><h5>Activity demand</h5><div class="ws-grid">${label('Activity',select('assignment-activity'))}${label('Resource',select('assignment-resource'))}${label('Concurrent units needed',input('assignment-units','number','min="0" step="any" required'))}${source('assignment-source')}</div>${submit('Save activity demand')}</form><div data-wsp-assignments></div>
      </details>
      <details class="wsp-section" data-wsp-section="quantities"><summary>Quantities and declared rates</summary><p>Quantities need a construction or demolition owner. Enter their basis and reference explicitly. Compatible units and lifecycle roles stay in separate totals; currencies are never converted.</p>
        <form data-wsp-form="quantity"><div class="ws-grid">${label('Edit quantity',select('quantity-picker',opt('','New quantity')))}${label('Quantity ID',input('quantity-id','text','maxlength="64" required pattern="[A-Za-z0-9][A-Za-z0-9_.-]*" placeholder="plinth-count"'))}${label('Owning activity',select('quantity-activity'))}${label('Lifecycle component',select('quantity-component'))}${label('Quantity kind',select('quantity-kind',Object.keys(UNITS).map(kind=>opt(kind,`${kind} (${UNITS[kind]})`)).join('')))}${label('Declared amount',input('quantity-amount','number','min="0" step="any" required'))}${label('Basis',select('quantity-basis',['declared','authored','measured','derived'].map(x=>opt(x,x)).join('')))}${source('quantity-source')}${label('Optional rate per unit',input('quantity-rate','number','min="0" step="any" placeholder="Leave blank if unknown"'))}${label('Rate currency',input('quantity-currency','text','maxlength="3" pattern="[A-Z]{3}" placeholder="CAD"'))}${label('Rate reference',input('quantity-rate-source','text','maxlength="256" placeholder="Required only when a rate is entered"'))}</div>${submit('Save quantity')} ${button('remove-quantity','Remove selected quantity')}</form>
        <div data-wsp-quantity-items></div><h5>Quantity totals</h5><p class="ws-note">Planned is a linear allocation over elapsed forecast time, including fractional count items; it is not observed work. Simulated requires a completion event. Accepted field amounts require a report of that exact quantity and an accepted review; missing evidence stays unknown.</p><div data-wsp-quantity-totals></div><h5>Value at declared rates</h5><div data-wsp-values></div>
      </details>
      <details class="wsp-section" data-wsp-section="field"><summary>Accepted field quantities</summary><p>Record an exact quantity report here, then accept or reject that report in the schedule journal below. A generic activity note cannot approve a new number. Dates, photographs, simulated completions and sample plans do not create accepted quantities.</p>
        <form data-wsp-form="field"><div class="ws-grid">${label('Quantity',select('field-quantity'))}${label('Observed amount in the quantity unit',input('field-amount','number','min="0" step="any" required'))}${label('Reported activity state',select('field-state',['unknown','working','waiting','blocked','complete'].map(state=>opt(state,state)).join('')))}${source('field-source')}</div><p class="ws-note" data-wsp-field-note></p>${submit('Record quantity report')}</form><p class="ws-note">To change a quantity's identity, unit, or total, remove its old quantity link here first. The original reports and reviews remain in the journal. Record and review a new exact amount for the revised declaration.</p><div data-wsp-field-links></div>
      </details>
      <details class="wsp-section" data-wsp-section="scenarios"><summary>Named what-if alternatives</summary><p>Alternatives change durations, earliest releases and capacities. The frozen planner baseline and accepted field journal remain shared.</p>
        <form data-wsp-form="scenario"><div class="ws-grid">${label('Alternative name',input('scenario-name','text','maxlength="256" required'))}${source('scenario-source')}</div>${submit('Save alternative name')} ${button('new-scenario','Create named alternative')} ${button('remove-scenario','Remove selected alternative')}</form>
        <div data-wsp-scenario-edit hidden><label class="wsp-check"><input type="checkbox" data-wsp-field="scenario-level"> Level declared resources in this alternative</label>
          <form data-wsp-form="change"><h5>Duration and release constraint</h5><div class="ws-grid">${label('Activity',select('change-activity'))}${label('Duration in calendar days',input('change-duration','number','min="1" step="1" placeholder="Keep current duration"'))}${label('Not before (UTC)',input('change-date','date'))}</div>${submit('Save task alternative')}</form><div data-wsp-changes></div>
          <form data-wsp-form="capacity"><h5>Capacity alternative</h5><div class="ws-grid">${label('Resource',select('capacity-resource'))}${label('Concurrent capacity',input('capacity-value','number','min="0" step="any" required'))}</div>${submit('Save capacity alternative')}</form><div data-wsp-capacities></div>
          <form data-wsp-form="release"><h5>Assumed hold release</h5><div class="ws-grid">${label('Visible hold',select('release-hold'))}${label('Assume released on (UTC)',input('release-date','date','required'))}</div>${submit('Save assumed release')}</form><div data-wsp-releases></div>
        </div><h5>Compare alternatives</h5><div data-wsp-comparison></div>
      </details>
      <details class="wsp-section" data-wsp-section="assumptions"><summary>Forecast assumptions and unresolved inputs</summary><div data-wsp-assumptions></div></details>
      <p class="wsp-boundary">This is a local planning model using declared calendar-day work and resource limits. The source geometry and stable IDs stay unchanged. A forecast or an authored example does not verify completed work, safety, survey accuracy, or final cost.</p>
    </div>`;

  function message(text,error=false) {
    if (!current()) return;
    q('[data-wsp-message]').textContent=text;
    q('[data-wsp-message]').classList.toggle('error',error);
  }
  function clearPhase() {
    phaseEnabled=false;
    f('phase').checked=false;
    root.dataset.phase='off';root.dataset.hiddenComponents='0';
    q('[data-wsp-phase-note]').textContent='Phase view off. All model components are available to the existing view controls.';
    onPhase(null);
  }
  function refuse(error) {
    clearPhase();
    if (!result && baseline) {
      root.dataset.ready='false';root.dataset.resolved='false';
      a('export').disabled=true;f('phase').disabled=true;
      f('date').value=asOf?.slice(0,10)||'';
      q('[data-wsp-metrics]').innerHTML='<p>Forecast unavailable for these inputs. Correct the journal, date, or alternative to recompute.</p>';
      for (const key of ['gantt','roles','resource-summary','quantity-items','quantity-totals','values','comparison','assumptions']) q(`[data-wsp-${key}]`).replaceChildren();
      q('[data-wsp-phase-note]').textContent='Phase view cleared because the forecast could not be recomputed. All source model components are available.';
    }
    message(error.message || String(error),true);
  }
  function fillOptions(field,choices,fallback='') {
    const node=f(field),previous=node.value;
    node.innerHTML=choices;
    node.value=[...node.options].some(item=>item.value===previous) ? previous : fallback;
    if (node.selectedIndex < 0 && node.options.length) node.selectedIndex=0;
  }
  function showPhase() {
    f('phase').checked=phaseEnabled;
    const hidden=new Set();
    if (phaseEnabled) for (const phase of result.phases) {
      if ((phase.role==='construction-output' && phase.plannedPhase==='scheduled') ||
          (phase.role==='demolition-input' && phase.plannedPhase==='complete')) hidden.add(phase.componentId);
    }
    const visibleIds=review.parts.map(part=>part.componentId).filter(id=>!hidden.has(id));
    root.dataset.phase=phaseEnabled?'planned':'off';
    root.dataset.hiddenComponents=String(hidden.size);
    q('[data-wsp-phase-note]').textContent=phaseEnabled
      ? `Planned phase view · ${asOf.slice(0,10)} · ${result.scenarioName}. ${hidden.size} lifecycle component(s) hidden. Context, access and inspection links do not hide geometry. Source points remain unchanged context.`
      : 'Phase view off. All model components are available to the existing view controls.';
    onPhase(phaseEnabled ? {visibleIds,date:asOf.slice(0,10),scenarioName:result.scenarioName,hiddenCount:hidden.size} : null);
  }
  function renderGantt() {
    const values=result.rows.flatMap(row=>[row.start,row.finish]).filter(Boolean);
    const start=values.length?Math.min(...values.map(day)):Math.min(...baseline.activities.map(item=>day(item.start)));
    const finish=values.length?Math.max(...values.map(day)):Math.max(...baseline.activities.map(item=>day(item.finish)));
    const span=Math.max(1,finish-start+1),at=day(asOf);
    f('date-slider').min=Math.min(start-1,at);
    f('date-slider').max=Math.max(finish+1,at);
    f('date-slider').value=at;
    const rows=result.rows.map(row=>{
      const original=activities.get(row.id || row.activityId),id=original.id;
      const left=row.start?100*(day(row.start)-start)/span:0;
      const width=row.start?100*(day(row.finish)-day(row.start)+1)/span:0;
      const bar=row.start?`<span class="wsp-bar" data-critical="${row.critical}" style="left:${left}%;width:${width}%"></span>`:'<span class="wsp-unresolved">Unresolved</span>';
      return `<tr data-wsp-task="${esc(id)}" data-critical="${row.critical}" data-start="${esc(row.start)}" data-finish="${esc(row.finish)}"><th scope="row"><button type="button" data-wsp-select="${esc(id)}">${esc(original.name)}</button><small>${esc(original.predecessors.length?'After '+original.predecessors.map(activityName).join(', '):'No predecessor')}</small></th><td>${esc(range(original.start,original.finish))}</td><td><div class="wsp-track" role="img" aria-label="${esc(range(row.start,row.finish)+(row.critical?' · Critical dependency path':''))}">${bar}${at>=start&&at<=finish+1?`<i class="wsp-date-line" style="left:${100*(at-start)/span}%"></i>`:''}</div><small>${esc(range(row.start,row.finish))}</small><small>${row.critical?'Critical · ':''}CPM float ${num(row.totalFloat)} d · resource delay ${num(row.resourceDelayDays)} d</small>${row.blockers?.length?`<small class="wsp-warning">${esc(row.blockers.map(item=>item.reason).join(' · '))}</small>`:''}</td><td><span>Scenario: ${esc(row.scenarioStatus)}</span><small>Accepted field: ${esc(row.observedStatus)}</small></td></tr>`;
    });
    q('[data-wsp-gantt]').innerHTML=table(['Activity / predecessors','Original planner dates',`Computed forecast · ${esc(isoDay(start))} to ${esc(isoDay(finish))}`,'Evidence accounts'],rows);
    q('[data-wsp-gantt] table')?.classList.add('wsp-gantt');
  }
  function renderRoles() {
    q('[data-wsp-roles]').innerHTML=table(['Activity / component','Explicit role','Planned phase','Accepted field'],result.phases.map(phase=>`<tr data-wsp-phase-component="${esc(phase.componentId)}" data-wsp-phase-role="${esc(phase.role)}" data-planned-phase="${esc(phase.plannedPhase)}"><th scope="row">${esc(activityName(phase.activityId))}<small>${esc(componentName(phase.componentId))}</small></th><td>${esc(ROLES[phase.role])}</td><td>${['construction-output','demolition-input'].includes(phase.role)?esc(phase.plannedPhase):'Retained · activity '+esc(phase.plannedPhase)}</td><td>${esc(phase.observedStatus)}</td></tr>`));
  }
  function renderResources() {
    f('level').checked=plan.resourceMode==='level';
    const coverage=result.resources.coverage;
    const cards=`<p>${coverage.assignedActivities} / ${coverage.totalActivities} activities have a declared resource demand. ${result.resources.completeCoverage?'Coverage is declared; other required resources may still be missing.':'Unassigned resource demand remains unknown.'}</p>`;
    const rows=plan.resources.map(resource=>{
      const override=selectedScenario()?.capacities.find(item=>item.resourceId===resource.id);
      return `<tr><th scope="row">${esc(resource.name)}<small>${esc(resource.id)}</small></th><td>${num(override?.capacity??resource.capacity)} ${esc(resource.unit)}</td><td>${esc(resource.source)}</td></tr>`;
    });
    const conflicts=result.resources.conflicts.map(conflict=>`<li>${esc(resourceName(conflict.resourceId))}: ${esc(conflict.reason || range(conflict.start || conflict.date,conflict.finish || conflict.date))}${conflict.demand!==undefined?` · demand ${num(conflict.demand)}`:''}${conflict.capacity!==undefined?` / capacity ${num(conflict.capacity)}`:''}${conflict.activityIds?` · ${esc(conflict.activityIds.map(activityName).join(', '))}`:''}</li>`).join('');
    q('[data-wsp-resource-summary]').innerHTML=cards+table(['Resource','Effective concurrent capacity','Declaration'],rows,'No numeric capacities declared.')+`<p data-wsp-conflict-count>${result.resources.conflicts.length} declared resource conflict(s)</p>`+(conflicts?`<ul class="wsp-warning">${conflicts}</ul>`:'');
    q('[data-wsp-assignments]').innerHTML=table(['Activity','Resource / demand','Reference','Edit'],plan.assignments.map(item=>`<tr><th scope="row">${esc(activityName(item.activityId))}</th><td>${esc(resourceName(item.resourceId))} · ${num(item.units)}</td><td>${esc(item.source)}</td><td>${button('remove-assignment','Remove',`data-activity="${esc(item.activityId)}" data-resource="${esc(item.resourceId)}"`)}</td></tr>`),'No activity demands declared.');
  }
  function renderQuantities() {
    q('[data-wsp-quantity-items]').innerHTML=table(['Quantity / owner','Declared amount / basis','Source','Accepted field'],result.quantities.rows.map(item=>`<tr data-wsp-quantity="${esc(item.id)}"><th scope="row">${esc(item.id)}<small>${esc(activityName(item.activityId))} · ${esc(componentName(item.componentId))}</small></th><td>${num(item.amount)} ${esc(item.unit)}<small>${esc(item.basis)} · ${esc(ROLES[item.role])}</small></td><td>${esc(item.source)}</td><td data-wsp-field-value="${esc(item.id)}">${num(item.fieldAmount)}${item.fieldAmount===null?'':' '+esc(item.unit)}</td></tr>`));
    q('[data-wsp-quantity-totals]').innerHTML=table(['Role / kind / unit','Total declared','Planned at date','Simulated completed','Accepted field'],result.quantities.groups.map(item=>`<tr><th scope="row">${esc(ROLES[item.role])}<small>${esc(item.kind)} · ${esc(item.unit)}</small></th><td>${num(item.total)}</td><td>${num(item.planned)}</td><td>${num(item.simulated)}</td><td>${num(item.field)}<small>${item.fieldItems} / ${item.totalItems} items with accepted quantity evidence</small></td></tr>`));
    q('[data-wsp-values]').innerHTML=table(['Role / currency','Total at declared rates','Planned at date','Simulated completed','Accepted field / coverage'],result.quantities.values.map(item=>`<tr><th scope="row">${esc(ROLES[item.role])} · ${esc(item.currency)}</th><td>${num(item.total)}</td><td>${num(item.planned)}</td><td>${num(item.simulated)}</td><td>${num(item.field)}<small>${item.pricedItems} / ${item.totalItems} priced items</small></td></tr>`),'No rates declared; value remains unknown.');
    q('[data-wsp-field-links]').innerHTML=table(['Quantity','Observation','Explicit amount / reference','Edit'],plan.fieldQuantities.map(item=>`<tr><th scope="row">${esc(item.quantityId)}</th><td>${esc(item.observationId)}</td><td>${num(item.amount)}<small>${esc(item.source)}</small></td><td>${button('remove-field','Remove link',`data-quantity="${esc(item.quantityId)}" data-observation="${esc(item.observationId)}"`)}</td></tr>`),'No field quantity links.');
  }
  function renderScenarios() {
    const scenario=selectedScenario();
    q('[data-wsp-scenario-edit]').hidden=!scenario;
    a('remove-scenario').disabled=!scenario;
    if (scenario) {
      f('scenario-name').value=scenario.name;f('scenario-source').value=scenario.source;
      f('scenario-level').checked=scenario.levelResources;
      q('[data-wsp-changes]').innerHTML=table(['Activity','Duration / earliest release','Edit'],scenario.changes.map(item=>`<tr><th scope="row">${esc(activityName(item.activityId))}</th><td>${item.durationDays===null?'Keep duration':num(item.durationDays)+' calendar days'}<small>${item.notBefore?'Not before '+esc(item.notBefore):'No added release constraint'}</small></td><td>${button('remove-change','Remove',`data-id="${esc(item.activityId)}"`)}</td></tr>`));
      q('[data-wsp-capacities]').innerHTML=table(['Resource','Capacity override','Edit'],scenario.capacities.map(item=>`<tr><th scope="row">${esc(resourceName(item.resourceId))}</th><td>${num(item.capacity)}</td><td>${button('remove-capacity','Remove',`data-id="${esc(item.resourceId)}"`)}</td></tr>`));
      q('[data-wsp-releases]').innerHTML=table(['Hold','Assumed release date','Edit'],scenario.releases.map(item=>`<tr><th scope="row">${esc(item.holdId)}</th><td>${esc(item.releaseOn)}</td><td>${button('remove-release','Remove',`data-id="${esc(item.holdId)}"`)}</td></tr>`));
    }
    renderComparison();
  }
  function renderComparison() {
    if (!plan || !q('[data-wsp-section="scenarios"]').open) return;
    const target=q('[data-wsp-comparison]');
    target.replaceChildren();
    try {
      const comparison=comparePlanScenarios(args());
      const baselineResult=comparison.baseline;
      const row=(name,item,delta)=>`<tr><th scope="row">${esc(name)}</th><td>${esc(item.project.finish || 'Unresolved')}</td><td>${delta===null?'Unknown':delta===0?'Same':`${delta>0?'+':''}${num(delta)} d`}</td><td>${item.resources.conflicts.length}</td><td>${item.resources.coverage.assignedActivities} / ${item.resources.coverage.totalActivities}</td></tr>`;
      target.innerHTML=table(['Alternative','Forecast finish','Change from baseline','Resource conflicts','Activities with demand'],[row('Baseline forecast',baselineResult,0),...comparison.scenarios.map(item=>row(item.name,item.result,item.finishDeltaDays))]);
    } catch(error) {
      target.innerHTML=`<p class="wsp-warning">Comparison unavailable: ${esc(error.message)} The selected forecast above remains separate. Correct or remove the alternative to compare again.</p>`;
    }
  }
  function roleFields() {
    const activity=activities.get(f('role-activity').value);
    fillOptions('role-component',activity?.componentIds.map(id=>opt(id,componentName(id))).join('')||'');
    const link=plan.links.find(item=>item.activityId===activity?.id && item.componentId===f('role-component').value);
    if (link) { f('role').value=link.role;f('role-source').value=link.source; }
  }
  function quantityComponents() {
    const ids=plan.links.filter(item=>item.activityId===f('quantity-activity').value && ['construction-output','demolition-input'].includes(item.role)).map(item=>item.componentId);
    fillOptions('quantity-component',ids.map(id=>opt(id,componentName(id))).join(''));
  }
  function resourceFields() {
    const item=plan.resources.find(resource=>resource.id===f('resource-picker').value);
    for (const [field,key] of [['id','id'],['name','name'],['unit','unit'],['capacity','capacity'],['source','source']]) f('resource-'+field).value=item?.[key]??'';
    f('resource-id').readOnly=!!item;
    a('remove-resource').disabled=!item;
  }
  function quantityFields() {
    const item=plan.quantities.find(quantity=>quantity.id===f('quantity-picker').value);
    for (const [field,key] of [['id','id'],['amount','amount'],['source','source']]) f('quantity-'+field).value=item?.[key]??'';
    f('quantity-id').readOnly=!!item;
    f('quantity-kind').value=item?.kind||'count';f('quantity-basis').value=item?.basis||'declared';
    if (item) f('quantity-activity').value=item.activityId;
    quantityComponents();if (item) f('quantity-component').value=item.componentId;
    f('quantity-rate').value=item?.rate?.amount??'';f('quantity-currency').value=item?.rate?.currency||'';f('quantity-rate-source').value=item?.rate?.source||'';
    a('remove-quantity').disabled=!item;
  }
  function fieldObservations() {
    const quantity=plan.quantities.find(item=>item.id===f('field-quantity').value);
    q('[data-wsp-field-note]').textContent=quantity?`Report 0 to ${num(quantity.amount)} ${quantity.unit}. The report will bind this amount, component, quantity kind, unit and total before any review. A later rejection removes its accepted amount.`:'Declare a lifecycle quantity before recording a quantitative report.';
    f('field-amount').max=quantity?.amount??'';
    f('field-amount').step=quantity?.kind==='count'?'1':'any';
    q('[data-wsp-form="field"] button[type="submit"]').disabled=!quantity;
  }
  function taskChangeFields() {
    const change=selectedScenario()?.changes.find(item=>item.activityId===f('change-activity').value);
    f('change-duration').value=change?.durationDays??'';f('change-date').value=change?.notBefore??'';
  }
  function choices() {
    const taskChoices=baseline.activities.map(item=>opt(item.id,item.name)).join('');
    for (const key of ['role-activity','assignment-activity','quantity-activity','change-activity']) fillOptions(key,taskChoices);
    const resourceChoices=plan.resources.map(item=>opt(item.id,`${item.name} (${item.unit})`)).join('');
    fillOptions('resource-picker',opt('','New resource')+resourceChoices);
    for (const key of ['assignment-resource','capacity-resource']) fillOptions(key,resourceChoices);
    const quantityChoices=plan.quantities.map(item=>opt(item.id,`${item.id} · ${item.unit}`)).join('');
    fillOptions('quantity-picker',opt('','New quantity')+quantityChoices);
    fillOptions('field-quantity',quantityChoices);
    f('scenario').innerHTML=opt('baseline','Baseline forecast')+plan.scenarios.map(item=>opt(item.id,item.name)).join('');
    f('scenario').value=scenarioId;
    const holds=events.slice(0,eventCount).filter(event=>event.kind==='hold' && event.at<=asOf);
    fillOptions('release-hold',holds.map(event=>opt(event.id,`${event.source} · ${event.reason}`)).join(''));
    q('[data-wsp-form="release"] button[type="submit"]').disabled=!holds.length;
    roleFields();quantityComponents();fieldObservations();
  }
  function render() {
    // Never keep old output attached to a newly selected cursor or alternative.
    // Draft edits validate before entering here, so a refused draft retains its valid result.
    result=null;
    result=evaluatePlan(args());
    root.dataset.ready='true';root.dataset.scenario=scenarioId;
    root.dataset.resolved=String(result.project.resolved);
    q('[data-wsp-body]').hidden=false;a('export').disabled=false;f('phase').disabled=false;
    q('[data-wsp-origin]').textContent=hasConstructionPlanExample(review.binding)?'AUTHORED SOURCE MODEL':'SOURCE-BOUND DECLARATIONS';
    f('date').value=asOf.slice(0,10);
    choices();
    const covered=result.quantities.rows.filter(item=>item.fieldAmount!==null).length;
    q('[data-wsp-metrics]').innerHTML=`<div><small>Forecast finish</small><strong data-wsp-finish>${esc(result.project.finish||'Unresolved')}</strong></div><div><small>Dependency-critical tasks</small><strong>${result.rows.filter(row=>row.critical).length} / ${result.rows.length}</strong></div><div><small>Declared resource conflicts</small><strong>${result.resources.conflicts.length}</strong></div><div><small>Accepted field quantities</small><strong>${covered} / ${result.quantities.rows.length}</strong></div>`;
    renderGantt();renderRoles();renderResources();renderQuantities();renderScenarios();showPhase();
    q('[data-wsp-assumptions]').innerHTML=`<ul>${[...result.assumptions,...result.warnings].map(item=>`<li>${esc(typeof item==='string'?item:item.message||item.reason||String(item))}</li>`).join('')}</ul>`;
  }
  function changePlan(mutate,text) {
    ready();
    if (!baseline) throw Error('Open a planner schedule first.');
    const draft=structuredClone(plan);mutate(draft);
    const checked=validatePlan(draft,baseline);
    evaluatePlan({...args(),plan:checked});
    plan=checked;generation++;onChange();render();message(text);
  }
  function editScenario(mutate,text) {
    if (!selectedScenario()) throw Error('Create or select a named alternative first.');
    changePlan(draft=>mutate(draft.scenarios.find(item=>item.id===scenarioId)),text);
  }
  function upsert(list,item,key) {
    const index=list.findIndex(previous=>key(previous)===key(item));
    if (index<0) list.push(item);else list[index]=item;
  }
  function createScenario() {
    const name=f('scenario-name').value.trim(),reference=f('scenario-source').value.trim();
    if (!name || !reference) throw Error('Enter an alternative name and its declaration reference.');
    const id='alternative-'+crypto.randomUUID();
    changePlan(draft=>draft.scenarios.push({id,name,source:reference,changes:[],capacities:[],releases:[],levelResources:plan.resourceMode==='level'}),'Named alternative created. Edit its duration, release and capacity assumptions below.');
    scenarioId=id;generation++;render();
  }
  function submitForm(event) {
    const form=event.target.closest('[data-wsp-form]');
    if (!form) return;
    event.preventDefault();
    try {
      ready();
      const number=(key,name)=>requiredNumber(f(key).value,name);
      const value=key=>f(key).value.trim();
      switch(form.dataset.wspForm) {
        case 'role': changePlan(draft=>{
          const link=draft.links.find(item=>item.activityId===value('role-activity') && item.componentId===value('role-component'));
          if (!link) throw Error('Choose an existing activity/component link.');
          link.role=value('role');link.source=value('role-source');
        },'Explicit component role saved. The source geometry is unchanged.');break;
        case 'resource': {
          const item={id:value('resource-id'),name:value('resource-name'),unit:value('resource-unit'),capacity:number('resource-capacity','capacity'),source:value('resource-source')};
          changePlan(draft=>upsert(draft.resources,item,item=>item.id),'Resource capacity saved.');
          f('resource-picker').value=item.id;resourceFields();break;
        }
        case 'assignment': changePlan(draft=>upsert(draft.assignments,{activityId:value('assignment-activity'),resourceId:value('assignment-resource'),units:number('assignment-units','activity demand'),source:value('assignment-source')},item=>item.activityId+'\0'+item.resourceId),'Activity demand saved.');break;
        case 'quantity': {
          const rate=value('quantity-rate')===''?null:{amount:number('quantity-rate','rate'),currency:value('quantity-currency'),source:value('quantity-rate-source')};
          const item={id:value('quantity-id'),activityId:value('quantity-activity'),componentId:value('quantity-component'),kind:value('quantity-kind'),unit:UNITS[value('quantity-kind')],amount:number('quantity-amount','quantity'),basis:value('quantity-basis'),source:value('quantity-source'),rate};
          changePlan(draft=>upsert(draft.quantities,item,item=>item.id),'Quantity declaration saved; field acceptance remains separate.');
          f('quantity-picker').value=item.id;quantityFields();break;
        }
        case 'field': {
          const quantity=plan.quantities.find(item=>item.id===value('field-quantity'));
          if (!quantity) throw Error('Choose a declared quantity.');
          const amount=number('field-amount','field quantity'),reference=value('field-source');
          const role=plan.links.find(item=>item.activityId===quantity.activityId && item.componentId===quantity.componentId)?.role;
          const reason=quantityObservationReason(quantity,amount,role);
          onRecordQuantity({activityId:quantity.activityId,state:value('field-state'),source:reference,reason},(observation,nextEvents)=>{
            const draft=structuredClone(plan);
            draft.fieldQuantities.push({quantityId:quantity.id,observationId:observation.id,amount,source:reference});
            const checked=validatePlan(draft,baseline);
            evaluatePlan({...args(),plan:checked,events:nextEvents,eventCount:nextEvents.length,asOf:observation.at});
            plan=checked;generation++;
          });
          message('Exact quantity report recorded. Review it in the open event form below; it remains unknown until accepted.');
          break;
        }
        case 'scenario': if (selectedScenario()) editScenario(item=>{item.name=value('scenario-name');item.source=value('scenario-source');},'Alternative name and reference saved.');else createScenario();break;
        case 'change': editScenario(item=>upsert(item.changes,{activityId:value('change-activity'),durationDays:value('change-duration')===''?null:number('change-duration','duration'),notBefore:value('change-date')||null},item=>item.activityId),'Alternative duration and release constraint saved.');break;
        case 'capacity': editScenario(item=>upsert(item.capacities,{resourceId:value('capacity-resource'),capacity:number('capacity-value','capacity')},item=>item.resourceId),'Alternative capacity saved.');break;
        case 'release': editScenario(item=>upsert(item.releases,{holdId:value('release-hold'),releaseOn:value('release-date')},item=>item.holdId),'Assumed hold release saved only in this alternative.');break;
      }
    } catch(error) { refuse(error); }
  }
  async function click(event) {
    const target=event.target.closest('button');
    if (!target || !root.contains(target)) return;
    try {
      ready();
      if (target.dataset.wspSelect) { onSelectActivity(target.dataset.wspSelect);return; }
      const key=target.dataset.wspAction;
      if (key==='example') {
        beginImport();
        const payload=makeConstructionPlanExample(review.binding,review.parts);
        generation++;clearPhase();onInstall(payload,'Authored fit-out plan opened. Geometry, work, quantities and rates are fictional; accepted field quantities are unknown.');
      } else if (key==='export') {
        const epoch=generation,revision=getRevision();
        const replay=await exportPlanReplay(args());
        if (!current() || epoch!==generation || revision!==getRevision()) return;
        await download('work-schedule-planning-replay.json',JSON.stringify(replay),'application/json');
        if (current() && epoch===generation && revision===getRevision()) {onSaved();message('Planning replay saved with the frozen baseline, full journal and selected cutoff, declarations and alternatives. Reopening recomputes the results against this source model.');}
      } else if (key==='new-scenario') createScenario();
      else if (key==='remove-scenario') {
        const id=scenarioId;scenarioId='baseline';
        changePlan(draft=>{draft.scenarios=draft.scenarios.filter(item=>item.id!==id);},'Alternative removed. Showing the baseline forecast.');
        f('scenario-name').value='';f('scenario-source').value='';
      } else if (key==='remove-resource') {
        const id=f('resource-picker').value;if (!id) return;
        changePlan(draft=>{
          draft.resources=draft.resources.filter(item=>item.id!==id);draft.assignments=draft.assignments.filter(item=>item.resourceId!==id);
          for (const scenario of draft.scenarios) scenario.capacities=scenario.capacities.filter(item=>item.resourceId!==id);
        },'Resource and its demand/alternative links removed. Missing coverage is now unknown.');resourceFields();
      } else if (key==='remove-assignment') changePlan(draft=>{draft.assignments=draft.assignments.filter(item=>item.activityId!==target.dataset.activity || item.resourceId!==target.dataset.resource);},'Activity demand removed; missing resource coverage remains unknown.');
      else if (key==='remove-quantity') {
        const id=f('quantity-picker').value;if (!id) return;
        changePlan(draft=>{draft.quantities=draft.quantities.filter(item=>item.id!==id);draft.fieldQuantities=draft.fieldQuantities.filter(item=>item.quantityId!==id);},'Quantity and its explicit field links removed.');quantityFields();
      } else if (key==='remove-field') changePlan(draft=>{draft.fieldQuantities=draft.fieldQuantities.filter(item=>item.quantityId!==target.dataset.quantity || item.observationId!==target.dataset.observation);},'Field quantity link removed; the journal is unchanged.');
      else if (key==='remove-change') editScenario(item=>{item.changes=item.changes.filter(change=>change.activityId!==target.dataset.id);},'Task alternative removed.');
      else if (key==='remove-capacity') editScenario(item=>{item.capacities=item.capacities.filter(change=>change.resourceId!==target.dataset.id);},'Capacity alternative removed.');
      else if (key==='remove-release') editScenario(item=>{item.releases=item.releases.filter(change=>change.holdId!==target.dataset.id);},'Assumed release removed.');
    } catch(error) { refuse(error); }
  }
  async function openReplay(file) {
    if (!file) return;
    const epoch=++generation,revision=getRevision(),importEpoch=beginImport();
    clearPhase();
    try {
      ready();
      if (file.size>8*1024*1024) throw Error('Planning replay exceeds 8 MiB.');
      const text=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
      const payload=await importPlanReplay(text,review.binding,review.parts);
      if (!current() || epoch!==generation || revision!==getRevision() || !isImportCurrent(importEpoch)) return;
      onInstall(payload,`Planning replay opened from ${file.name}; forecast, quantities and alternatives recomputed against the matching source.`);
    } catch(error) { if (current() && epoch===generation && revision===getRevision() && isImportCurrent(importEpoch)) refuse(Error('Planning replay refused. '+error.message)); }
  }
  function change(event) {
    const target=event.target;
    if (target.matches('[data-wsp-input="replay"]')) {const file=target.files?.[0];target.value='';void openReplay(file);return;}
    try {
      ready();if (!baseline) return;
      const key=target.dataset.wspField;
      if (key==='phase') {phaseEnabled=target.checked;generation++;showPhase();}
      else if (key==='date' || key==='date-slider') {
        const date=key==='date-slider'?isoDay(Number(target.value)):target.value;
        if (!isScheduleDate(date)) throw Error('Choose a valid construction phase date.');
        generation++;onDate(date+'T12:00:00.000Z');
      } else if (key==='scenario') {scenarioId=target.value;generation++;render();taskChangeFields();}
      else if (key==='role-activity' || key==='role-component') roleFields();
      else if (key==='resource-picker') resourceFields();
      else if (key==='quantity-picker') quantityFields();
      else if (key==='quantity-activity') quantityComponents();
      else if (key==='field-quantity') fieldObservations();
      else if (key==='change-activity') taskChangeFields();
      else if (key==='level') changePlan(draft=>{draft.resourceMode=target.checked?'level':'report';},'Baseline resource forecast mode updated.');
      else if (key==='scenario-level') editScenario(item=>{item.levelResources=target.checked;},'Alternative resource forecast mode updated.');
    } catch(error) { refuse(error); }
  }
  listen(root,'click',click);listen(root,'submit',submitForm);listen(root,'change',change);
  listen(q('[data-wsp-section="scenarios"]'),'toggle',()=>{try{if(current()&&plan)renderComparison();}catch(error){refuse(error);}});

  return {
    reset(payload=null) { generation++;restore=payload;baseline=null;plan=null;result=null;scenarioId='baseline';clearPhase(); },
    update(session) {
      if (!current()) return;
      try {
        generation++;
        const replaced=baseline!==session.baseline;
        baseline=session.baseline;events=session.events;eventCount=session.step;asOf=session.asOf;
        activities=new Map(baseline.activities.map(item=>[item.id,item]));
        if (replaced) {
          plan=restore?.plan?validatePlan(restore.plan,baseline):createDefaultPlan(baseline);
          scenarioId=restore?.scenarioId||'baseline';restore=null;
          phaseEnabled=false;
        }
        render();
        if (replaced) {resourceFields();quantityFields();taskChangeFields();message('Planning declarations ready. Assign lifecycle roles and resources, or open an authored alternative.');}
      } catch(error) { refuse(error); }
    },
    clearPhase,
    dispose() { generation++;clearPhase();stop.abort();root.remove(); },
  };
}
