import { attachTaskTrial } from './task-ui.mjs';
import { runGrace, hotelSite, parseGoal } from './grace.mjs';
import { createScene } from './scene.mjs';
import { attachClip } from './clip.mjs';
import { readSpace, USE_SPACE_EVENT } from '../../world/space.mjs';
import { initialGoal, readPlan, sameFeedbackGoal } from './workflow.mjs';
import { attachReview } from './review.mjs';
import { attachSensorTrial } from './sensor-trial-ui.mjs';
import { attachContinuity as attachCrumbHandoff } from './continuity-ui.mjs';
import { attachContinuity } from './model-robot-continuity-ui.mjs';
import { attachWorkforce } from './workforce-ui.mjs';
import { attachCartLock } from './cart-lock.mjs';
import { attachMulticamTrial } from './multicam-ui.mjs';
import { verifyHotelMulticamReport } from './multicam-trial.mjs';
import { nextTrackingReview, trackingFeedbackFromReport, validTrackingFeedback } from './tracking-feedback.mjs';
import { $, set, element, fields, numbers, minutes, usd, download } from './ui.mjs';

// The hotel lesson is isolated from imported sites, recorded decisions and
// privately reviewed floor plans. Keep the 3D chunk off the linen route.
let room, roomImport, roomSite = false, roomEpoch = 0;
async function switchLesson(isSite = roomSite, reset = false) {
  roomSite = isSite;
  if (isSite && ['#room-101','#room-play'].includes(location.hash)) {
    history.replaceState(null,'',location.pathname + location.search);
  }
  const epoch = ++roomEpoch;
  const open = !isSite && (location.hash === '#room-101' || (room && location.hash === '#room-play'));
  $('room-link').hidden = isSite;
  if (!open || reset) room?.dispose();
  if (!open || reset) room = null;
  $('room-101').hidden = !open;
  $('linen-demo').hidden = open;
  document.body.classList.toggle('room-open', open);
  document.querySelector('.skip').href = open ? '#room-play' : '#goal';
  if (!open || room) return;
  try {
    roomImport ??= import('./room-ui.mjs');
    const {attachRoomLesson} = await roomImport;
    if (epoch !== roomEpoch) return;
    room = attachRoomLesson($('room-101'));
    window.scrollTo(0,0);
  } catch {
    if (epoch !== roomEpoch) return;
    roomImport = null;
    $('room-101').replaceChildren(element('p','Could not open Room 101. Reload the page to retry.'));
    const back = element('a','Return to the linen run');
    back.href = '#linen-demo';
    $('room-101').append(back);
  }
}
window.addEventListener('hashchange', () => switchLesson());
window.addEventListener('pagehide', () => { roomEpoch++; room?.dispose(); room = null; });
window.addEventListener('pageshow', e => { if (e.persisted) switchLesson(); });

const inputs = fields('inputs',[
  ['trips','Deliveries',1,256,1],['targetMinutes','Deadline (min)',.1,1440],
  ['obstructionPercent','Obstruction chance (%)',0,100],['clearanceSeconds','Average wait (s)',0,3600],
  ['width','Robot width (m)',.1,5],['depth','Robot length (m)',.1,5],
  ['speed','Speed (m/s)',.01,3],['margin','Clearance margin (m)',0,2],
  ['hourlyCost','Staff (USD/hour)',0,1000000],['robotHourlyCost','Robot (USD/hour)',0,1000000],
  ['budget','Shift budget (USD)',0,1000000],
]);
const scene = createScene($('scene'));
const sensorTrial = attachSensorTrial($('sensor-trial'));
const cartLock = attachCartLock($('cart-lock'));
const crumbHandoff = attachCrumbHandoff($('continuity'));
const review = attachReview((config,site,row,id,feedback) => display(config,site,row,id,true,feedback),
  () => { continuity.update(plan,source,true); tasks.update(plan,source,false); });
const multicamTrial = attachMulticamTrial($('multicam-trial'), reviewTracking);
const continuity = attachContinuity($('continuity-panel'), {getReview: () => review.export()});
const workforce = attachWorkforce($('workforce'));
const tasks = attachTaskTrial(() => review.export());
const clip = attachClip($('clip'), patch => {
  const next = apply(patch);
  if (next) set('site-message',next.reason);
});
let plan, source = null, trackingContext = null;
const trackingHistoryKey = 'brainsnn.replay.hotel.tracking.v1';
const trackingHistory = readTrackingHistory();
const labels = {wait:'Wait for clearance',detour:'Take the detour',direct:'Take the direct route'};

function readTrackingHistory() {
  try {
    const raw = sessionStorage.getItem(trackingHistoryKey);
    if (raw && raw.length <= 16384) {
      const rows = JSON.parse(raw);
      if (Array.isArray(rows)) return rows.filter(validTrackingFeedback).slice(0,12);
    }
  } catch { /* Review works in memory when browser storage is unavailable. */ }
  return [];
}

