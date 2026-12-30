import {mountStudio} from './studio.mjs';
import {mountLabeler} from './labeler.mjs';
import {mountLab} from './lab.mjs';
import {mountCoach,saveJSON} from './coach.mjs';
import {profiles,limits,profileLimits} from './engine.mjs';
import {askGrace,plan,advise,modelName,option,usd,pack,reopen,benchmark} from './study.mjs';
import {createScene} from './scene.mjs';
import {mountCapture} from './capture.mjs';

const $ = id => document.getElementById(id);
const put = (id,text) => { $(id).textContent=text; };
const fmt = n => n.toLocaleString('en-US',{maximumFractionDigits:1});
const mins = seconds => fmt(seconds/60) + ' min';
const clock = sec => [Math.floor(sec/3600), Math.floor(sec/60)%60, Math.floor(sec)%60]
  .map(n=>String(n).padStart(2,'0')).join(':');
const xio = document.documentElement.dataset.product === 'xio';
put('product',xio?'XIO Connect':'BrainSNN');
$('back').href = xio ? '/replay' : '/connect/replay/';
$('other').href = xio ? 'https://www.brainsnn.com/pallet-study.html' : 'https://www.xioai.co/pallet-study.html';
put('other',xio?'BrainSNN':'XIO Connect');

let state = plan(), origin = 'Example shift', playing = false, readId = 0;
const scene = createScene($('view'), frame => {
  playing = frame.playing;
  put('play',playing?'Ⅱ':'▶');
  $('play').setAttribute('aria-label',playing?'Pause':'Play');
  $('seek').max = String(frame.duration);
  $('seek').value = String(frame.time);
  $('seek').setAttribute('aria-valuetext',clock(frame.time));
  put('clock',clock(frame.time));
  put('live',frame.completed+' delivered · '+frame.loaded+' loaded · '+frame.waiting+' waiting');
});
$('play').onclick = ()=> playing ? scene.pause() : scene.play();
$('speed').onchange = ()=>scene.speed(Number($('speed').value));
$('seek').oninput = ()=>{ const t=$('seek').valueAsNumber; scene.pause(); scene.seek(t); };
for (const button of document.querySelectorAll('[data-view]')) button.onclick=()=>{
  scene.view(button.dataset.view);
  for (const other of document.querySelectorAll('[data-view]')) other.setAttribute('aria-pressed',String(other===button));
};
document.addEventListener('visibilitychange',()=>{if (document.hidden) scene.pause();});

const lab=mountLab(()=>scene.pause());
const studio=mountStudio($('studio'),state,next=>apply(next,'Imported · unverified'));
if(location.hash==='#studio')requestAnimationFrame(()=>studio.focus());
const coach=mountCoach(seconds=>{
  apply(plan({...state.inputs,manualSec:seconds},state.fleet),'Approved median · snapshot');
  $('selection').scrollIntoView({block:'center'});
},studio.history);
let ticket=null;
window.addEventListener('pallet-workspace',()=>{ticket=null;});

