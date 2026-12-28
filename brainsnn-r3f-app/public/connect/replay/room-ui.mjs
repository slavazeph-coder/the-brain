import { attachNarration, attachSavings, costMarkup } from './room-guide.mjs';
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
<div class="room-intro">
  <div class="room-title">
    <div class="row"><div class="grace-name"><span class="pulse" aria-hidden="true"></span>Grace · Your guide</div>
      <button id="room-listen" class="plain" aria-pressed="false" hidden>Hear guide</button></div>
    <h1 id="room-heading" tabindex="-1">Teach a humanoid to clean a room</h1>
    <p id="room-intro">I’ll help you film one task, try two humanoids in 3D and estimate what your hotel could save.</p>
    <div class="room-steps" aria-label="Walkthrough steps" role="group">
      <button id="room-go-record">1 · Record</button>
      <button id="room-go-test">2 · Test in 3D</button>
      <button id="room-go-cost">3 · Savings</button>
    </div>
  </div>
  <figure>
    <video id="room-film" playsinline preload="none" controls width="910" height="512"
      aria-label="The jobs that take hands, animated concept film" poster="/media/jobs-that-take-hands.jpg" src="/media/jobs-that-take-hands.mp4">
      <track kind="captions" src="/media/jobs-that-take-hands.vtt" srclang="en" label="English">
      <a href="/media/jobs-that-take-hands.mp4">Watch the film</a>
    </video>
    <figcaption>The jobs that take hands · Concept film · 0:58</figcaption>
  </figure>
</div>
<section class="room-recording" aria-labelledby="room-record-title">
  <div>
    <div class="kicker">01 / Record</div>
    <h2 id="room-record-title" tabindex="-1">Show me one housekeeping task</h2>
    <p id="room-instructions">With permission, prop your iPhone in a vacant room. Keep hands and objects in view. Try moving a towel to the hamper. Pause between actions and avoid faces and guest details.</p>
    <small>1–6 different actions · 2–180 seconds · up to 128 MiB · Your clip stays in this tab.</small>
  </div>
  <div class="room-capture">
    <button id="room-record" class="primary">Record on iPhone</button>
    <button id="room-load">Open video</button>
    <button id="room-example">Use the hotel example →</button>
    <button id="room-retry" hidden>Retry second take</button>
    <button id="room-reset" class="plain" hidden>Clear &amp; reset</button>
    <input type="file" id="room-camera" capture="environment" accept="video/*" hidden>
    <input type="file" id="room-file" accept="video/*,.mov,.mp4,.webm" hidden>
    <input type="file" id="room-next" accept="video/*,.mov,.mp4,.webm" hidden>
  </div>