function rememberTracking(reference) {
  const prior = trackingHistory.findIndex(row => row.reportId === reference.reportId);
  if (prior !== -1) trackingHistory.splice(prior,1);
  trackingHistory.unshift(reference);
  trackingHistory.splice(12);
  try { sessionStorage.setItem(trackingHistoryKey,JSON.stringify(trackingHistory)); } catch { /* optional */ }
}

function renderTrackingReview() {
  const host = $('tracking-review');
  host.replaceChildren();
  if (source) return;
  const active = trackingContext?.reference;
  const reference = active || trackingHistory.find(row => row.fromPlanId === plan.id);
  if (!reference) return;
  const next = nextTrackingReview(reference);
  const title = active ? 'Grace · Camera evidence reviewed' : 'Previous camera review · recheck required';
  host.append(element('strong',title), element('p',reference.confirmedTraversals
    ? 'One simulated traversal confirmed in ' + reference.elapsedSeconds.toFixed(1) + ' seconds.'
    : 'The camera evidence could not confirm a complete traversal.'), element('p',next.message));
  if (active && active.fromPlanId !== plan.id) {
    host.append(element('p','This evidence belongs to the earlier plan. The delivery goal and budget are retained; review the revised conditions separately.'));
  }
  if (reference.findings.length) host.append(element('p','Checks: ' + reference.findings.join(', ').replaceAll('-',' ')));
  host.append(element('small','Tracking report ' + reference.reportId));
  if (active && trackingContext.report) {
    const exportButton = element('button','Download reviewed camera evidence');
    exportButton.type = 'button';
    exportButton.onclick = () => download('BrainSNN-hotel-multicam.json',trackingContext.report);
    host.append(exportButton);
  }
}

