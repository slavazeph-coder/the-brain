import { $, set, element, fields, numbers, download } from './ui.mjs';
import { analyzeTaskVideo } from './task-video.mjs';
import { compareTaskTrials, hotelTaskExample, taskTrialDefaults, verifyTaskTrial } from './task-trials.mjs';
import { attachTaskMap } from './task-map.mjs';

const format = new Intl.NumberFormat('en-US', {style:'currency', currency:'USD'});
const money = n => format.format(n);
const roundTime = value => Math.floor(value*1000)/1000;
const labels = {linen:'Clean linen',towels:'Towels',supplies:'Room supplies'};

function brandCard(row, input, config) {
  const card = element('article',''), header=element('div','');
  header.className='row';
  card.dataset.robot=row.brand;
  const status=element('span',row.status==='hold'?'On hold':'For review');
  status.className='tag';
  if (row.status==='hold') status.dataset.state='hold';
  header.append(element('h3',row.brand+' '+row.model),status);
  card.append(header);
  if (row.netMonthlyUsd!==null) {
    const amount = element('strong',money(Math.abs(row.netMonthlyUsd)));
    amount.dataset.negative=String(row.netMonthlyUsd<0);
    const caption = row.netMonthlyUsd<0 ? 'extra cost' : row.netMonthlyUsd>0 ? 'estimated savings' : 'net change';
    card.append(amount,element('small',(row.status==='hold'?'Ineligible scenario · ':'')+caption+' per month'));
    const data=element('dl','');
    for (const [name,value] of [
      ['Deliveries on time',row.completed+' / '+config.trips],
      ['Last delivery',row.elapsedMinutes+' min'],
      ['Operating cost / shift',money(row.shiftCostUsd)],
      [row.hoursSavedMonthly<0?'Extra staff hours / mo':'Staff hours freed / mo',Math.abs(row.hoursSavedMonthly)+' h'],
      ['Value of staff time',money(row.staffValueMonthlyUsd)],
      [row.staffValueMonthlyUsd<0?'Extra payroll / mo':'Payroll saved at '+input.reclaimPercent+'%',money(Math.abs(row.realizableMonthlyUsd))],
      ['Robot cost / mo',money(row.robotMonthlyUsd)],
      ['Remote help / mo',money(row.teleopMonthlyUsd)],
      ['Total cost / mo',money(row.costMonthlyUsd)],
      ['Fleet setup',money(row.setupUsd)],
      ['Payback',!row.setupUsd?'No setup cost':row.paybackMonths===null?'No payback':row.paybackMonths+' mo'],
      ['Net in year one',money(row.firstYearNetUsd)],
    ]) data.append(element('dt',name),element('dd',value));
    card.append(data);
  }
  const source=element('a','Manufacturer specifications');
  source.href=row.source; source.target='_blank'; source.rel='noreferrer';
  const note=element('small',row.widthM+' × '+row.depthM+' m · ');
  note.append(source);
  card.append(element('p',row.reason),note);
  return card;
}

