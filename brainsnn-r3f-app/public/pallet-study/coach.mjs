import {cohort,learn,cycleEstimate,readApprovals,approve,revoke,forgetAll} from './learning.mjs';
import {names,tenth} from './labels.mjs';

const el=id=>document.getElementById(id);
const say=(id,value)=>{el(id).textContent=value;};
const explain=method=>({'sam-qwen':'SAM + Qwen',motion:'Motion estimates',manual:'Manual marks'}[method]);
const failure='History is unavailable. Check private browsing or local storage permissions. Simulation still works.';

export function saveJSON(data,filename){
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
  link.download=filename;
  document.body.append(link);link.click();link.remove();
  setTimeout(()=>URL.revokeObjectURL(link.href),30000);
}
function timeline(e){
  const entries=el('phases');
  entries.replaceChildren();
  say('review-source',explain(e.annotation?.method??'manual'));
  const steps=e.annotation?.actions??[
    {label:'out',startSec:e.startSec,endSec:e.dropSec},
    {label:'return',startSec:e.dropSec,endSec:e.endSec},
  ];
  for(const step of steps){
    const span=document.createElement('span');
    span.className='phase '+step.label;
    span.textContent=(names[step.label]??'Pickup to drop')+' · '+tenth(step.endSec-step.startSec)+' s';
    entries.append(span);
  }
}
export function mountCoach(useCycle){
  let candidate=null,records=[],settings={},epoch=0,saving=false;
  const consent=el('consent');
  const channel=typeof BroadcastChannel==='function'?new BroadcastChannel('grace-pallet-refresh'):null;
  const today=new Intl.DateTimeFormat(undefined,{dateStyle:'short',timeStyle:'short'});
  const confirmIf=async (prompt,fn)=>{
    if(!confirm(prompt))return;
    try {await fn();channel?.postMessage('refresh');await refresh();say('history-note','History updated. Future estimates use the remaining observations.');}
    catch {say('history-note',failure);}
  };
  function permission(){
    const known=candidate && records.some(r=>r.id===candidate.id);
    el('permission').hidden=!candidate||known;
    consent.checked=false;
    el('approve').disabled=true;
    say('learn-note',known?'Approved for learning on this device.':candidate?'':'This study cannot add to learning history.');
  }
  function history(){
    const cases=cohort(records,settings);
    const cycle=cycleEstimate(cases);
    say('run-count',records.length+' approved');
    say('typical',cycle?
      cases.length+' matching runs · median '+cycle.seconds+' s · median absolute deviation '+cycle.deviation+' s.':
      'No approved runs match '+settings.distanceM+' m and '+settings.loadKg+' kg. Record and review a real move to get started.');
    const notes=['motion','sam-qwen'].map(method=>{
      const m=learn(cases,method);
      if(!m.count)return '';
      if(!m.tested)return explain(method)+' · 1 example. Timing corrections need at least 3 matching runs.';
      return explain(method)+' · '+m.tested+' predictions scored against later reviews. Mean boundary error '+m.rawMAE+' s before and '+m.trialMAE+' s with trial corrections. '+
        (m.bias.some(v=>v!==0)?'Validated corrections active.':'Original suggestions retained.');
    }).filter(Boolean);
    say('validation',notes.join(' '));
    el('use-history').hidden=!cycle || cycle.count<3;
    el('use-history').onclick=()=>{if(cycle?.count>=3)useCycle(cycle.seconds);};
    el('export-runs').hidden=el('forget').hidden=!records.length;
    const list=el('runs');list.replaceChildren();
    for(const r of [...records].reverse()){
      const row=document.createElement('div');
      const label=document.createElement('span');
      label.textContent=today.format(r.approvedAt)+' · '+r.distanceM+' m · '+r.loadKg+' kg · '+r.seconds+' s · '+explain(r.method);
      const remove=document.createElement('button');remove.className='text';remove.textContent='Remove';
      remove.onclick=()=>confirmIf('Remove this approval and recalculate future estimates?',()=>revoke(r.id));
      row.append(label,remove);list.append(row);
    }
  }
  async function refresh(){
    const current=++epoch;
    try {
      const next=await readApprovals();
      if(current!==epoch)return;
      records=next;
      history();permission();
    } catch {
      if(current!==epoch)return;
      records=[];history();el('permission').hidden=true;el('forget').hidden=false;
      say('history-note',failure);
      say('learn-note',failure);
    }
  }
  if(channel)channel.onmessage=()=>refresh();
  consent.onchange=()=>{el('approve').disabled=!candidate||!consent.checked||saving;};
  el('approve').onclick=async()=>{
    const pending=candidate;
    if(!pending||!consent.checked||saving)return;
    saving=true;el('approve').disabled=true;
    try{
      await approve(pending,consent.checked);
      channel?.postMessage('refresh');
      await refresh();
    }catch(e){
      if(candidate===pending) say('learn-note',e instanceof DOMException?failure:e.message);
    }finally{saving=false;consent.onchange();}
  };
  el('forget').onclick=()=>confirmIf('Remove all approved pallet runs and reset future timing corrections on this site?',forgetAll);
  el('open-history').onclick=()=>{
    el('history').open=true;
    el('history').scrollIntoView({block:'start'});
  };
  el('export-runs').onclick=()=>saveJSON({
    schema:'brainsnn.pallet.training.v1',source:'operator-reviewed',principal:'Grace',
    runs:records.map(({id,approvedAt,...run})=>run)
  },'Grace-Approved-Timings.json');
  let revision=0;
  return async function render(state,ticket){
    const pending=++revision;
    settings=state.inputs;candidate=null;
    el('review-run').hidden=!state.evidence;
    if(state.evidence)timeline(state.evidence);
    el('permission').hidden=true;
    say('learn-note',ticket?'Preparing local review…':'This study cannot add to learning history.');
    let simulated=false;
    if(ticket && state.evidence){
      const id=await ticket.identity;
      if(pending!==revision)return;
      simulated=id==='synthetic';
      if(id && !simulated)candidate={source:'capture',id,suggested:ticket.suggested,evidence:state.evidence,
        distanceM:settings.distanceM,loadKg:settings.loadKg};
    }
    await refresh();
    if(pending===revision && ticket && !candidate)say('learn-note',simulated?'Synthetic Blender clip. Do not use compressed timing for savings. Learning is disabled.':'Could not identify the recording. Learning is disabled for this move.');
  };
}