</section>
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
  <section class="room-testing" aria-labelledby="room-test-title">
    <div class="row">
      <div>
        <div class="kicker">02 / 3D rehearsal</div>
        <h2 id="room-test-title" tabindex="-1">Try the same task with two humanoids</h2>
      </div>
      <button id="room-to-cost">See potential savings ↓</button>
    </div>
    <p class="grace-line"><strong>Grace</strong> <span id="room-hint"></span></p>
    <div class="room-pair" aria-label="Simulated humanoids" role="group">
      <button data-unit="full" id="room-full"><strong>Dexterous</strong>Articulated fingers<small></small></button>
      <button data-unit="limited" id="room-limited"><strong>Simple gripper</strong>Two jaws<small></small></button>
    </div>
  </section>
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
      <div class="choices"><button id="room-other">Switch humanoid</button>
      <button id="room-savings-link" class="primary">Estimate savings →</button></div>
    </div>
    <div class="room-controls">
      <label>Selected humanoid<select id="room-profile"><option value="full">Dexterous</option><option value="limited">Simple gripper</option></select></label>
      <label>Room condition<select id="room-condition"><option value="clear">Vacant</option><option value="personal">Item in work area</option><option value="occupied">Guest inside</option><option value="blocked">Access blocked</option></select></label>
      <small id="room-estimate"></small>
      <small>Illustrative profiles in a prebuilt room. No real equipment is controlled.</small>
    </div>
  </div>
  ${costMarkup}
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
  let dead=false, controller, url, review, model, prior, lesson, studyInput, site, freshClip=false;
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
  const showSavings = attachSavings(get);
  const guide = attachNarration(get, ()=>{video.pause();pause();});
  const profileKeys = ['full','limited'];
  function focusStep(id, prompt) {
    const heading = get(id);
    get('film').pause();video.pause();
    pause();
    heading.focus({preventScroll:true});
    heading.scrollIntoView({block:'start'});
    guide.say(get(prompt).textContent + (prompt==='cost-guide' ? ' '+get('insight').textContent : ''));
  }
  const toTest = () => focusStep('test-title','hint');
  const toCost = () => focusStep('cost-title','cost-guide');
  get('go-record').onclick=()=>focusStep('record-title','instructions');
  get('go-test').onclick=get('example').onclick=get('back').onclick=toTest;
  get('go-cost').onclick=get('savings-link').onclick=get('to-cost').onclick=toCost;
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
    guide.stop();
    get('film').pause();
    if(cursor>=lesson.durationMs)cursor=0;
    playing=true;lastTick=performance.now();set('play','Pause lesson');
    raf=requestAnimationFrame(tick);
  }
  function seek(ms){cursor=ms;pause();paint();}
  slider.oninput=()=>seek(slider.valueAsNumber);
  get('play').onclick=play;
  get('view').onclick=()=>{view=view==='wide'?'close':'wide'; set('view',view==='wide'?'Close up':'Whole room');paint();};
  replay.onloadedmetadata=paint;
  video.onplay=()=>{get('film').pause();guide.stop();};
  const onVisibility=()=>{if(document.hidden){pause();guide.stop();}};
  document.addEventListener('visibilitychange',onVisibility);

  function rehearsal(profile) {
    const condition = get('condition').value;
    return studyInput.source==='sample' ? exampleRoomStudy(profile,condition) :
      planRoomStudy({...studyInput,profile,condition});
  }
  function updateProfiles(newRecording) {
    const examples = {};
    for (const key of profileKeys) {
      const unit = get(key);
      examples[key] = rehearsal(key);
      const {completed,held} = examples[key].summary;
      unit.setAttribute('aria-pressed', String(key === lesson.profile));
      unit.querySelector('small').textContent = completed+' simulated · '+held+' held';
    }
    const other = lesson.profile==='full'?'limited':'full';
    const label = get(other).querySelector('strong').textContent;
    get('other').textContent = 'Try '+label;
    const different = examples.full.steps.find((step,i)=>step.status!==examples.limited.steps[i].status);
    const prompt = different ? 'Compare “'+names[different.skill]+'”. I’ve left that step to staff for the simple gripper.' :
      lesson.summary.completed ? 'Both profiles can rehearse the same steps. Check the different handling times below.' :
      'I’ve held all steps for staff. Check the room condition and any guest items.';
    set('hint', prompt+' Press Play and switch humanoids to compare the same moment.');
    showSavings(lesson,newRecording);
  }
  function choose(profile) {
    if(!studyInput || draft)return;
    get('profile').value=profile;
    plan();
    get('film').pause();
    guide.say(get(profile).querySelector('strong').textContent+'. '+get('status').textContent+'. '+get('advice').textContent);
  }
  for(const key of profileKeys) get(key).onclick=()=>choose(key);
  get('other').onclick=()=>{
    choose(lesson.profile==='full'?'limited':'full');
    get('play').focus({preventScroll:true});
    host.querySelector('.lesson-frame').scrollIntoView({block:'start'});
  };
  function plan(newRecording=false){
    if(!studyInput)return;
    pause();
    lesson=rehearsal(get('profile').value);
    updateProfiles(newRecording);
    get('go-test').disabled=get('go-cost').disabled=false;
    const sample=lesson.source==='sample';
    const {completed,held,simulationMs}=lesson.summary;
    draft=false; previous=-1;
    get('lab').hidden=true;
    get('ready').hidden=false;
    get('adjust').hidden=sample;
    get('reset').hidden=sample;
    get('example').hidden=!sample;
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
  get('condition').onchange=()=>plan();
  get('profile').onchange=()=>choose(get('profile').value);
  get('export').onclick=()=>{
    if(lesson&&!draft)download('Grace-Room-101.json',readRoomStudy(lesson));
  };

  // Invalidate every derived decision as soon as a mark or source changes.
  function invalidate(){
    pause();draft=true;lesson=null;studyInput=null;model=null;
    get('ready').hidden=true;
    get('go-test').disabled=get('go-cost').disabled=true;
    get('example').hidden=true;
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
    guide.stop();
    invalidate(); release(); get('lab').hidden=true;
    set('notice','');set('rematch','');
    get('condition').value='clear';get('profile').value='full';
    studyInput={source:'sample'};
    cursor=0;
    plan(true);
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
      video.pause();cursor=0;set('notice','');plan(freshClip);freshClip=false;
      toTest();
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
      freshClip=true;review=result;
      url=URL.createObjectURL(file);video.src=url;
      get('grid').replaceChildren(...result.motion.map(value=>{
        const bar=element('i','');bar.style.height=Math.max(4,Math.sqrt(value)*100)+'%';return bar;
      }));
      set('signal',result.sampleCount+' local samples · '+format(result.durationSec*1000)+'. Taller bars show more movement, including camera shake.');
      set('notice','');get('lab').hidden=false;get('count').value=String(count);marks(count);
      get('lab').scrollIntoView({block:'start'});
      guide.say('I found movement in your clip. Check the actions, their names and end times. Then confirm your review to try both humanoids.');
    }catch(e){if(!signal.aborted)set('notice',e.message);}
  }
  for(const [button,field] of [['record','camera'],['load','file'],['compare','next']]){
    get(button).onclick=()=>{pause();guide.stop();get('film').pause();get(field).click();};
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
    dead=true;pause();guide.dispose();release();resize.disconnect();site?.reset();
    document.removeEventListener('visibilitychange',onVisibility);
    teacherRenderer.dispose();robot.dispose();
    host.replaceChildren();
  }};
}