export function attachTaskTrial(getReview) {
  const preview=$('task-preview'), review=$('task-review'), marks=$('task-marks'), prices=$('task-prices');
  const drawRoutes=attachTaskMap();
  let plan, evidence, analysis, report, url, pending, timer;
  const times = {};
  for (const [key,title] of [['startSec','Pickup'],['handoffSec','Handoff'],['endSec','Back at pickup']]) {
    const label=element('label',title+' (s)'), input=element('input',''), at=element('button','Mark');
    Object.assign(input,{type:'number',min:0,step:'any',required:true,name:key,inputMode:'decimal'});
    at.type='button';at.setAttribute('aria-label','Mark '+title.toLowerCase()+' at playhead');
    at.onclick=()=>{
      preview.pause();input.value=String(roundTime(preview.currentTime));invalidateTiming();
    };
    const group=element('div','');
    label.append(input);group.append(label,at);$('task-times').append(group);times[key]=input;
  }
  const assumptions={
    ...fields('task-basic',[
      ['robots','Robots per brand',1,6,1],['shiftsPerMonth','Shifts / month',1,2000,1],
      ['reclaimPercent','Hours cut from payroll (%)',0,100]]),
    ...fields('task-labor',[
      ['staff','Manual workers',1,8,1],['guests','Guest crossings / min',0,30,1],
      ['handlingSec','Load + unload (s)',0,600],['teleopSec','Remote help / trip (s)',0,600],
      ['teleopHourlyUsd','Remote help (USD/h)',0,1e6]]),
  };
  for (const brand of ['keenon','pudu']) Object.assign(assumptions,fields('task-'+brand,[
    [brand+'HourlyUsd','Run (USD/h)',0,1e6],[brand+'MonthlyUsd','Lease + support (USD/mo)',0,1e6],
    [brand+'SetupUsd','Setup (USD)',0,1e6]]));
  function defaults() {
    for (const [key,value] of Object.entries(taskTrialDefaults)) prices.elements.namedItem(key).value=String(value);
  }
  function clearResults() {
    clearTimeout(timer);report=null;drawRoutes([]);
    $('task-results').hidden=true;$('task-export').disabled=true;
    $('task-cards').replaceChildren();set('task-answer','');set('task-note','');set('task-error','');
  }
  function invalidateTiming() {
    evidence=null;clearResults();$('task-study').hidden=true;
    set('task-source','Review timing');
    set('task-message','Check pickup, handoff and return, then confirm the trip.');
  }
  function clearClip() {
    pending?.abort();pending=null;
    analysis=null; evidence=null;
    preview.pause();
    if (url) {preview.removeAttribute('src');preview.load();URL.revokeObjectURL(url);url=null;}
    review.hidden=$('task-clear').hidden=$('task-study').hidden=true;
    marks.reset();$('task-phases').replaceChildren();
    set('task-message','');set('task-cue','');set('task-source','Simulation only');
    set('task-baseline','');set('task-scope','');clearResults();
  }
  function render() {
    clearResults();
    if (!plan || !evidence) return;
    $('task-study').hidden=false;
    const c=plan.config;
    set('task-baseline',labels[evidence.task]+' · '+(evidence.endSec-evidence.startSec).toFixed(1)+' s per round trip');
    set('task-scope',c.trips+' deliveries in '+c.targetMinutes+' minutes · '+money(c.hourlyCost)+'/staff hour · '+
      money(c.budget)+' shift budget. Both brands use the same hotel and guest traffic.');
    try {
      if (!prices.checkValidity()) throw Error('Complete all cost and shift fields within the allowed range.');
      const options={...numbers(assumptions),scenario:prices.elements.scenario.value};
      report=compareTaskTrials(plan,evidence,options,getReview());
      const {rows,manual,tied,recommended}=report;
      const best=rows.find(r=>r.brand===recommended) ?? (tied?rows[0]:null);
      const title=tied && rows[0].netMonthlyUsd!==rows[1].netMonthlyUsd ?
        'Both brands tie · '+money(best.firstYearNetUsd)+' estimated savings in year one'
        : best ? (tied?'Both brands tie':'Grace suggests reviewing '+best.brand)+' · '+
        money(best.netMonthlyUsd)+' estimated savings/month'
        : rows.every(r=>r.status==='hold') ? 'Grace has put both trials on hold' : 'Grace found no eligible first-year savings';
      set('task-answer',title);
      const fixedPay=best ? ' If payroll stays fixed, the robots and remote help add '+
        money(best.robotMonthlyUsd+best.teleopMonthlyUsd)+'/month.' : '';
      set('task-note','Staff only costs '+money(manual.costMonthlyUsd)+'/month for '+manual.staffHoursMonthly+
        ' hours. Last delivery at '+manual.elapsedMinutes+' min '+(manual.onTime?'meets':'misses')+' the deadline.'+fixedPay+' '+
        (tied?'Enter actual quotes or test the narrow corridor to compare.':'Only routes within budget and on time qualify for review.'));
      $('task-cards').replaceChildren(...rows.map(row=>brandCard(row,options,c)));
      set('task-method','USD estimates for '+options.shiftsPerMonth+' shifts per month. Grace subtracts robot and remote costs from recoverable payroll. '+
        'If staffing stays fixed, set hours cut to 0%. Year one also deducts setup. '+
        'Prices are examples. Both robots start at $3/hour with zero lease and setup. '+
        'The model assumes staffed endpoints and a reversible same-floor route. Check payload, doors and lifts separately. '+
        'No dispatch or field approval.');
      drawRoutes(rows);
      $('task-results').hidden=false;$('task-export').disabled=false;
    } catch(e) {clearResults();set('task-error',e.message);}
  }
  function sample() {
    clearClip();evidence=hotelTaskExample;set('task-source','Illustrative · No recording');
    set('task-message','Example only. Handoff at 70 seconds, back at 120 seconds.');render();
  }
  async function analyze(file) {
    clearClip();
    const job = new AbortController();pending=job;
    $('task-clear').hidden=false;set('task-source','Local video');set('task-message','Reading video on this device…');
    try {
      const result=await analyzeTaskVideo(file,{signal:job.signal,onProgress:fraction=>{
        if (pending===job) set('task-message','Checking video locally · '+Math.round(fraction*100)+'%');
      }});
      if (pending!==job) return;
      pending=null;analysis=result;
      const {durationSec,sampleCount,width,height,phases,handoffSec}=result;
      url=URL.createObjectURL(file);preview.src=url;
      for (const input of Object.values(times)) input.max=String(durationSec);
      times.startSec.value='0';times.endSec.value=String(roundTime(durationSec));
      times.handoffSec.value=handoffSec===null?'':String(roundTime(handoffSec));
      for (const phase of phases) {
        const bar=element('i','');bar.dataset.phase=phase.kind;
        bar.style.flexGrow=String(phase.endSec-phase.startSec);$('task-phases').append(bar);
      }
      set('task-cue',handoffSec===null?'No clear pause. Mark the handoff in the video.':
        'Grace found a possible pause at '+handoffSec.toFixed(1)+' s. Check whether this was the handoff.');
      set('task-message',sampleCount+' frames checked · '+width+' × '+height+' · '+durationSec.toFixed(1)+' s. Review before using this timing.');
      review.hidden=false;
    } catch(e) {
      if (job.signal.aborted) return;
      clearClip();set('task-message',e.message);
    }
  }
  for (const [trigger,key] of [['task-camera','task-record'],['task-open','task-file']]) {
    const input=$(key);
    $(trigger).onclick=()=>input.click();
    input.onchange=()=>{const file=input.files[0];input.value='';if(file) analyze(file);};
  }
  marks.oninput=invalidateTiming;
  marks.onsubmit=e=>{
    e.preventDefault(); if (!analysis) return;
    const {durationSec,phases,sha256}=analysis;
    const {startSec,handoffSec,endSec}=numbers(times);
    invalidateTiming();
    if (!(startSec<handoffSec && handoffSec<endSec && endSec-startSec>=2)) {
      set('task-message','Mark pickup, handoff and return in that order over at least two seconds.');return;
    }
    preview.pause();
    evidence={source:'video',durationSec,sha256,phases,startSec,handoffSec,endSec,task:$('task-kind').value,reviewed:true};
    set('task-source','Reviewed timing · Simulated route');
    set('task-message','Timing confirmed for this comparison. Editing a mark clears the results.');
    render();$('task-study').scrollIntoView({block:'start'});
  };
  prices.onsubmit=e=>{e.preventDefault();render();};
  prices.oninput=()=>{clearResults();timer=setTimeout(render,180);};
  $('task-change').onclick=()=>{$('tune').open=true;};
  $('task-clear').onclick=clearClip;
  $('task-example').onclick=sample;
  $('task-export').onclick=()=>{
    if (!report) return;
    try {download('Grace-hotel-comparison.json',verifyTaskTrial(report,plan,getReview()));}
    catch(e) {clearResults();set('task-error',e.message);}
  };
  window.addEventListener('pagehide',clearClip);
  defaults();
  const requested=new URLSearchParams(location.search).getAll('taskStudy');
  if (requested.length===1 && requested[0]==='tight-passage') prices.elements.scenario.value=requested[0];
  return {update(next,site,changed) {
    const first=!plan;
    plan=site?null:next;
    $('task-link').hidden=$('task-trial').hidden=!!site;
    if (changed || site) {clearClip();defaults();}
    if (site) return;
    if ((first || changed) && !analysis && !pending) sample();
    else render();
  }};
}