function matrix(){
  const metric = $('metric').value;
  const cells = ['Model','1 truck','2 trucks','3 trucks','4 trucks'].map(s=>'<span>'+s+'</span>');
  for (const p of profiles) {
    cells.push('<div class="name '+p.id+'">'+p.brand+'<small>'+p.model+'</small></div>');
    for(let n=1;n<=4;n++){
      const r = state.rows.find(r=>r.size===n && r.profile.id===p.id);
      const value = metric==='waitSec'?mins(r.waitSec):metric.endsWith('Usd')?usd(r[metric]):fmt(r[metric]);
      const sub = r.eligible ? r.completed+'/'+state.inputs.moves : 'Held';
      const line = r.eligible ? value : '—';
      const label = modelName(p)+', '+n+' trucks, '+(r.eligible ? value+', '+r.completed+' delivered':r.reason);
      cells.push('<button data-row="'+option(r)+'" aria-label="'+label+'" aria-pressed="'+(r===state.current)+'">'+
        '<strong>'+line+'</strong><small>'+sub+'</small></button>');
    }
  }
  $('matrix').innerHTML=cells.join('');
}
$('metric').onchange=matrix;
$('matrix').onclick=e=>{
  const target=e.target.closest('[data-row]');
  if (!target) return;
  state.current=state.rows.find(r=>option(r)===target.dataset.row);
  renderSelection();
  if (e.detail && $('view').getBoundingClientRect().top<0) $('model').scrollIntoView({block:'start'});
};
$('best').onclick=()=>{state.current=state.best;renderSelection();};
function ledger(r){
  put('detail',r.size+' × '+modelName(r.profile)+' · USD estimates');
  if(!r.eligible) {
    $('breakdown-body').replaceChildren();
    put('payroll',r.reason+'. This fleet is excluded. Change the model or check the load and runtime.');
    return;
  }
  const section = (name,rows)=>'<div><h3>'+name+'</h3><dl>'+rows.map(([title,value])=>
    '<div><dt>'+title+'</dt><dd>'+value+'</dd></div>').join('')+'</dl></div>';
  $('breakdown-body').innerHTML=section('Per shift',[
    ['Delivered by fleet',fmt(r.completed)],['Left for staff',fmt(r.unmet)],['Fleet queue',mins(r.waitSec)],
    ['Charging',mins(r.chargeSec)],['Site pause per truck',mins(r.downtimeSec/r.size)],['Fleet output',fmt(r.perHour)+' / h']
  ])+section('Annual costs',[
    ['Manual baseline',usd(r.manualUsd)],['Unfinished moves',usd(r.fallbackUsd)],['Supervision',usd(r.oversightUsd)],
    ['Payroll retained',usd(r.retainedUsd)],['Fleet running costs',usd(r.fleetUsd)],['With automation',usd(r.annualUsd)]
  ])+section('Investment',[
    ['Equipment',usd(r.profile.priceUsd*r.size)],['Setup',usd(state.inputs.setupUsd)],['Total upfront',usd(r.capexUsd)],
    ['Annual savings',usd(r.savingsUsd)],['First year net',usd(r.savingsUsd-r.capexUsd)],['Three-year net',usd(r.net3yrUsd)]
  ]);
  put('payroll','After supervision, this frees '+fmt(r.freedHours)+' staff hours per year. At '+state.inputs.recoverablePct+
    '% payroll recovery, '+fmt(r.recoverableHours)+' hours reduce cash costs. The remaining hours stay on payroll.');
}
function renderSelection(){
  const {current:r,best,inputs}=state;
  const [heading,reason]=advise(state);
  put('advice',heading);
  put('reason',reason);
  $('best').hidden=r===best || !best.eligible;
  put('best',best.unmet||best.net3yrUsd<=0?'See highest-ranked fleet →':'Show Grace’s choice →');
  put('selected','Selected · '+r.size+' × '+modelName(r.profile));
  put('model',r.size+' × '+modelName(r.profile));
  const held = !r.eligible || !r.completed;
  put('blocked',r.reason || 'No completed drops this shift.');
  $('blocked').hidden=!held;
  for (const id of ['play','speed','seek']) $(id).disabled=!r.eligible || !r.events.length;
  const tile=(label,value)=>'<div><span>'+label+'</span><strong>'+value+'</strong></div>';
  $('kpis').innerHTML = r.eligible ? tile('Annual savings · USD',usd(r.savingsUsd))+
    tile('Payback',r.paybackMonths===null?'None':fmt(r.paybackMonths)+' mo')+
    tile('Pallets per shift',r.completed+' / '+inputs.moves)+tile('3-year net · USD',usd(r.net3yrUsd)):
    '<p>'+r.reason+'. Choose another fleet.</p>';
  ledger(r);
  const buttons=$('matrix').querySelectorAll('button');
  for(const b of buttons)b.setAttribute('aria-pressed',String(b.dataset.row===option(r)));
  scene.setScenario(r);
  studio.setStudy(state);
  if (!r.eligible) scene.pause();
}
function render(){
  const {inputs:v,evidence:e} = state;
  put('origin',origin);
  $('reset').hidden=origin==='Example shift';
  put('parameters',v.moves+' moves in '+v.shiftHours+' h  ·  '+v.distanceM+' m one way  ·  '+fmt(v.loadKg)+' kg  ·  '+v.manualSec+' s manual cycle');
  put('evidence',e?'Reviewed marks in seconds · Pickup '+fmt(e.startSec)+'  /  Drop '+fmt(e.dropSec)+'  /  Return '+fmt(e.endSec)+
    '  ·  '+(e.annotation?'Action timeline':e.dropMethod==='motion-hint'?'Confirmed pause suggestion':'Manually marked'):'');
  matrix();renderSelection();
  lab.reset(state);coach(state,ticket);
}
function apply(next,label,nextTicket=null){
  ticket=nextTicket;
  readId++;
  state=next;
  origin=label;
  put('message','');
  put('reply','');
  render();
}
$('reset').onclick=()=>{apply(plan(),'Example shift');studio.reset();};

