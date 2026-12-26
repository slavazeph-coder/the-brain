import { download, element, usd } from './ui.mjs';
import { workforceDefaults } from '../../continuity/workforce.mjs';
import { compareWorkforce, jobFor, publicExercise, workforcePacket, workforceQuery } from './workforce-plan.mjs';
import { crossingPlayer } from './crossing.mjs';
import { readMotion } from './human-motion.mjs';
import { makeFloor } from './workforce-view.mjs';

const clock = seconds => Math.floor(Math.round(seconds)/60) + ':' + String(Math.round(seconds)%60).padStart(2,'0');
const fmt = seconds => (seconds/60).toFixed(1) + ' min';
const position = station => station==='pickup' ? 'pickup' : 'the relay';

export function attachWorkforce(host) {
  const get = key => host.querySelector('[data-'+key+']');
  const set = (key,text) => { get(key).textContent=text; };
  const player=crossingPlayer(get);
  const form=get('input'), fields=form.elements, slider=get('scrub');
  let plan, site, study, draw, clip, fileVersion=0, mode='trial', time=0, last=0, raf=0;
  let savedSpeed;
  function assign(input) {
    for (const [key,value] of Object.entries(input)) fields.namedItem(key).value=String(value);
  }
  function paint() {
    if (!study) return;
    const shift=study[mode];
    draw(study,mode,time);
    set('progress',shift.jobs.filter(j=>j.delivered<=time).length+' / '+study.job.trips+' delivered');
    set('time',clock(time));
    slider.value=String(time/duration()*1000);
    slider.setAttribute('aria-valuetext',clock(time));
  }
  function pause() {
    cancelAnimationFrame(raf);raf=0;last=0;set('play','Play shift');
  }
  function duration() {return Math.max(...study[mode].jobs.map(j=>j.returned));}
  function tick(now) {
    if(last) time=Math.min(duration(),time+(now-last)*.012);
    last=now;paint();
    if(time>=duration()) pause();
    else raf=requestAnimationFrame(tick);
  }
  function restart() {
    pause();
    const queue=study[mode].events.find(e=>e.enter>e.arrival);
    get('jump').disabled=!queue;
    time=Math.min(shiftStart(),duration());
    paint();
  }
  function shiftStart() {
    const first=study[mode].events[0];
    const mid = first.start+(first.arrival-first.start)*.55;
    const guest = study.waves.find(w=>w.start>=mid && w.end<first.arrival);
    return guest ? (guest.start+guest.end)/2 : mid;
  }
  get('play').onclick=()=>{
    if (raf) return pause();
    if (time>=duration()) time=0;
    set('play','Pause shift');raf=requestAnimationFrame(tick);
  };
  slider.oninput=()=>{pause();time=slider.valueAsNumber/1000*duration();paint();};
  get('jump').onclick=()=>{
    const event=study[mode].events.find(e=>e.enter>e.arrival);
    if (event) {pause();time=(event.arrival+event.enter)/2;paint();}
  };
  const modes=host.querySelectorAll('[data-mode]');
  for(const button of modes) button.onclick=()=>{
    mode=button.dataset.mode;
    for (const b of modes) b.setAttribute('aria-pressed',String(b===button));
    restart();
  };
  window.addEventListener('pagehide',()=>{pause();player.pause();});
  document.addEventListener('visibilitychange',()=>{ if (document.hidden) {pause();player.pause();} });
  function present() {
    const {result,baseline,trial,suggested,input,job}=study;
    set('verdict',result.status==='hold'?'Deadline missed':'Deadline met');
    get('verdict').dataset.state=result.status==='hold'?'hold':'ready';
    set('reason',result.reason+(plan.status==='hold'?' The original one-way plan remains on hold.':''));
    const change=suggested && (suggested.robots!==input.robots || suggested.station!==input.station);
    set('advice',suggested ? 'The smallest fleet that meets the deadline uses '+suggested.robots+
      (suggested.robots===1?' robot':' robots')+' at '+position(suggested.station)+'. The last load arrives after '+
      fmt(suggested.result.elapsedSeconds)+'.' : 'Even six robots miss the deadline at both stations. Recheck the goal and preparation time.');
    get('try').hidden=!change;
    if (change) set('try','Try '+suggested.robots+(suggested.robots===1?' robot':' robots')+' at '+position(suggested.station));
    const rows=host.querySelector('tbody');
    rows.replaceChildren();
    for(const [label,metric] of [
      ['By '+job.targetMinutes+' min',s=>s.completed+' / '+job.trips],
      ['Last delivery',s=>fmt(s.elapsed)],['Staff time',s=>(s===baseline?result.baselineMinutes:result.staffMinutes).toFixed(2)+' min'],
      ['Queue delays',s=>s.conflicts+' · '+s.wait.toFixed(1)+' s'],['Active cost',s=>usd(s.cost)]
    ]) {
      const row=element('tr',''), heading=element('th',label);
      heading.scope='row';
      row.append(heading,element('td',metric(baseline)),element('td',metric(trial)));
      rows.append(row);
    }
    set('economics',Math.abs(result.savedMinutes).toFixed(1)+' staff minutes '+(result.savedMinutes>=0?'freed':'added')+
      ' and '+usd(Math.abs(result.netUsd))+(result.netUsd>=0?' less':' more')+' in estimated active costs across all '+job.trips+' deliveries.'+
      (trial.cost>plan.config.budget ? ' Above the original '+usd(plan.config.budget)+' budget.' : ''));
    const eligible=publicExercise(plan,site);
    get('save').disabled=!eligible;
    set('limit',eligible?'15-minute demo file. Includes the speed setting, never the motion clip.':'Only the original hotel goal and floor can be shared. Reset the hotel demo to export.');
    restart();
  }
  function calculate() {
    pause();study=null;get('save').disabled=true;
    set('error','');get('findings').hidden=true;
    try {
      const input = Object.fromEntries(Object.keys(workforceDefaults).map(key=>[key,key==='station'?fields.station.value:fields.namedItem(key).valueAsNumber]));
      study=compareWorkforce(plan,input);
      get('findings').hidden=false;
      get('floor').closest('figure').hidden=false;
      present();
    } catch(e) {
      set('error',e.message);set('verdict','Check inputs');set('limit','');
      get('floor').closest('figure').hidden=true;
    }
  }
  form.onsubmit=e=>e.preventDefault();
  form.oninput=e=>{if (e.target===fields.walkSpeed) savedSpeed=undefined; calculate();};
  get('try').onclick=()=>{const {robots,station}=study.suggested;assign({robots,station});calculate();};
  get('save').onclick=()=>{
    try { download('BrainSNN-workforce.json',workforcePacket(plan,site,study,Date.now())); }
    catch(e) {set('error',e.message);get('save').disabled=true;}
  };

  function removeMotion() {
    player.clear();fileVersion++;clip=null;get('clip').hidden=true;get('remove').hidden=true;set('clip-error','');
    if (savedSpeed!==undefined) fields.walkSpeed.value=savedSpeed;
    savedSpeed=undefined;
  }
  get('remove').onclick=()=>{removeMotion();calculate();};
  get('open').onclick=()=>get('file').click();
  get('motion').ontoggle=()=>{if(!get('motion').open) player.pause();};
  get('speed').onclick=()=>{
    if (!clip?.usable) return;
    savedSpeed ??= fields.walkSpeed.value;
    fields.walkSpeed.value=String(clip.speedMps);calculate();
  };
  get('file').onchange=()=>{
    const file=get('file').files[0];get('file').value='';
    if (file) loadClip(file);
  };
  get('example').onclick=()=>loadClip(null);
  async function loadClip(file) {
    removeMotion();calculate();
    const request=fileVersion, example=!file;
    try {
      if (!file) {
        const res = await fetch(new URL('./example-crossing.json',import.meta.url));
        if (!res.ok) throw new Error('The sample walk is unavailable.');
        file = await res.blob();
      }
      if(file.size>12*1024*1024) throw new Error('Use a motion file up to 12 MiB.');
      const text=await file.text();
      if(request!==fileVersion) return;
      clip=readMotion(JSON.parse(text));
      get('clip').hidden=false;get('remove').hidden=false;
      set('id',clip.source+' · '+clip.jointNames.length+' joints · '+clip.jointsM.length+' frames · '+clip.digest.slice(0,12));
      set('description',(clip.authored?'Authored test motion. ':'')+
        (clip.profile?clip.profile.source+' profile · '+clip.profile.garments.join(', ')+'. Scaled skeleton only. ':'')+
        clip.durationS.toFixed(2)+' s · '+(clip.heightM?clip.heightM+' m · ':'')+
        (clip.speedMps===null?'In-place motion. Keep the speed assumption.':clip.speedMps+' m/s.'+(clip.usable?'':' Outside the walking range.'))+
        ' Synthetic input. Source and solver unverified.');
      set('activation',clip.motor?'Experimental activation, mean '+clip.motor.meanActivation.toFixed(3)+
        ', peak '+clip.motor.peakActivation.toFixed(3)+'. Excluded from staffing and safety decisions.':'No muscle estimates.');
      get('speed').disabled=!clip.usable;player.load(clip,example);
    } catch(e) {set('clip-error',e instanceof SyntaxError?'Invalid motion JSON.':e.message);}
  }
  try { assign(workforceQuery(location.search)); } catch {assign(workforceDefaults);set('clip-error','Ignoring invalid workforce link.');}
  return {update(next,source,changed) {
    pause();player.pause();study=null;plan=next;site=source;
    if (changed) {removeMotion();assign(workforceDefaults);}
    get('stop').hidden=true;get('ready').hidden=true;get('save').disabled=true;
    try {
      const job=jobFor(plan);
      draw=makeFloor(get('floor'),plan,!!source);
      set('source',(source?'Site estimate':'Fictional hotel')+' · '+job.distance.toFixed(1)+' m each way · '+
        job.trips+' deliveries in '+job.targetMinutes+' min · '+usd(job.hourlyCost)+'/staff hour · '+usd(job.robotHourlyCost)+'/robot hour');
      get('ready').hidden=false;calculate();
    } catch(e) {
      set('verdict','On hold');get('verdict').dataset.state='hold';set('source','');
      get('stop').hidden=false;set('stop',e.message);
    }
  }};
}
