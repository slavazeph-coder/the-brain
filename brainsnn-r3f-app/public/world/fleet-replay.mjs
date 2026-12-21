/** Local display only. Inputs are chronological, clipped queryReplay intervals
 * for one floor and one layout. Never join across an unobserved interval. */
export function fleetRuns(intervals) {
  const robots = new Map();
  for (const interval of intervals) {
    const {robot,startMs,endMs} = interval;
    if (!robots.has(robot)) robots.set(robot,[]);
    const runs = robots.get(robot);
    let run = runs.at(-1);
    if (!run || run.endMs !== startMs) {
      run = {startMs,endMs,intervals:[]};
      runs.push(run);
    }
    run.endMs = endMs;
    run.intervals.push(interval);
  }
  return robots;
}

function point(s,t) {
  const fraction = (t-s.startMs)/(s.endMs-s.startMs);
  return {x:s.x+(s.endX-s.x)*fraction, z:s.z+(s.endZ-s.z)*fraction};
}

const wakeMs = 5000;
export function fleetFrame(run,elapsedMs,reduced=false) {
  if (!Number.isFinite(elapsedMs)) throw Error('Use a finite elapsed time.');
  const {intervals,startMs,endMs} = run;
  const time = Math.max(startMs,Math.min(endMs,startMs+elapsedMs));
  let lo=0, hi=intervals.length-1;
  while (lo<hi) {
    const mid = (lo+hi)>>>1;
    if (intervals[mid].endMs<=time) lo=mid+1;
    else hi=mid;
  }
  const s = intervals[lo], ended = time===endMs;
  const trail = [];
  if (!reduced) {
    // The wake follows actual corners. Bound work even for millisecond logs.
    const cutoff = time-wakeMs;
    for (let i=lo;i>=0 && i>lo-96 && intervals[i].endMs>cutoff;i--) {
      const part=intervals[i];
      if (part.speedMps===0) continue;
      const stop = Math.min(time,part.endMs);
      let left = Math.max(cutoff,part.startMs);
      while (left<stop) {
        const right = Math.min(stop,left+125);
        trail.push({a:point(part,left),b:point(part,right),strength:(right-cutoff)/wakeMs});
        left=right;
      }
    }
  }
  return {...point(s,time),time,ended,trail,
    speedMps:ended ? null : s.speedMps,
    heading:ended || !s.speedMps ? null : Math.atan2(s.endZ-s.z,s.endX-s.x),
    state:ended ? 'Run ended' : s.state};
}

function draw(canvas,frame,projectX,projectZ) {
  const ctx=canvas.getContext('2d');
  ctx.clearRect(0,0,canvas.width,canvas.height);
  ctx.save();
  ctx.lineCap='round';
  // A narrow dark edge keeps the wake legible against bright heatmap cells.
  for (const edge of [true,false]) {
    ctx.strokeStyle=edge ? '#06131f' : '#9dffff';
    for (const {a,b,strength} of frame.trail) {
      ctx.beginPath();
      ctx.moveTo(projectX(a.x),projectZ(a.z));
      ctx.lineTo(projectX(b.x),projectZ(b.z));
      ctx.globalAlpha=.05+.95*strength;
      ctx.lineWidth=(edge ? 6 : 1)+11*strength;
      ctx.stroke();
    }
  }
  ctx.globalAlpha=1;
  ctx.translate(projectX(frame.x),projectZ(frame.z));
  if (matchMedia('(max-width:610px)').matches) ctx.scale(1.2,1.2);
  ctx.beginPath();
  ctx.arc(0,0,18,0,2*Math.PI);
  ctx.lineWidth=4;
  ctx.strokeStyle='#f3ffff';
  ctx.fillStyle='#06131f';
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle='#7cfcff';
  ctx.beginPath();
  if (frame.heading===null) ctx.arc(0,0,7,0,2*Math.PI);
  else {
    ctx.rotate(frame.heading);
    ctx.moveTo(13,0); ctx.lineTo(-10,-10); ctx.lineTo(-5,0); ctx.lineTo(-10,10);
    ctx.closePath();
  }
  ctx.fill();
  ctx.restore();
}

function clock(ms) {
  return Math.floor(ms/60000)+':'+((ms%60000)/1000).toFixed(3).padStart(6,'0');
}

