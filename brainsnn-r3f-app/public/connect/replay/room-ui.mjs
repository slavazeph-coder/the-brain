import { element, download } from './ui.mjs';
import { roomSkills, exampleRoomStudy, planRoomStudy, readRoomStudy } from './room-study.mjs';
import { analyzeRoomVideo, proposeCuts, learnTrace, teachRoomSkills, recognizeRoomSkills } from './room-motion.mjs';
import { frameAt, roomView } from './room-player.mjs';

const names={towel:'Collect towel',waste:'Bagged waste',supplies:'Restock toiletries',
  pillow:'Set pillow',wipe:'Wipe counter',personal:'Guest item'};
const actions={towel:'Place the used towel in the linen hamper.',waste:'Move only the designated sealed bag to the waste cart.',
  supplies:'Take a fresh bottle from the cart to the vanity.',pillow:'Lift and align the pillow at the headboard.',
  wipe:'Follow the marked counter strip with the cloth.',personal:'Leave personal belongings untouched.'};
const holds={personal:'Guest property. Leave it untouched and alert housekeeping.',
  occupied:'Occupied room. Keep the entire lesson on hold.',blocked:'Access is blocked. Ask staff to check the room.',
  'check-area':'Unresolved item in the work area. Ask staff to check it first.',
  unsupported:'This hand profile cannot handle the material. Assign this step to staff.'};
