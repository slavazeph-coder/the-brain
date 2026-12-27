// Separate site, separate demonstration. Hotel labels, templates and room
// geometry have no authority here. The drawing is a schematic, never a map.
import {analyzeRoomVideo, learnTrace, proposeCuts} from './room-motion.mjs';
import {element} from './ui.mjs';

const jobs = {
  stage: ['Stage bricks', 'Pallet', 'Staging bay'],
  sort: ['Sort packaging', 'Packaging', 'Recycling'],
  clear: ['Collect light debris', 'Light debris', 'Debris bin'],
  hazard: ['Flag unknown material', 'Unknown', 'Staff review'],
};
const conditions = {
  clear: 'Clear demonstration bay',
  blocked: 'Staging lane blocked',
  occupied: 'Worker in the bay',
};
const sample = {
  durationSec:20, sampleCount:21,
  motion:[.02,.09,.2,.07,.04,0,.04,.09,.08,.04,0,.01,.06,.15,.12,.02,0,.12,.03,.01],
};
const marks = [0,6000,11000,17000,20000];
const sampleSteps = Object.keys(jobs).map((skill,i) => ({skill,startMs:marks[i],endMs:marks[i+1]}));

export function exampleWorksiteLesson(condition = 'clear') {
  return plan(sample,sampleSteps,condition,'sample');
}

export function reviewWorksiteLesson(review, steps, condition, confirmed) {
  if (confirmed !== true || review?.reviewRequired !== true ||
      typeof review.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(review.sha256)) {
    throw Error('Review a new recording for this worksite.');
  }
  return plan(review,steps,condition,'local-video');
}

function plan(review, steps, condition, source) {
  if (typeof condition !== 'string' || !Object.hasOwn(conditions,condition) || !Array.isArray(steps) || steps.length < 1 || steps.length > 4) {
    throw Error('Choose the bay condition and one to four actions.');
  }
  let edge = 0, simMs = 0, heldMs = 0, stop = condition !== 'clear';
  const rows = [];
  for (const row of steps) {
    if (!row || typeof row.skill !== 'string' || !Object.hasOwn(jobs,row.skill) || row.startMs !== edge) {
      throw Error('Name each action in order, with no gaps or overlaps.');
    }
    const {skill,startMs,endMs} = row;
    const trace = learnTrace(review,startMs,endMs);
    stop ||= skill === 'hazard';
    const duration = endMs - startMs;
    const modeledMs = stop ? 0 : Math.round(duration * 1.3);
    if (stop) heldMs += duration;
    simMs += modeledMs;
    edge = endMs;
    rows.push({skill,startMs,endMs,trace,modeledMs,held:stop});
  }
  if (edge !== Math.round(review.durationSec * 1000)) throw Error('Cover the entire demonstration.');
  return {principal:'Grace',source,condition,steps:rows,durationMs:edge,simMs,heldMs,
    simulationOnly:true,hardwareAuthorized:false};
}

export function worksitePosition(step, fraction) {
  if (step.held) return 0;
  const index = Math.max(0, Math.min(1,fraction)) * 11;
  const i = Math.min(10,Math.floor(index));
  return (step.trace[i] + (step.trace[i+1] - step.trace[i]) * (index-i)) / 1000;
}

const seconds = ms => Number((ms/1000).toFixed(3)) + ' s';
function button(text, action) {
  const node = element('button',text);
  node.type='button';
  node.onclick=action;
  return node;
}
function field(title, control) {
  const label = element('label',title);
  label.append(control);
  return label;
}
function select(pairs) {
  const node = element('select','');
  for (const [key,label] of pairs) node.add(new Option(label,key));
  return node;
}
function group(className, ...children) {
  const node = element('div','');
  node.className=className;
  node.append(...children);
  return node;
}