$('ask').onsubmit=e=>{
  e.preventDefault();
  if(/^(?:grace[, ]+)?(?:edit scene|open studio|check (?:route|physics)|show scene)[.!]?$/i.test($('request').value.trim())){
    scene.pause();studio.focus();$('request').value='';put('reply','');return;
  }
  const stress=/^(?:grace[, ]+)?(?:run|generate|simulate|test) (8|100|500|1000) (?:synthetic )?(?:shifts|scenarios)[.!]?$/i.exec($('request').value.trim());
  if(stress){
    $('trial-count').value=stress[1];
    $('request').value='';
    put('reply','');
    lab.run();
    $('lab').scrollIntoView({block:'start'});
    return;
  }
  try {
    const next=askGrace(state,$('request').value);
    const changed=next.inputs.moves!==state.inputs.moves || next.inputs.shiftHours!==state.inputs.shiftHours;
    apply(next,!changed?origin:origin.startsWith('Imported')?'Imported · edited':state.evidence?'Reviewed video · edited':'Custom shift',ticket);
    $('request').value='';
    put('reply','Showing '+$('model').textContent+' for '+state.inputs.moves+' moves in '+state.inputs.shiftHours+' hours.');
    $('model').scrollIntoView({block:'nearest'});
  } catch(error){put('reply',error.message);}
};
let dispose;
$('record').onclick=()=>{
  scene.pause();
  dispose=mountCapture($('camera'),({evidence,...values},capture)=>{
    const next=plan({...state.inputs,...values},state.fleet,evidence);
    $('capture').close();
    const {file,tracks,method,...timing}=capture;
    apply(next,'Reviewed video',timing);
    studio.accepted(file,tracks,method,evidence);
  },state.inputs,mountLabeler);
  $('capture').showModal();
};
$('capture').onclose=()=>{dispose?.();dispose=null;};
for (const btn of document.querySelectorAll('.close,.close-form')) btn.onclick=()=>btn.closest('dialog').close();