const format=ms=>(ms/1000).toFixed(1)+' s';
const markup=`
<div class="room-top"><a href="#linen-demo">← Linen delivery</a><span class="kicker">Hotel · Room 101</span></div>
<div class="room-title">
  <div><h1 id="room-heading">Teach a humanoid to clean a room</h1>
  <p>Show Grace your routine. Check the steps and watch the rehearsal.</p></div>
  <div class="room-capture">
    <button id="room-record" class="primary">Record on iPhone</button>
    <button id="room-load">Open video</button>
    <button id="room-retry" hidden>Retry second take</button>
    <button id="room-reset" class="plain" hidden>Clear &amp; reset</button>
    <input type="file" id="room-camera" capture="environment" accept="video/*" hidden>
    <input type="file" id="room-file" accept="video/*,.mov,.mp4,.webm" hidden>
    <input type="file" id="room-next" accept="video/*,.mov,.mp4,.webm" hidden>
  </div>
</div>
<p id="room-notice" role="status"></p>
<section id="room-lab" class="panel" hidden aria-labelledby="room-lab-title">
  <div>
    <video id="room-video" controls playsinline muted preload="metadata" aria-label="Private demonstration"></video>
    <div id="room-grid" aria-hidden="true"></div>
    <p id="room-signal"></p>
  </div>
  <div>
    <h2 id="room-lab-title">Grace · Review the demonstration</h2>
    <p>Choose how many different actions you filmed. I’ll suggest cuts near pauses. Check each end time and name each action once, in order.</p>
    <label>Actions in the clip<select id="room-count"><option>1</option><option>2</option><option>3</option><option>4</option><option>5</option><option>6</option></select></label>
    <div id="room-marks"></div>
    <p id="room-rematch"></p>
    <label class="toggle"><input type="checkbox" id="room-confirm">I checked the labels and times. I have permission to use this clip.</label>
    <button id="room-learn" class="primary">Teach Grace this sequence</button>
    <p id="room-mark-error" role="alert"></p>
  </div>
</section>
<div id="room-ready">
  <div id="room-adjust" class="choices" hidden>
    <button id="room-edit">Edit steps</button><button id="room-compare">Try another take</button>
    <small>Keep the same camera angle. Grace will look for similar movement and ask you to verify each match.</small>
  </div>
  <div class="lesson-frame">
    <div class="lesson-stage">
      <div class="lesson-view">
        <div class="room-caption" id="room-source">Instructor · animated example</div>
        <div class="room-picture"><canvas id="room-teacher" aria-label="Example housekeeper"></canvas>
        <video id="room-replay" playsinline muted preload="auto" aria-label="Local video synchronized to rehearsal" hidden></video></div>
      </div>
      <div class="lesson-view">
        <div class="room-caption"><span id="room-render">Humanoid · simulation</span><button id="room-view">Close up</button></div>
        <div class="room-picture"><canvas id="room-canvas" aria-label="Room 101 humanoid rehearsal"></canvas>
        <span id="room-focus" class="room-badge"></span></div>
      </div>
    </div>
    <div class="room-transport">
      <button class="primary" id="room-play">Play lesson</button>
      <input type="range" min="0" step="1" value="0" id="room-scrub" aria-label="Demonstration time">
      <output id="room-time" for="room-scrub"></output>
      <select aria-label="Lesson playback speed" id="room-speed"><option value=".5">0.5×</option><option value="1" selected>1×</option><option value="2">2×</option><option value="4">4×</option></select>
    </div>
    <div id="room-skills" aria-label="Select a rehearsal step"></div>
  </div>
  <div class="room-report">
    <div>
      <h2><span class="pulse" aria-hidden="true"></span>Grace <span id="room-status" class="tag"></span></h2>
      <p id="room-decision" role="status"></p>
      <p id="room-advice"></p>
      <div class="choices"><button id="room-export">Download XIO review</button>
      <a href="https://www.xioai.co/replay#room-lesson" target="_blank" rel="noreferrer">Review in XIO Connect ↗</a></div>
    </div>
    <div class="room-controls">
      <label>Humanoid hands<select id="room-profile"><option value="full">Dexterous</option><option value="limited">Simple gripper</option></select></label>
      <label>Room condition<select id="room-condition"><option value="clear">Vacant</option><option value="personal">Item in work area</option><option value="occupied">Guest inside</option><option value="blocked">Access blocked</option></select></label>
      <small id="room-estimate"></small>
      <small>Only the reviewed actions, times, motion curves and simulated results go into the file. Open it in XIO Connect to compare with a supervised trial.</small>
    </div>
  </div>
</div>
<details><summary>What does Grace learn?</summary>
  <p class="room-info">Film one to six distinct actions in a vacant room with permission. Keep the phone still and avoid identifying details. Use 2–180 seconds of video up to 128 MiB. Try H.264 if your browser cannot read an iPhone MOV.</p>
  <p class="room-info">Grace uses local motion analysis to propose cuts. After your review she learns the order, pace and patterns of visual change. On a second take, she compares motion in 16 regions over time. A moving camera can mislead her. Check all suggestions.</p>
  <p class="room-info">The example instructor is animated. Your own video replaces that view. The fictional room, grasp poses and destinations are prebuilt. The replay follows the demonstration clock. Robot times are separate assumptions. Only a field trial can verify grasp quality, cleaning or labour savings.</p>
  <p class="room-info">Video and learned templates stay in this tab. Clearing, leaving the lesson or reloading removes them. Grace makes no paid model calls and sends no commands to equipment.</p>
</details>
<details id="worksite-lesson"></details>`;