function reviewTracking(report) {
  if (source) throw Error('Open the fictional hotel before reviewing this camera experiment.');
  if (!verifyHotelMulticamReport(report,plan)) throw Error('The camera report does not reproduce the current hotel simulation.');
  const reference = trackingFeedbackFromReport(plan,report);
  const next = nextTrackingReview(reference);
  trackingContext = {reference,config:plan.config,report};
  rememberTracking(reference);
  if (next.patch) {
    display({...plan.config,...next.patch},null);
  } else {
    review.setTrackingFeedback(reference);
    crumbHandoff.update(plan,source,false,reference);
    renderTrackingReview();
    continuity.update(plan,source,true);
    tasks.update(plan,source,false);
  }
  $('record').scrollIntoView({block:'start',behavior:'auto'});
  return reference;
}
function comparison(next) {
  const rows = $('compare'), metrics = $('metrics');
  const focused = document.activeElement?.dataset.route;
  rows.replaceChildren(); metrics.replaceChildren();
  const available = next.config.cart !== 'unknown' && !next.signal?.hold;
  for (const row of [next.wait, next.detour, next.direct]) {
    if (!row) continue;
    const button = element('button',''), line = element('span','');
    button.dataset.route = row.strategy;
    button.setAttribute('aria-pressed',String(row.strategy === next.strategy));
    button.disabled = !available || row.strategy === 'direct';
    line.className = 'row';
    const count = available ? (row.possible ? row.successfulShifts + ' / 128' : 'Blocked') : 'On hold';
    line.append(element('span',labels[row.strategy]),element('strong',count));
    const bar = element('i',''), fill = element('b','');
    fill.style.width = (row.possible && available ? row.successfulShifts*100/128 : 0) + '%';
    bar.append(fill);button.append(line,bar);
    button.onclick = () => apply({strategy:row.strategy});
    rows.append(button);
    if (focused === row.strategy) button.focus({preventScroll:true});
  }
  const active = next.blocked ? null : next.selected;
  for (const [key,value] of [['95th percentile',minutes(active?.p95Seconds)],
    ['Staff stops / 100',active?.interventionsPer100 ?? '—'],['Cost / shift',usd(active?.shiftCost)]]) {
    const el = element('div','');
    el.append(element('strong',value),element('span',key));
    metrics.append(el);
  }
}
function display(config, site, row = null, expected = null, changeSite = false, feedback = null) {
  const origin = site || hotelSite();
  const next = runGrace(config,origin);
  if (expected && expected !== next.id) throw Error('The saved plan has changed. Recheck the source and settings.');
  if (changeSite) clip.reset();
  if (trackingContext && (site || (changeSite && !feedback) || !sameFeedbackGoal(next.config,trackingContext.config))) trackingContext = null;
  source = site; plan = next;
  switchLesson(!!site, changeSite);
  const c = next.config;
  for (const id of ['notice','settings-error','command-note']) set(id,'');
  set('title',site ? 'Site replay' : 'Hotel linen run');
  set('provenance',site ? (next.site.world.name || 'Imported floor') + ' · simulation only' : 'Fictional hotel · simulation only');
  set('mission',c.trips + ' deliveries in ' + c.targetMinutes + ' minutes. ' +
    (c.withoutHelp ? 'Can the robot finish without staff stepping in?' : 'Staff can help clear the way.'));
  set('state', {ready:'Meets target',review:'Owner review',hold:'On hold'}[next.status]);
  $('state').dataset.state = next.status;
  set('strategy',next.blocked ? 'Pause and check the route' : labels[next.strategy]);
  set('reply',next.summary);
  const selected = next.strategy === 'wait' ? next.baseline : next.current;
  set('route',next.blocked ? 'Route on hold' : selected.distance.toFixed(2) + ' m · one trip');
  comparison(next);
  $('faults').hidden = !!site;
  $('faults').dataset.held = String(!!next.signal?.hold);
  for (const button of $('inject').children) {
    button.setAttribute('aria-pressed', String(c.fault === button.dataset.fault));
  }
  $('recover').hidden = !c.fault;
  set('signal-reason',next.signal?.hold ? ['Stopped.', next.signal.evidence, next.reason].filter(Boolean).join(' ') :
    next.blocked ? next.reason : 'Choose a failure to test what happens to the route and the trial decision.');
  scene.update(next);
  sensorTrial.update(next,site,changeSite);
  $('demo-links').hidden=$('cart-lock-panel').hidden=!!site;
  workforce.update(next, site, changeSite);
  if (changeSite) cartLock.reset();
  $('independent').checked = c.withoutHelp;
  for (const button of $('quick').children) button.setAttribute('aria-pressed',String(parseInt(button.dataset.goal,10)===c.targetMinutes));
  for (const button of $('obstacle').children) {
    button.setAttribute('aria-pressed',String(button.dataset.cart===c.cart));
    button.disabled = !!source && ((button.dataset.cart==='clear') === !!source.additions.length) && button.dataset.cart!=='unknown';
    if (button.dataset.cart==='blocked') button.textContent = site ? 'Obstacle present' : 'Cart in the way';
    if (button.dataset.cart==='clear') button.textContent = site ? 'Clear route' : 'Cart cleared';
  }
  set('seen',{clear:'Clear scenario',unknown:'Unconfirmed',blocked:'Obstruction modeled'}[c.cart]);
  set('assumptions',c.cart==='unknown' ? 'The last known layout stays in place. Confirm the obstruction before resuming.' :
    c.cart==='clear' ? 'The temporary obstruction is absent. Permanent obstacles and unverified areas stay in the plan.' :
    'Each trip has a ' + c.obstructionPercent + '% chance of a blockage. The average wait is ' + c.clearanceSeconds +
      ' seconds. The animation illustrates one blocked trip at a time-compressed pace.');
  set('dependencies',site ? 'Check door, elevator and other access dependencies with the source-site operator before a trial.' : 'Same-floor service route. No door operation or elevator trip is modeled; check both for a real hotel.');
  for (const [key,el] of Object.entries(inputs)) el.value = c[key];
  for (const key of ['width','depth','margin']) inputs[key].min=origin.robot[key];
  inputs.speed.max=origin.robot.speed;
  set('limits','The source robot sets minimum dimensions and clearance, and maximum speed. Costs are planning estimates.');
  const list=$('specialties');
  list.replaceChildren();
  for (const item of next.specialties) list.append(element('dt',item.name),element('dd',item.detail));
  review.update(next,site,row,{changeSite,feedback,trackingFeedback:trackingContext?.reference});
  renderTrackingReview();
  tasks.update(next,site,changeSite);
  multicamTrial.update(next,site,changeSite);
  continuity.update(next,site,changeSite);
  crumbHandoff.update(next,site,changeSite,trackingContext?.reference);
}
function apply(patch, target='notice') {
  try {display({...plan.config,...patch},source);return plan;}
  catch (e) {set(target,e.message);return null;}
}
$('ask').onsubmit=e=>{
  e.preventDefault();
  if (!source && /\b(?:forklifts?|pallet (?:moves?|runs?|trips?|shuttle|video|scenarios?|labels?|learning|recognition))\b/i.test($('goal').value)) {
    const sync=/\b(?:sync|connect|link|learning|recognition)\b/i.test($('goal').value);
    location.assign('/pallet-study.html'+(sync?'#workspace':''));
    return;
  }
  if (!source && /humanoid|housekeep|clean (?:the |a )?room|room 101/i.test($('goal').value)) {
    location.hash='room-101';
    return;
  }
  try {
    const patch=parseGoal($('goal').value);
    if (apply(patch,'command-note')) {
      set('command-note','Plan updated. ' + plan.reason);
      $('goal').value='';
    }
  } catch (e) { set('command-note',e.message); }
};
$('settings').onsubmit=e=>{
  e.preventDefault();
  if (apply(numbers(inputs),'settings-error')) {
    $('tune').open=false;
    $('agent-title').scrollIntoView({block:'nearest'});
  }
};
$('quick').onclick=e=>{if(e.target.dataset.goal) apply(parseGoal(e.target.dataset.goal));};
$('obstacle').onclick=e=>{if(e.target.dataset.cart) apply({cart:e.target.dataset.cart});};
$('inject').onclick=e=>{
  const fault = e.target.dataset.fault;
  if (fault && !source) apply({fault});
};
$('recover').onclick=()=>{
  if (source || !plan.config.fault) return;
  const {fault, ...restored} = plan.config;
  display(restored,null);
  set('signal-reason', 'Simulation rechecked. ' + plan.reason + (plan.blocked ? '' : ' Press Play to preview from pickup.'));
};
$('independent').onchange=e=>apply({withoutHelp:e.target.checked,strategy:'auto'});
$('best').onclick=()=>apply({strategy:'auto'});
$('reset').onclick=()=>{
  display({},null,null,null,true);
  $('goal').value='';
  set('site-message','Hotel demo restored. Previously saved decisions are unchanged.');
  history.replaceState(null,'',location.pathname);
};
$('csv').onclick=()=>download('BrainSNN-dispatch.csv',plan.receipt.artifacts[0].content);
$('copy').onclick=async()=>{
  try {await navigator.clipboard.writeText($('prompt').textContent);set('copy','Copied');}
  catch {set('copy','Select the question above to copy it');}
};
function openSite(value) {
  const {source:site,config}=readPlan(value);
  display(config,site,null,null,true);
  if (!site) {
    set('site-message','Restored the hotel simulation. Review it again before recording a sample result.');
    $('title').scrollIntoView({block:'nearest'});
    return;
  }
  const {x,z}=site.goal;
  set('site-message','Opened ' + site.world.name + '. Check the goal at (' + x.toFixed(2) + ', ' + z.toFixed(2) + ') m in Site Rehearsal. ' + plan.reason);
  $('title').scrollIntoView({block:'nearest'});
}
function workspace() {
  try {
    const space=readSpace();
    if (!space) throw Error('Open or save a floor in the Workspace first.');
    openSite(space.world);
  } catch (e) {set('site-message',e.message);set('notice',e.message);}
}
$('workspace').onclick=workspace;
document.addEventListener(USE_SPACE_EVENT,workspace);
$('pick').onclick=()=>$('site').click();
$('site').onchange=async()=>{
  const file=$('site').files[0];if(!file)return;
  $('site').value='';
  try {
    if(file.size>4*1024*1024) throw Error('Choose a site file up to 4 MiB.');
    openSite(JSON.parse(await file.text()));
  } catch(e) {set('site-message','Previous plan kept. ' + e.message);}
};