export function bindFleetReplay(onToggle) {
  const get = id=>document.getElementById('replay'+(id ? '-'+id : ''));
  const panel=get(), layer=get('layer'), play=get('play'), slider=get('time');
  const chooser=get('robot'), runNumber=get('run'), search=get('search');
  const previous=get('prev'), next=get('next');
  const motion=matchMedia('(prefers-reduced-motion: reduce)');
  const help=get('help').textContent;
  let tracks, runs, run, localTime, projectX, projectZ, bounds, elapsed=0, request=null;

  function pause() {
    if (request!==null) cancelAnimationFrame(request);
    request=null;
    play.textContent='Play';
  }
  function drawAt(offset) {
    if (!run || !projectX || !panel.open) return;
    const frame=fleetFrame(run,offset,motion.matches);
    const total=run.endMs-run.startMs;
    elapsed=frame.time-run.startMs;
    slider.value=String(elapsed);
    const timeLabel=clock(elapsed)+' / '+clock(total);
    slider.setAttribute('aria-valuetext',timeLabel);
    get('clock').textContent=timeLabel;
    get('speed').textContent=frame.ended ? '—' :
      frame.speedMps>0 && frame.speedMps<.01 ? '<0.01 m/s' : frame.speedMps.toFixed(2)+' m/s';
    get('state').textContent=frame.state+' · '+localTime.format(frame.time);
    draw(layer,frame,projectX,projectZ);
    if (frame.ended) pause();
  }
  function selectRun() {
    pause();
    const n=runNumber.valueAsNumber;
    run=runs?.[n-1];
    previous.disabled=!run || n===1;
    next.disabled=!run || n===runs.length;
    layer.hidden=!run;
    play.disabled=!run || motion.matches;
    slider.disabled=!run;
    if (!run) {
      slider.value='0';
      slider.removeAttribute('aria-valuetext');
      get('clock').textContent=get('speed').textContent='';
      get('state').textContent=runs ? 'Choose a run from 1 to '+runs.length+'.' : 'No matching robot.';
      return;
    }
    slider.max=String(run.endMs-run.startMs);
    elapsed=0;
    drawAt(0);
  }
  function selectRobot() {
    runs=tracks.get(chooser.value);
    get('count').textContent='of '+(runs?.length||0);
    runNumber.disabled=!runs || runs.length===1;
    runNumber.max=String(runs?.length||1);
    runNumber.value='1';
    selectRun();
  }
  function listRobots() {
    // Bound select size for large imports. Exact matches are always reachable.
    const term=search.value;
    const ids=[];
    if (tracks.has(term)) ids.push(term);
    for (const id of tracks.keys()) {
      if (id!==term && id.includes(term)) ids.push(id);
      if (ids.length===200) break;
    }
    chooser.replaceChildren(...ids.map(id=>new Option(id,id)));
    chooser.disabled=!ids.length;
    selectRobot();
  }
  function updateMotion() {
    pause();
    get('help').textContent=motion.matches ? 'Reduced motion is on. Use the slider to inspect positions. '+help : help;
    play.disabled=!run || motion.matches;
    drawAt(elapsed);
  }
  play.onclick=()=>{
    if (request!==null) return pause();
    if (!run || motion.matches || !panel.open || document.hidden) return;
    if (elapsed===run.endMs-run.startMs) drawAt(0);
    const start=performance.now()-elapsed;
    play.textContent='Pause';
    function tick(now) {
      if (motion.matches || !run || !panel.open || document.hidden) return pause();
      drawAt(Math.max(elapsed,Math.floor(now-start)));
      if (request!==null) request=requestAnimationFrame(tick);
    }
    request=requestAnimationFrame(tick);
  };
  slider.oninput=()=>{ pause(); drawAt(slider.valueAsNumber); };
  search.oninput=listRobots;
  chooser.onchange=selectRobot;
  runNumber.oninput=selectRun;
  previous.onclick=()=>{ runNumber.stepDown(); selectRun(); };
  next.onclick=()=>{ runNumber.stepUp(); selectRun(); };
  panel.ontoggle=onToggle;
  motion.addEventListener('change',updateMotion);
  document.addEventListener('visibilitychange',()=>{ if (document.hidden) pause(); });
  window.addEventListener('pagehide',pause);

  function clear() {
    pause();
    tracks=runs=run=projectX=projectZ=bounds=localTime=undefined;
    layer.hidden=get('controls').hidden=get('empty').hidden=true;
    search.value='';
    chooser.replaceChildren();
    layer.getContext('2d').clearRect(0,0,layer.width,layer.height);
  }
  function load(intervals,timeZone) {
    tracks=fleetRuns(intervals);
    get('empty').hidden=tracks.size!==0;
    if (!tracks.size) return;
    bounds=[Infinity,Infinity,-Infinity,-Infinity];
    for (const {x,z,endX,endZ} of intervals) {
      bounds[0]=Math.min(bounds[0],x,endX); bounds[1]=Math.min(bounds[1],z,endZ);
      bounds[2]=Math.max(bounds[2],x,endX); bounds[3]=Math.max(bounds[3],z,endZ);
    }
    localTime=new Intl.DateTimeFormat('en-CA',{timeZone,month:'short',day:'numeric',year:'numeric',
      hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',timeZoneName:'short'});
    get('controls').hidden=false;
    get('search-label').hidden=tracks.size<=200;
    listRobots();
    updateMotion();
  }
  return {clear,load,pause,
    includeBounds(include) {
      if (bounds) { include(bounds[0],bounds[1]); include(bounds[2],bounds[3]); }
    },
    project(X,Z) {
      projectX=X; projectZ=Z;
      drawAt(elapsed);
    }};
}