export function attachRoomLesson(host) {
  host.innerHTML=markup;
  const get=id=>host.querySelector('#room-'+id);
  const set=(id,text)=>{get(id).textContent=text;};
  const teacher=get('teacher'), replay=get('replay'), video=get('video');
  const markRows=get('marks'), slider=get('scrub');
  let dead=false, controller, url, review, model, prior, lesson, studyInput, site;
  let view='wide', cursor=0, playing=false, raf=0, lastTick=0, previous=-1, draft=false;
  let rows=[], buttons=[], teacherRenderer;
  const usePlan=()=>{
    if(!dead) {
      set('render','Humanoid · plan view');
      get('view').hidden=true;
    }
  };
  const robot=roomView(get('canvas'),usePlan);
  teacherRenderer=roomView(teacher,usePlan);
  const settings=()=>({profile:get('profile').value,condition:get('condition').value});

  function pause(){
    cancelAnimationFrame(raf);playing=false;
    set('play',lesson && cursor>=lesson.durationMs?'Replay lesson':'Play lesson');
  }
  function paint(){
    if(!lesson||dead||get('ready').hidden)return;
    const frame=frameAt(lesson,cursor), step=lesson.steps[frame.index];
    robot.render({...frame,view});
    if (lesson.source==='sample') {
      teacherRenderer.render({...frame,teacher:true,view:'close',held:frame.skill==='personal',
        completed:lesson.steps.slice(0,frame.index).filter(s=>s.skill!=='personal').map(s=>s.skill)});
    } else if(replay.readyState>=1 && (!playing || !replay.seeking)) {
      const t=Math.min(cursor/1000,Math.max(0,replay.duration-.035));
      if(Math.abs(replay.currentTime-t)>(playing ? .065 : .002)) replay.currentTime=t;
    }
    slider.value=String(Math.round(cursor));
    set('time',format(cursor)+' / '+format(lesson.durationMs));
    if(previous!==frame.index){
      previous=frame.index;
      buttons.forEach((b,i)=>b.setAttribute('aria-pressed',String(i===frame.index)));
      get('focus').dataset.hold=String(frame.held);
      set('focus',frame.held?'Hold · '+holds[step.reason]:actions[step.skill]);
    }
  }
  const resize=new ResizeObserver(()=>paint());
  resize.observe(host.querySelector('.lesson-stage'));
  function tick(now){
    if(!playing||!lesson)return;
    cursor=Math.min(lesson.durationMs,cursor+Math.max(0,now-lastTick)*Number(get('speed').value));
    lastTick=now;
    paint();
    if(cursor>=lesson.durationMs)pause();
    else raf=requestAnimationFrame(tick);
  }
  replay.onseeked=()=>{
    if(!dead && !playing && lesson?.source==='local-video' && Number.isFinite(replay.duration)) {
      const t=Math.min(cursor/1000,Math.max(0,replay.duration-.035));
      if(Math.abs(replay.currentTime-t)>.08)replay.currentTime=t;
    }
  };
  function play(){
    if(!lesson)return;
    if(playing){pause();return;}
    if(cursor>=lesson.durationMs)cursor=0;
    playing=true;lastTick=performance.now();set('play','Pause lesson');
    raf=requestAnimationFrame(tick);
  }
  function seek(ms){cursor=ms;pause();paint();}
  slider.oninput=()=>seek(slider.valueAsNumber);
  get('play').onclick=play;
  get('view').onclick=()=>{view=view==='wide'?'close':'wide'; set('view',view==='wide'?'Close up':'Whole room');paint();};
  replay.onloadedmetadata=paint;
  const onVisibility=()=>{if(document.hidden)pause();};
  document.addEventListener('visibilitychange',onVisibility);

  function plan(){
    if(!studyInput)return;
    pause();
    lesson=studyInput.source==='sample'?exampleRoomStudy(settings().profile,settings().condition):
      planRoomStudy({...studyInput,...settings()});
    const sample=lesson.source==='sample';
    const {completed,held,simulationMs}=lesson.summary;
    draft=false; previous=-1;
    get('lab').hidden=true;
    get('ready').hidden=false;
    get('adjust').hidden=sample;
    get('reset').hidden=sample;
    get('retry').hidden=true;
    get('export').disabled=false;
    // The lazy renderer may have upgraded the original canvas in place.
    get('teacher').hidden=!sample;
    replay.hidden=sample;
    if(!sample&&replay.getAttribute('src')!==url)replay.src=url;
    set('source',sample?'Instructor · animated example':'Your video · local');
    set('status',completed+' simulated · '+held+' held');
    get('status').dataset.state=held?'hold':'ready';
    set('decision',sample?'I’ve mapped six example steps. Select one to inspect it, or use your own video to teach me a different sequence.':
      'I learned the timing and motion pattern of '+lesson.steps.length+' reviewed '+(lesson.steps.length===1?'action.':'actions.')+' Try a new recording to check what I recognize.');
    const reasons=[...new Set(lesson.steps.filter(s=>s.status==='hold').map(s=>s.reason))];
    set('advice',reasons.map(k=>holds[k]).join(' ')||'All selected steps can be rehearsed. The room still needs a human inspection.');
    const factor=lesson.profile==='full'?'1.2':'1.5';
    set('estimate','Demonstration '+format(lesson.durationMs)+' · modeled handling '+format(simulationMs)+
      ' at '+factor+'× the duration of supported steps. Excludes held work, walking and setup.');
    const list=get('skills');
    buttons=lesson.steps.map((s,i)=>{
      const b=element('button',names[s.skill]);
      b.dataset.hold=String(s.status==='hold');
      b.append(element('small',s.status==='hold'?'Staff review':format(s.startMs)+' – '+format(s.endMs)));
      b.onclick=()=>seek(s.startMs+Math.round(.42*(s.endMs-s.startMs)));
      b.dataset.skill=s.skill;
      return b;
    });
    list.replaceChildren(...buttons);
    slider.max=String(lesson.durationMs);
    cursor=Math.min(lesson.durationMs,cursor);
    paint();pause();
  }
  get('condition').onchange=get('profile').onchange=plan;
  get('export').onclick=()=>{
    if(lesson&&!draft)download('Grace-Room-101.json',readRoomStudy(lesson));
  };

  // Invalidate every derived decision as soon as a mark or source changes.
  function invalidate(){
    pause();draft=true;lesson=null;studyInput=null;model=null;
    get('ready').hidden=true;
    get('export').disabled=true;
    get('confirm').checked=false;
    get('retry').hidden=!prior;
    set('mark-error','');
  }
  function release(){
    controller?.abort();controller=null;
    for(const v of [video,replay]){v.pause();v.removeAttribute('src');v.load();}
    if(url)URL.revokeObjectURL(url);
    url=null; review=null;rows=[];prior=null;model=null;
    markRows.replaceChildren();get('grid').replaceChildren();
  }
  function reset(){
    invalidate(); release(); get('lab').hidden=true;
    set('notice','');set('rematch','');
    get('condition').value='clear';get('profile').value='full';
    studyInput={source:'sample'};
    cursor=0;
    plan();
  }
  function marks(n){
    invalidate();markRows.replaceChildren();rows=[];set('rematch','');
    try {
      const cuts=proposeCuts(review,n);
      const hints=prior?recognizeRoomSkills(prior,review,cuts):[];
      rows=cuts.slice(1).map((end,i)=>{
        const row=element('div','');row.className='room-marks';
        const select=document.createElement('select');
        select.add(new Option('Choose action',''));
        for(const skill of roomSkills)select.add(new Option(names[skill],skill));
        select.value=hints[i]?.skill??'';
        const mark=document.createElement('input');
        Object.assign(mark,{type:'number',min:'.5',step:'.001',max:String(review.durationSec),value:String(end/1000),readOnly:i===n-1});
        const jump=element('button','View');
        jump.setAttribute('aria-label','Preview step '+(i+1));
        jump.onclick=()=>{
          const start=i?rows[i-1].mark.valueAsNumber:0;
          if(Number.isFinite(start)){video.pause();video.currentTime=Math.max(0,Math.min(start,review.durationSec));}
        };
        const action=element('label','Step '+(i+1));action.append(select);
        const time=element('label','End (s)');time.append(mark);
        row.append(action,time,jump);markRows.append(row);
        return {select,mark};
      });
      if(prior)set('rematch',hints.filter(h=>h.skill).length+' of '+n+' motion patterns suggested from your earlier take. Check every label. Uncertain matches are blank.');
    } catch(e){set('mark-error',e.message);}
  }
  get('count').onchange=()=>marks(Number(get('count').value));
  markRows.oninput=e=>{
    invalidate();
    if(e.target.tagName==='INPUT'&&prior){
      rows.forEach(({select})=>{select.value='';});
      set('rematch','Timing changed. Label the revised steps again.');
    }
  };
  get('edit').onclick=()=>{
    invalidate();get('lab').hidden=false;
    get('lab').scrollIntoView({block:'nearest'});
  };
  get('learn').onclick=()=>{
    try{
      if(!rows.length||!review)throw Error('Choose fewer steps or try a different recording.');
      if(!get('confirm').checked)throw Error('Check the labels, times and permission first.');
      const used=new Set();
      let start=0;
      const steps=rows.map(({select,mark})=>{
        const end=Math.round(mark.valueAsNumber*1000);
        if(!select.value||used.has(select.value))throw Error('Name each action once. For repeats use separate recordings.');
        used.add(select.value);
        const span={skill:select.value,startMs:start,endMs:end,trace:learnTrace(review,start,end)};
        start=end;
        return span;
      });
      const next={source:'local-video',durationMs:Math.round(review.durationSec*1000),steps};
      planRoomStudy({...next,...settings()});
      model=teachRoomSkills(review,steps);
      prior=null;studyInput=next;
      video.pause();cursor=0;set('notice','');plan();
      get('ready').scrollIntoView({block:'nearest'});
    }catch(e){set('mark-error',e.message);}
  };
  async function load(file,compare){
    if(!file||dead)return;
    const last=compare?(model||prior):null;
    const count=compare?Number(get('count').value):1;
    invalidate();release();prior=last;
    get('retry').hidden=!prior;
    controller=new AbortController();
    const {signal}=controller;
    get('lab').hidden=true;get('reset').hidden=false;
    set('notice','Grace is checking the clip on this device…');
    try {
      const result=await analyzeRoomVideo(file,{signal,onProgress:f=>{
        if(!signal.aborted)set('notice','Learning motion on this device · '+Math.round(f*100)+'%');
      }});
      if(signal.aborted||dead)return;
      review=result;
      url=URL.createObjectURL(file);video.src=url;
      get('grid').replaceChildren(...result.motion.map(value=>{
        const bar=element('i','');bar.style.height=Math.max(4,Math.sqrt(value)*100)+'%';return bar;
      }));
      set('signal',result.sampleCount+' local samples · '+format(result.durationSec*1000)+'. Taller bars show more movement, including camera shake.');
      set('notice','');get('lab').hidden=false;get('count').value=String(count);marks(count);
    }catch(e){if(!signal.aborted)set('notice',e.message);}
  }
  for(const [button,field] of [['record','camera'],['load','file'],['compare','next']]){
    get(button).onclick=()=>{pause();get(field).click();};
    get(field).onchange=e=>{
      const file=e.target.files[0];e.target.value='';
      load(file,field==='next');
    };
  }
  get('retry').onclick=()=>get('next').click();
  get('reset').onclick=reset;
  const worksite=host.querySelector('#worksite-lesson');
  import('./worksite-lesson.mjs').then(({attachWorksiteLesson})=>{
    if(!dead)site=attachWorksiteLesson(worksite);
  }).catch(()=>{if(!dead)worksite.hidden=true;});
  const query=new URLSearchParams(location.search);
  for(const [key,field] of [['roomHand','profile'],['roomState','condition']]){
    const value=query.get(key);
    if(query.getAll(key).length===1 && [...get(field).options].some(opt=>opt.value===value))get(field).value=value;
  }
  studyInput={source:'sample'};
  plan();
  return {dispose(){
    dead=true;pause();release();resize.disconnect();site?.reset();
    document.removeEventListener('visibilitychange',onVisibility);
    teacherRenderer.dispose();robot.dispose();
    host.replaceChildren();
  }};
}