// The only voice action is filling the same editable text box. No command
// is submitted automatically and no recording is kept by the application.
const Speech=window.SpeechRecognition||window.webkitSpeechRecognition;
if (Speech) {
  $('mic').hidden=false;
  let active;
  $('mic').onclick=()=>{
    if (active) {active.stop();return;}
    $('consent').returnValue='';$('consent').showModal();
  };
  $('consent').onclose=()=>{
    if ($('consent').returnValue!=='yes') return;
    try {
      const speech=new Speech();
      speech.lang='en-US';
      speech.onresult=e=>{$('goal').value=e.results[0][0].transcript.slice(0,300);set('command-note','Review the goal, then select Test.');};
      speech.onerror=()=>set('command-note','Dictation unavailable. Type the goal instead.');
      speech.onend=()=>{active=null;$('mic').setAttribute('aria-label','Dictate a goal');if ($('command-note').textContent==='Listening…') set('command-note','');};
      speech.start();active=speech;
      $('mic').setAttribute('aria-label','Stop listening');set('command-note','Listening…');
    } catch {set('command-note','Use the keyboard to enter your goal.');}
  };
  window.addEventListener('pagehide',()=>active?.abort());
}
try {
  if(location.hash==='#site-rehearsal') {
    const key='brainsnn.replay.site.v1', raw=sessionStorage.getItem(key);
    sessionStorage.removeItem(key);
    history.replaceState(null,'',location.pathname);
    if(!raw || raw.length>1048576) throw Error('Reopen your route from Site Rehearsal.');
    openSite(JSON.parse(raw));
  } else {
    display(initialGoal(location.search),null);
    crumbHandoff.preview(location.search);
  }
} catch(e) {
  display({cart:'unknown'},null);
  set('notice','Could not open that plan. Showing the fictional hotel on hold. '+e.message);
}