export function attachWorksiteLesson(host) {
  let review, lesson, pending, url, animation, current, edits = [];
  const condition = select(Object.entries(conditions));
  const source = element('span','');
  source.className='tag';
  const message = element('p','');
  message.setAttribute('role','status');
  const file = element('input','');
  file.type='file';
  file.accept='video/mp4,video/quicktime,video/webm,.mov';
  const video = element('video','');
  video.muted = video.playsInline = video.controls = true;
  video.setAttribute('aria-label','Local worksite demonstration');
  const count = select([1,2,3,4].map(n=>[n,n===1?'One step':n+' steps']));
  const list = group('ws-edits');
  const confirm = button('Confirm steps and simulate',simulate);
  confirm.className='primary';
  const editor = group('ws-editor',video,field('Actions shown',count),
    element('small','Set each end time in seconds. Grace suggests pauses. Check the clip and label each action.'),list,confirm);
  const result = group('ws-result');
  const steps = group('ws-steps');
  const outcome = element('p','');
  const origin = element('span',''), destination = element('span','');
  const marker = element('i','');
  const path = group('ws-path',marker);
  const lane = group('ws-lane',origin,path,destination);
  const caption = element('strong','');
  const scrub = element('input','');
  Object.assign(scrub,{type:'range',min:0,max:1000,value:0});
  scrub.setAttribute('aria-label','Worksite step progress');
  const play = button('Play',toggle);
  const clock = element('span','');
  result.append(outcome,steps,caption,lane,group('ws-play',play,scrub,clock),
    element('small','The schematic follows the demonstrated pace with a 30% allowance for handling. This assumption does not estimate savings or authorize equipment.'));
  const setup = group('ws-setup',field('Simulated conditions',condition),
    field('Choose a worker video',file),
    element('small','Use a permitted, steady recording of a controlled bay, 2–180 seconds, up to 128 MiB. Frames stay in this tab.'),
    button('Clear clip and load example',()=>reset(false)),editor);
  host.append(element('summary','Try a second setting · Brick staging and site cleanup'),
    group('row',element('h3','Grace at the job site'),source),
    element('p','Teach a separate routine for this site. Video supplies timing. You identify the material. Unknown items and occupied or blocked areas stop the simulation.'),
    message,group('ws-grid',setup,result));

  function stop() {
    cancelAnimationFrame(animation);
    animation = null;
    play.textContent='Play';
  }
  function clearResult() {
    stop();
    lesson = current = null;
    result.hidden=true;
    steps.replaceChildren();
    message.textContent='';
  }
  function forgetClip() {
    pending?.abort();
    pending = review = null;
    video.pause();
    if (url) {
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
      url = null;
    }
    file.value='';
    editor.hidden=true;
    edits=[];
    list.replaceChildren();
    clearResult();
  }
  function reset(close=true) {
    forgetClip();
    if (close) host.open=false;
    condition.value='clear';
    count.value='1';
    source.textContent='Illustrative example';
    show(exampleWorksiteLesson());
  }
  function draw() {
    const position = worksitePosition(current,scrub.valueAsNumber/1000);
    marker.style.left=(position*100)+'%';
    clock.textContent=current.held?'Held':seconds(Math.round(scrub.valueAsNumber * current.modeledMs / 1000));
  }
  function toggle() {
    if (animation != null) return stop();
    if (!current || current.held) return;
    video.pause();
    if (scrub.valueAsNumber===1000) scrub.value='0';
    const start = performance.now() - scrub.valueAsNumber * current.modeledMs / 1000;
    play.textContent='Pause';
    function tick(now) {
      scrub.valueAsNumber=Math.max(0,Math.min(1000, (now-start)*1000/current.modeledMs));
      draw();
      if (scrub.valueAsNumber===1000) stop();
      else animation=requestAnimationFrame(tick);
    }
    animation=requestAnimationFrame(tick);
  }
  function inspect(index) {
    stop();
    current=lesson.steps[index];
    const [name,start,end] = jobs[current.skill];
    Array.from(steps.children).forEach((b,i)=>b.setAttribute('aria-pressed',String(i===index)));
    const reason = lesson.condition === 'clear' ? 'Unknown material' : conditions[lesson.condition];
    caption.textContent=current.held ? reason+'. Grace paused for the site lead.' :
      name+' · '+seconds(current.endMs-current.startMs)+' shown / '+seconds(current.modeledMs)+' modeled';
    lane.dataset.hold=String(current.held);
    lane.dataset.work=current.skill;
    origin.textContent=start;
    destination.textContent=current.held?'No move':end;
    play.disabled=scrub.disabled=current.held;
    scrub.value='0';
    if (review && video.readyState>=1) {
      video.pause();
      video.currentTime=current.startMs/1000;
    }
    draw();
  }
  function show(plan) {
    clearResult();
    lesson=plan;
    outcome.textContent='Demonstration '+seconds(plan.durationMs)+' · Simulated '+seconds(plan.simMs)+
      ' · Held for staff '+seconds(plan.heldMs)+' of the demonstration';
    plan.steps.forEach((step,i)=>{
      const item=button((i+1)+'. '+jobs[step.skill][0]+(step.held?' · Hold':''),()=>inspect(i));
      steps.append(item);
    });
    result.hidden=false;
    inspect(0);
  }
  function simulate() {
    clearResult();
    let edge=0;
    try {
      const timed=edits.map(({action,end})=>{
        const startMs=edge;
        edge=Math.round(end.valueAsNumber*1000);
        return {skill:action.value,startMs,endMs:edge};
      });
      show(reviewWorksiteLesson(review,timed,condition.value,true));
    } catch (e) {message.textContent=e.message;}
  }
  function suggest() {
    clearResult();
    list.replaceChildren();
    edits=[];
    confirm.disabled=true;
    const n = Number(count.value);
    try {
      const cuts=proposeCuts(review,n);
      for(let i=0;i<n;i++) {
        const action=select([['','Choose action'],...Object.entries(jobs).map(([k,v])=>[k,v[0]])]);
        const end=element('input','');
        Object.assign(end,{type:'number',min:0,step:0.001,value:cuts[i+1]/1000,readOnly:i===n-1});
        const row=group('ws-edit',field('Action '+(i+1),action),field('End (s)',end));
        if(!end.readOnly) row.append(button('Mark',()=>{
          video.pause();
          end.value=video.currentTime.toFixed(3);
          clearResult();
        }));
        edits.push({action,end});
        list.append(row);
      }
      confirm.disabled=false;
    } catch(e) {message.textContent=e.message;}
  }
  count.onchange=suggest;
  list.oninput=clearResult;
  condition.onchange=()=>{
    if (review) clearResult();
    else if (lesson) show(exampleWorksiteLesson(condition.value));
  };
  video.onplay=stop;
  scrub.oninput=()=>{stop();draw();};
  host.addEventListener('toggle',()=>{
    if (!host.open) {stop();video.pause();}
  });
  file.onchange=async()=>{
    const clip=file.files[0];
    if (!clip) return;
    forgetClip();
    const job = pending = new AbortController();
    source.textContent='Local video';
    message.textContent='Reading this clip…';
    try {
      const data=await analyzeRoomVideo(clip,{signal:job.signal,onProgress:p=>{
        if (pending===job) message.textContent='Reading this clip · '+Math.floor(p*100)+'%';
      }});
      if (pending!==job) return;
      review=data;
      url=URL.createObjectURL(clip);
      video.src=url;
      editor.hidden=false;
      count.value='1';
      suggest();
    } catch(e) {
      if (pending===job) {forgetClip();source.textContent='No clip';message.textContent=e.message;}
    } finally {
      if (pending===job) pending=null;
    }
  };
  reset(false);
  return {reset:()=>reset(true)};
}
