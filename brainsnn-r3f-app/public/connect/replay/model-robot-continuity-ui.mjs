import { runContinuityTrial, continuityProfiles } from './model-robot-continuity.mjs';
import { continuityModelEvidence } from './continuity-model-evidence.mjs';
import { continuityModelEvidence as continuityCameraModelEvidence } from './continuity-camera-model-evidence.mjs';
import { element, download, usd } from './ui.mjs';

function button(text, attribute) {
  const control=element('button',text);
  control.type='button'; control.className='primary'; control.setAttribute(attribute,'');
  return control;
}

function modelCard(row,report) {
  const card=element('div',''); card.className='continuity-card';
  const recorded=row.execution==='recorded-local';
  if (recorded) card.append(element('span','Recorded local Ollama execution'));
  else card.append(element('span','Current-plan adapter fixture'));
  card.append(element('h3',row.model),element('p',row.accepted?'Proposal matched the immutable context.':'Proposal withheld by Grace.'),
    element('p',row.action==='hold-and-review'?'Hold and review.':'Review the next trial.'),
    element('p',row.mutationRejected?'Guard rejected changes to the mission, history, receipt, action and approval.':'Mutation checks unavailable.'),
    element('small',row.contextSha256===report.contextSha256?'Matches this review context.':'Fixed recorded sample context, different from this review.'));
  return card;
}
function robotCard(row) {
  const card=element('div',''); card.className='continuity-card';
  const profile=continuityProfiles.find(item=>item.brand===row.brand);
  const source=element('a','Manufacturer dimensions'); source.href=profile.source; source.target='_blank'; source.rel='noreferrer';
  card.append(element('span','Separate modeled robot campaign'),element('h3',row.brand+' '+row.model),
    element('p',`${row.widthM} × ${row.depthM} m · ${row.speedMps} m/s · ${row.marginM} m margin`),
    element('strong',row.status==='hold'?'Held':row.status==='review'?'Owner review':'Meets target'),
    element('p',row.onTimeShifts===null?'No supported movement forecast for this review.':
      `${row.onTimeShifts} / ${row.totalShifts} shifts on time · ${row.distanceM.toFixed(2)} m per trip · ${usd(row.shiftCostUsd)} per shift`),
    element('p','Fresh approval required.'),source);
  return card;
}

/** Panel-local comparison and download. Changing the active plan or reviewing
 * new evidence discards the old comparison rather than silently rebinding it. */
export function attachContinuity(host,{getReview=()=>null}={}) {
  const title=element('h2','Keep the mission across model and robot changes');
  title.id='continuity-title';host.setAttribute('aria-labelledby',title.id);
  const description=element('p','Grace keeps the delivery goal, budget, staff constraints and reviewed evidence. Compare different advisor transports and two manufacturer footprints without transferring approval.');
  const note=element('p','Qwen3 and Gemma3 were run locally on two fixed fictional hold cases: a staff intervention and camera dropout. No cloud calls here. Current-plan adapter fixtures test the review gate. Robot results are authored flat-floor simulations; speed, margins, costs and handling times remain assumptions.');
  const actions=element('div','');actions.className='continuity-actions';
  const label=element('label','Hotel scenario');const select=document.createElement('select');select.setAttribute('data-continuity-scenario','');
  for (const [value,text] of [['standard','Current hotel route'],['tight-passage','Authored 1.37 m narrow opening']]) {const option=element('option',text);option.value=value;select.append(option);}
  label.append(select);
  const run=button('Run continuity trial','data-continuity-run');
  const save=button('Download XIO continuity report','data-continuity-download');save.disabled=true;
  actions.append(label,run,save);
  const status=element('p','');status.setAttribute('role','status');status.setAttribute('data-continuity-status','');
  const result=element('div','');result.setAttribute('data-continuity-results','');result.hidden=true;
  host.append(title,description,note,actions,status,result);
  let plan=null,source=null,report=null;
  function clear() {report=null;save.disabled=true;result.hidden=true;result.replaceChildren();}
  function readyMessage() {status.textContent='Run the comparison for the current hotel mission and latest review.';}
  function show(data) {
    result.replaceChildren();
    const {trips,targetMinutes,budget,withoutHelp}=data.mission;
    result.append(element('p',`${trips} deliveries in ${targetMinutes} minutes · ${usd(budget)} budget · ${withoutHelp?'No staff help':'Staff help allowed'}. Original review: ${data.reviewedDecision}.`),
      element('p',data.outcomeSha256?'The original reviewed outcome remains linked.':'No completed shift is carried into this review.'),
      element('p',data.trackingReference?`Reviewed camera evidence: ${data.trackingReference.outcome}. Its original reference is retained.`:'No camera review imported into this comparison.'),
      element('h3','Advisor evidence and current contract checks'),
      element('p',data.modelQualification==='camera-dropout'?'Recorded camera-dropout qualification selected.':'Recorded staff-intervention qualification selected.'));
    const modelGrid=element('div','');modelGrid.className='continuity-grid';modelGrid.append(...data.modelRuns.map(row=>modelCard(row,data)));result.append(modelGrid);
    result.append(element('h3','Robot profile comparisons'));
    if (data.passageWidthM!==null) result.append(element('p','Authored '+data.passageWidthM+' m opening. The conservative planning grid may reject a footprint; this does not establish a manufacturer’s actual minimum usable passage.'));
    const robotGrid=element('div','');robotGrid.className='continuity-grid';robotGrid.append(...data.robotRuns.map(robotCard));result.append(robotGrid);
    result.hidden=false;save.disabled=false;
    status.textContent='Reviewed two recorded model executions, checked two current-plan transports and compared two robot profiles. All new trials require fresh review.';
  }
  run.onclick=()=>{
    if (!plan || source) return;
    clear();run.disabled=true;
    try {report=runContinuityTrial(plan,{review:getReview()??null,recorded:continuityModelEvidence,recordedCamera:continuityCameraModelEvidence,scenario:select.value});show(report);}
    catch (error) {status.textContent=error.message;}
    finally {run.disabled=false;}
  };
  save.onclick=()=>{
    if (!report) return;
    try {
      // A review can change without display() running, for example after
      // saving an outcome. Recompute the context before exporting any report.
      const current=runContinuityTrial(plan,{review:getReview()??null,recorded:continuityModelEvidence,recordedCamera:continuityCameraModelEvidence,scenario:select.value});
      if (current.reportSha256!==report.reportSha256) {clear();status.textContent='The review changed. Run the continuity trial again.';return;}
      download('BrainSNN-hotel-continuity.json',report);
    } catch (error) {clear();status.textContent=error.message;}
  };
  select.onchange=()=>{clear();readyMessage();};
  return {update(next,site,reset=false) {
    if (!reset && plan?.id===next.id && source===site) return;
    plan=next;source=site;host.hidden=!!source;
    clear();run.disabled=!!source;if (reset) select.value='standard';readyMessage();
  }};
}
