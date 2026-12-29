import {runScenarios,replayScenario} from './scenarios.mjs';
import {dataset} from './dataset.mjs';
import {createScene} from './scene.mjs';
import {modelName,option,usd} from './study.mjs';
import {saveJSON} from './coach.mjs';

const $=id=>document.getElementById(id);
const put=(id,text)=>{$(id).textContent=text;};
const clock=s=>[Math.floor(s/3600),Math.floor(s/60)%60,Math.floor(s)%60].map(v=>String(v).padStart(2,'0')).join(':');
const idOf=r=>r.id+'-'+r.size;

export function mountLab(pauseMain) {
  let base,job,batch,expanded=false,scene,playing=false,manifest;
  function cancel() {
    job?.abort();job=null;
    $('progress').hidden=true;
    put('generate','Run scenarios');
  }
  function reset(state){
    cancel();base=state;batch=null;
    $('results').hidden=true;
    if($('trial').open)$('trial').close();
    put('lab-message','');
  }
  function inspect(key,index){
    if(!batch)return;
    pauseMain();
    const select=$('case');
    select.replaceChildren();
    for(let i=0;i<batch.count;i++)select.add(new Option(String(i+1),String(i)));
    select.value=String(index);
    const fleet=$('case-fleet');
    fleet.replaceChildren();
    for(const r of base.rows)fleet.add(new Option(r.size+' × '+modelName(r.profile),option(r)));
    fleet.value=key;
    $('trial').showModal();
    if(!scene)scene=createScene($('test-view'),frame=>{
      playing=frame.playing;
      put('test-play',playing?'Ⅱ':'▶');
      $('test-play').setAttribute('aria-label',playing?'Pause':'Play');
      $('test-seek').max=String(frame.duration);
      $('test-seek').value=String(frame.time);
      $('test-seek').setAttribute('aria-valuetext',clock(frame.time));
      put('test-clock',clock(frame.time));
      put('case-action',frame.completed+' delivered · '+frame.loaded+' carrying · '+frame.waiting+' waiting');
    });
    replay();
  }
  function replay(){
    const trial=replayScenario(base.inputs,base.fleet,batch.seed,Number($('case').value));
    const row=trial.rows.find(r=>option(r)===$('case-fleet').value);
    put('trial-title',trial.title);
    put('case-info',trial.inputs.distanceM+' m · '+trial.inputs.loadKg+' kg · '+row.completed+' / '+trial.inputs.moves+
      ' automated · '+row.unmet+' manual'+(row.eligible?' · '+usd(row.savingsUsd)+' annual savings · '+usd(row.net3yrUsd)+' three-year net':''));
    const none=!row.eligible||!row.events.length;
    put('test-hold',row.reason||'No activity this shift.');
    $('test-hold').hidden=!none;
    for(const id of ['test-play','test-speed','test-seek'])$(id).disabled=none;
    scene.speed(Number($('test-speed').value));
    scene.setScenario(row);
    const disruption=row.events.find(e=>e.cause);
    $('jump').hidden=!disruption;
    $('jump').onclick=()=>{scene.pause();scene.seek(disruption.start);};
    if(disruption)$('jump').onclick();
    manifest=null;
    try {
      manifest=dataset(trial,row);
      put('truth-note','Save one synthetic pickup and return with exact action times for the Blender renderer. Move '+manifest.move+' · truck '+(manifest.truck+1)+'.');
    } catch(e) {put('truth-note',e.message);}
    $('truth').disabled=!manifest;
  }
  $('case').onchange=$('case-fleet').onchange=replay;
  $('test-play').onclick=()=>playing?scene.pause():scene.play();
  $('test-seek').oninput=()=>{const t=Number($('test-seek').value);scene.pause();scene.seek(t);};
  $('test-speed').onchange=()=>scene.speed(Number($('test-speed').value));
  $('trial').onclose=()=>{scene?.destroy();scene=null;manifest=null;};
  document.addEventListener('visibilitychange',()=>{if(document.hidden)scene?.pause();});
  $('truth').onclick=()=>{if(manifest)saveJSON(manifest,'Grace-Synthetic-Move.json');};
  function title(t){return t.size+' × '+modelName(base.fleet.find(p=>p.id===t.id));}
  function render(){
    const list=$('summary-table');list.replaceChildren();
    for(const r of batch.summary.slice(0,expanded?12:3)){
      const row=document.createElement('div');row.className='lab-row';
      const name=document.createElement('strong');name.textContent=title(r);
      const coverage=document.createElement('span');coverage.textContent=r.coveragePct+'% coverage';
      const bar=document.createElement('meter');
      bar.max=batch.count;bar.value=r.covered;bar.setAttribute('aria-label','Shifts fully covered');
      coverage.append(bar);
      const money=document.createElement('span');
      money.textContent=r.eligibleCount?usd(r.meanSavingsUsd)+' / yr · '+usd(r.meanNet3yrUsd)+' net in 3 yrs':'No eligible shifts';
      const worst=document.createElement('button');worst.className='text';worst.textContent='Worst case '+(r.worstIndex+1)+' ›';
      worst.onclick=()=>inspect(idOf(r),r.worstIndex);
      row.append(name,coverage,money,worst);list.append(row);
    }
    put('all-fleets',expanded?'Show top three':'Show all 12 fleets');
    $('results').hidden=false;
  }
  $('browse').onclick=()=>inspect(option(base.current),0);
  $('all-fleets').onclick=()=>{expanded=!expanded;render();};
  $('run-tests').onsubmit=event=>{
    event.preventDefault();
    if(job){cancel();put('lab-message','Test cancelled. No partial ranking was saved.');return;}
    run();
  };
  for(const id of ['trial-count','trial-seed'])$(id).oninput=()=>reset(base);
  async function run(count=Number($('trial-count').value)){
    reset(base);pauseMain();
    const current=job=new AbortController();
    const seed=Number($('trial-seed').value);
    if($('trial-seed').value==='') {cancel();put('lab-message','Enter a seed first.');return;}
    $('progress').hidden=false;$('progress').max=count;$('progress').value=0;
    put('generate','Cancel tests');
    put('lab-message','Grace is comparing 12 fleets…');
    try {
      const result=await runScenarios(base.inputs,base.fleet,{count,seed,signal:current.signal,
        onProgress:n=>{if(job===current)$('progress').value=n;}});
      if(job!==current)return;
      batch=result;expanded=false;
      const best=batch.summary[0];
      const coverage=title(best)+' covered '+best.covered+' of '+count+' synthetic shifts.';
      let advice='Keep manual coverage. No fleet covered all cases with a positive average three-year net.';
      if(best.covered===count && best.meanNet3yrUsd>0)advice='Grace would test this fleet first.';
      if(!best.covered) advice='No fleet completed a full shift. Check the load, time and demand.';
      put('lab-message',coverage+' '+advice+' Seed '+seed+'.');
      render();
    }catch(e){if(job===current)put('lab-message',e.message);}
    finally{if(job===current)cancel();}
  }
  return {reset,run};
}