const labels={
  distanceM:'One way (m)',loadKg:'Load with pallet (kg)',manualSec:'Manual cycle (s)',moves:'Moves per shift',
  shiftHours:'Shift length (h)',shiftsYear:'Shifts per year',laborUsd:'Loaded wage ($/h)',
  oversightPct:'Labor for oversight (%)',recoverablePct:'Freed payroll avoidable (%)',setupUsd:'Setup for fleet ($)',
  downtimePct:'Site downtime (%)',priceUsd:'Purchase per truck ($)',annualUsd:'Running cost per truck ($/yr)',
  speedMps:'Loaded speed (m/s)',pickSec:'Pickup (s)',dropSec:'Drop (s)',runtimeHours:'Active battery life (h)',chargeMin:'Recharge (min)'
};
const keys=['moves','shiftHours','shiftsYear','manualSec','distanceM','loadKg','laborUsd','oversightPct','recoverablePct','setupUsd','downtimePct'];
const group=(list,values,bounds,prefix='')=>'<div class="fields">'+list.map(k=>{
  const [lo,hi]=bounds[k];
  const step=['moves','shiftsYear','loadKg'].includes(k)?'1':'any';
  return '<label>'+labels[k]+'<input type="number" inputmode="decimal" required name="'+prefix+k+'" min="'+lo+
    '" max="'+(k==='speedMps'?values.maxSpeedMps:hi)+'" step="'+step+'" value="'+values[k]+'"></label>';
}).join('')+'</div>';
$('edit').onclick=$('rates').onclick=()=>{
  scene.pause();
  put('invalid','');
  $('fields').innerHTML=group(keys,state.inputs,limits)+'<h3>Forklift assumptions</h3><p class="note">Include power, support and maintenance in annual running cost.</p>'+
    state.fleet.map(p=>'<details><summary>'+modelName(p)+' · '+p.capacityKg+' kg</summary>'+
      group(Object.keys(profileLimits),p,profileLimits,p.id+'-')+'</details>').join('');
  $('settings').showModal();
  $('settings').scrollTop=0;
};
$('form').addEventListener('invalid',e=>{const d=e.target.closest('details');if(d)d.open=true;},true);
$('form').onsubmit=e=>{
  e.preventDefault();
  const data=new FormData(e.target);
  const values=(list,prefix='')=>Object.fromEntries(list.map(k=>[k,Number(data.get(prefix+k))]));
  const inputs=values(keys);
  const fleet=profiles.map(p=>({...p,...values(Object.keys(profileLimits),p.id+'-')}));
  const evidence=['manualSec','distanceM','loadKg'].every(k=>inputs[k]===state.inputs[k])?state.evidence:null;
  try {
    const next=plan(inputs,fleet,evidence);
    $('settings').close();
    apply(next,origin.startsWith('Imported')?'Imported · edited':evidence?'Reviewed video · edited':'Custom shift',evidence?ticket:null);
  } catch(error){put('invalid',error.message);}
};

$('save').onclick=()=>{
  saveJSON(pack(state),'Grace-Pallet-Study.json');
};
function reader(button,input,run,onError) {
  $(button).onclick=()=>$(input).click();
  $(input).onchange=async e=>{
    const file=e.target.files[0];
    if(!file)return;
    e.target.value='';
    const id=++readId;
    try {
      if(!file.size||file.size>32768)throw new Error();
      const data=JSON.parse(await file.text());
      if (id===readId) run(data);
    } catch {if(id===readId)onError();}
  };
}
reader('open','study-file',data=>{apply(reopen(data),'Imported · unverified');studio.reset();},
  ()=>put('message','Could not open that study. Choose a Grace pallet study under 32 KB. Your current plan is unchanged.'));
reader('external','external-file',data=>{
  const rows=benchmark(data);
  put('benchmark','Imported · unverified. Pallets per hour, mean ± 95% interval. '+rows.map(r=>r.size+' trucks: '+fmt(r.mean)+' ± '+fmt(r.ci95)+' ('+r.n+' runs)').join(' · '));
},()=>put('benchmark','Choose a Grace PalletYard benchmark under 32 KB.'));
for (const p of profiles) {
  const link=document.createElement('a');
  link.href=p.source;link.rel='noopener noreferrer';link.target='_blank';
  link.textContent=modelName(p)+' · '+p.capacityKg+' kg · '+p.maxSpeedMps+' m/s';
  $('sources').append(link);
}
render();
