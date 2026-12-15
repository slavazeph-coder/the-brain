import {project,transformPoint} from './dock-fit.mjs';
import {drawDock,viewMatrix} from './dock-view.mjs';
import {dockExample,examplePoses} from './dock-example.mjs';
import {mountSetup} from './dock-setup.mjs';
import {trackClip,seek} from './dock-tracker.mjs';
import {DOCK_SCHEMA,MAX_INPUT,motionCsv} from './dock-analysis.mjs';
import {sha256} from './operational-twin.mjs';

const fixed = (n, unit, digits=2) => Number.isFinite(n) ? n.toFixed(digits)+' '+unit : '—';
const option = t => new Option(t.id,t.id);
const markup = `
<div class="dc-head">
  <h2>Loading dock replay</h2>
  <div class="dc-row"><button id="dc-example" class="dc-subtle">Load example</button><button id="dc-new">Use a local clip</button></div>
</div>
<details id="dc-setup" class="dc-expand" hidden><summary>Camera and object setup</summary><div id="dc-form"></div></details>
<div id="dc-state" role="status"></div>
<div id="dc-review" hidden>
  <div class="dc-info"><span class="dc-source" id="dc-origin"></span>
    <label>Inspect <select id="dc-track"></select></label></div>
  <div class="dc-pair">
    <figure class="dc-card"><figcaption class="dc-top"><span id="dc-source-title">Camera landmarks</span><span id="dc-quality"></span></figcaption>
      <canvas width="960" height="540" id="dc-camera" aria-label="Camera view with observed landmarks and fitted model points"></canvas></figure>
    <figure class="dc-card"><figcaption class="dc-top"><span>3D reconstruction</span><span id="dc-location"></span></figcaption>
      <canvas width="960" height="540" id="dc-scene" aria-label="Estimated positions and movement trails in the dock"></canvas></figure>
  </div>
  <div class="dc-transport">
    <button id="dc-play">Play</button><input type="range" id="dc-time" min="0" value="0" step="1" aria-label="Sample frame">
    <output id="dc-clock" for="dc-time"></output>
    <select id="dc-rate" aria-label="Replay speed"><option value=".5">½×</option><option value="1" selected>1×</option><option value="2">2×</option></select>
    <select id="dc-view" aria-label="3D viewpoint"><option value="angle">Angled view</option><option value="top">Top view</option><option value="right">Right view</option></select>
  </div>
  <div class="dc-pair">
    <div class="dc-card"><div class="dc-top"><span>Ground speed</span><strong class="dc-value" id="dc-speed"></strong></div>
      <div class="dc-chart"><canvas width="960" height="125" id="dc-velocity" aria-label="Speed over time"></canvas></div></div>
    <div class="dc-card"><div class="dc-top"><span>Matching landmarks</span><strong class="dc-value" id="dc-count"></strong></div>
      <div class="dc-chart"><canvas width="960" height="125" id="dc-coverage" aria-label="Inlier count over time"></canvas></div></div>
  </div>
  <div class="dc-metrics">
    <div class="dc-metric"><span>Distance tracked</span><strong id="dc-distance"></strong></div>
    <div class="dc-metric"><span>Time observed</span><strong id="dc-seconds"></strong></div>
    <div class="dc-metric"><span>Below 0.1 m/s</span><strong id="dc-still"></strong></div>
    <div class="dc-metric"><span>Frames fitted</span><strong id="dc-accepted"></strong></div>
  </div>
  <div id="dc-bays"></div>
  <p class="dc-note" id="dc-audit"></p>
</div>
<details class="dc-expand" id="dc-files">
  <summary>Import observations or attach matching video</summary>
  <p class="dc-note">Open saved observations or detections in the BrainSNN dock format. Attach the original clip to review the points over the video. The clip stays on this device.</p>
  <div class="dc-evidence">
    <label>Keypoints JSON · 8 MiB max<input id="dc-input" type="file" accept=".json,application/json"></label>
    <label>Matching clip · 128 MiB max<input id="dc-video" type="file" accept="video/*" disabled></label>
  </div>
</details>
<details class="dc-expand" id="dc-exports" hidden>
  <summary>Download observations, motion data or a World Replay</summary>
  <div class="dc-evidence">
    <button id="dc-source" class="dc-subtle">Observations JSON</button>
    <button id="dc-report" class="dc-subtle">Analysis JSON</button>
    <button id="dc-csv" class="dc-subtle">Motion CSV</button>
  </div>
  <p id="dc-digest" class="dc-note"></p>
  <div id="dc-registered">
    <label class="dc-review"><input id="dc-scale" type="checkbox"> I checked the camera controls, scale and object dimensions against site measurements.</label>
    <div class="dc-evidence"><button id="dc-world" disabled>Export reviewed 4D tracks</button><a href="/world/?open=world-replay" target="_blank" rel="noopener">Open World Replay</a></div>
  </div>
</details>
<p class="dc-note">Dots are observations. Rings show fitted points. Red marks are rejected. Gaps mean the object could not be placed. Bay time counts intervals with the object centre in the same bay at both ends. Estimates are for review only.</p>
<div id="dc-work" class="dc-row" hidden><span id="dc-progress" role="status"></span><button id="dc-stop" class="dc-subtle">Cancel</button></div>`;

function solve(input,signal,reviewed=false) {
  return new Promise((resolve,reject)=>{
    signal.throwIfAborted();
    const worker = new Worker(new URL('./dock-worker.mjs',import.meta.url),{type:'module'});
    function finish(data,error) {
      signal.removeEventListener('abort',abort);
      worker.terminate();
      if (error) reject(error); else resolve(data);
    }
    const abort = () => finish(null,signal.reason);
    signal.addEventListener('abort',abort,{once:true});
    worker.onmessage = ({data}) => finish(data,data.error ? Error(data.error) : null);
    worker.onerror = () => finish(null,Error('The dock analysis worker could not finish.'));
    worker.postMessage({input,reviewed});
  });
}

function drawGraph(canvas, samples, idx, value, max, color) {
  const c = canvas.getContext('2d'), w=canvas.width, h=canvas.height;
  const start=samples[0].t, span=samples.at(-1).t-start;
  const x = s => 6+(w-12)*(s.t-start)/span;
  const y = s => h-10-(h-20)*value(s)/max;
  c.clearRect(0,0,w,h);
  c.fillStyle='#273443';
  for (const f of [0,.5,1]) c.fillRect(0,9+(h-20)*f,w,2);
  c.beginPath();
  c.strokeStyle=color;
  c.lineWidth=3;
  let connected=false;
  for (const s of samples) {
    if (value(s) == null) {connected=false;continue;}
    if (connected && s.speedMps!==null) c.lineTo(x(s),y(s));
    else c.moveTo(x(s),y(s));
    connected=true;
  }
  c.stroke();
  const current = samples[idx];
  c.fillStyle='#e4eef9';
  c.fillRect(x(current)-1,0,2,h);
  if (value(current)!=null) {
    c.fillStyle=color;
    c.beginPath();c.arc(x(current),y(current),7,0,Math.PI*2);c.fill();
  }
}

function dockCamera(dock,mode) {
  const {width:w,depth:d}=dock;
  const target = [w/2,d/2,.3], scale = Math.max(w/12,d/8,.65);
  const offset = mode==='top' ? [0,-.01,20] : [mode==='right'?7.5:-7.5,-14,7.7];
  const eye = target.map((n,i)=>n+scale*offset[i]);
  const base = viewMatrix(eye,target,1);
  let f = 1150;
  for (const x of [0,w]) for (const y of [0,d]) for (const z of y ? [0,3.5] : [0]) {
    const [u,v] = project(base,[x,y,z]);
    f = Math.min(f,440/Math.abs(u-480),246/Math.abs(v-270));
  }
  const matrix = viewMatrix(eye,target,f);
  return p => project(matrix,p);
}

function cameraOverlay(canvas,input,report,index,video,example) {
  const ctx=canvas.getContext('2d'), {dock,tracks,width,height,frames}=input;
  const projection = p => project(report.camera.matrix,p);
  const frame=frames[index];
  const ratio = Math.min(960/width,540/height), ox=(960-width*ratio)/2, oy=(540-height*ratio)/2;
  ctx.fillStyle='#102333';ctx.fillRect(0,0,960,540);
  if (example) {
    drawDock(ctx,{dock,tracks,poses:examplePoses(frame.t),labels:false,project:projection});
    ctx.fillStyle='#002e4140';ctx.fillRect(0,0,960,540);
  } else if (video) {
    if (video.seeking || video.readyState < 2) return;
    ctx.drawImage(video,ox,oy,width*ratio,height*ratio);
  } else {
    ctx.fillStyle='#172f42';ctx.fillRect(ox,oy,width*ratio,height*ratio);
  }
  const mark = ([u,v],size,color,fill) => {
    ctx.beginPath();ctx.arc(ox+ratio*u,oy+ratio*v,size,0,Math.PI*2);
    ctx.lineWidth=2;
    if (fill) {ctx.fillStyle=color;ctx.fill();ctx.strokeStyle='#0c2334';}
    else ctx.strokeStyle=color;
    ctx.stroke();
  };
  for (const b of dock.bays) {
    const corners = [[-1,0],[-1,1],[1,1],[1,0]].map(([s,a]) => projection([b.x+s*b.width/2,dock.depth-a*b.depth,0]));
    if (!corners.every(Boolean)) continue;
    ctx.beginPath();
    for (const [u,v] of corners) ctx.lineTo(ox+ratio*u,oy+ratio*v);
    ctx.closePath();ctx.lineWidth=2;ctx.strokeStyle='#95f9f6';ctx.stroke();
  }
  tracks.forEach((track,i)=>{
    const sample=report.results[i].samples[index];
    const obs = frame.observations.find(o=>o.id===track.id);
    if (!obs) return;
    const color=track.kind==='forklift'?'#ffcb47':'#67ffdc';
    obs.keypoints.forEach((p,j)=>{
      if (!p) return;
      const valid=sample.raw?.inliers.includes(j);
      if (valid) mark(projection(transformPoint(sample.raw,track.model[j])),8,color,false);
      mark(p,4,valid?color:'#ff776d',true);
    });
  });
}

export function mountDock(host, download) {
  host.innerHTML=markup;
  const el = id => host.querySelector('#dc-'+id);
  const put = (id,value) => { el(id).textContent=value; };
  let input, report, media, mediaUrl, example=false, controller, setup;
  let index=0, playing=false, raf=0, startTime, startT, pendingSeek;
  function message(text,bad=false) {
    put('state',text);
    el('state').dataset.error=String(bad);
  }
  function pause() {
    playing=false;cancelAnimationFrame(raf);
    media?.pause();put('play','Play');
  }
  function release() {
    pause();
    if (media) {
      pendingSeek?.abort();pendingSeek=null;
      media.removeAttribute('src');media.load();
      URL.revokeObjectURL(mediaUrl);
      media=null;
    }
  }
  function clear() {
    release();
    report=input=null;
    el('review').hidden=el('exports').hidden=true;
    el('video').disabled=true;
    el('scale').checked=false;el('world').disabled=true;
  }
  async function task(label,operation) {
    if (controller) throw Error('Finish or cancel the current analysis first.');
    pause();
    controller=new AbortController();
    const {signal}=controller;
    put('progress',label);
    el('work').hidden=false;
    for (const k of ['input','example','video','new','world','scale']) el(k).disabled=true;
    message('');
    try { await operation(signal); }
    catch (error) {
      message(signal.aborted ? 'Cancelled.' : error.message,!signal.aborted);
      if (!signal.aborted) throw error;
    } finally {
      controller=null;
      el('work').hidden=true;
      for (const k of ['input','example','new','scale']) el(k).disabled=false;
      el('video').disabled=!report || input.origin==='authored';
      el('world').disabled=!el('scale').checked;
    }
  }
  function paint() {
    cameraOverlay(el('camera'),input,report,index,media,example);
  }
  // Sample the exact same paused pictures as tracking. Never draw a stale
  // overlay on a freely running player, even during a slow seek or scrub.
  async function seekSample() {
    pendingSeek?.abort();
    const controller = new AbortController();
    pendingSeek=controller;
    const t=input.frames[index].t;
    const canvas=el('camera'), ctx=canvas.getContext('2d');
    ctx.fillStyle='#102333';ctx.fillRect(0,0,960,540);
    try {
      await seek(media, Math.min(media.duration-.00001,t+(index ? .0001 : 0)),controller.signal);
      if (!controller.signal.aborted) paint();
    } catch (error) {
      if (!controller.signal.aborted) { pause();message(error.message,true); }
    } finally {
      if (pendingSeek===controller) pendingSeek=null;
    }
  }
  function show(i,move=false) {
    if (!report) return;
    index=i;
    const t=input.frames[i].t;
    if (media && move) void seekSample();
    else if (!pendingSeek) paint();
    const poses=report.results.map(r=>r.samples[i].pose);
    const trails=report.results.map(r=>{
      const trail=[];
      for (let j=i;j>=0;j--) {
        const sample=r.samples[j],p=sample.pose;
        if (!p || t-sample.t>5) break;
        trail.unshift([p.x,p.y,0]);
        if (sample.speedMps===null) break;
      }
      return trail;
    });
    drawDock(el('scene').getContext('2d'),{dock:input.dock,tracks:input.tracks,poses,trails,project:dockCamera(input.dock,el('view').value)});
    const k=el('track').selectedIndex, result=report.results[k], n=input.tracks[k].model.length;
    const s=result.samples[i], p=s.pose;
    el('time').value=i;
    put('clock',t.toFixed(2)+' / '+input.frames.at(-1).t.toFixed(2)+' s');
    put('quality',s.raw ? fixed(s.raw.rmsPx,'px RMS') : 'Unknown');
    put('location',p ? (s.bay?'Bay '+s.bay:'Floor')+' · '+fixed(p.z,'m lift') : s.reason);
    put('speed',fixed(s.speedMps,'m/s'));
    put('count',s.raw ? s.raw.inliers.length+' / '+n : 'Unknown');
    drawGraph(el('velocity'),result.samples,i,a=>a.speedMps,Math.max(.1,...result.samples.map(a=>a.speedMps)),'#ffbf59');
    drawGraph(el('coverage'),result.samples,i,a=>a.raw?.inliers.length,n,'#6ce6dc');
  }
  function summary() {
    const r=report.results[el('track').selectedIndex], c=report.camera;
    put('distance',fixed(r.distanceM,'m',1));put('seconds',fixed(r.observedS,'s',1));
    put('still',fixed(r.stationaryS,'s',1));put('accepted',r.accepted+' / '+input.frames.length);
    el('bays').replaceChildren(...Object.entries(r.baySeconds).map(([id,s])=>{
      const span=document.createElement('span');span.textContent='Bay '+id+' · '+fixed(s,'s',1);return span;
    }));
    put('audit','Camera fit '+fixed(c.rmsPx,'px RMS')+' · '+(c.holdoutRmsPx===null?'No independent check points':'Check points '+fixed(c.holdoutRmsPx,'px RMS'))+
      ' · '+input.controls.length+' controls · '+report.thresholdPx.toFixed(1)+' px match tolerance');
    show(index);
  }
  function seekAt(t) {
    let lo=0,hi=input.frames.length-1;
    while (lo<hi) {
      const m=Math.floor((lo+hi+1)/2);
      if (input.frames[m].t<=t+1e-8) lo=m; else hi=m-1;
    }
    return lo;
  }
  function tick(now) {
    if (!playing) return;
    if (pendingSeek) {raf=requestAnimationFrame(tick);return;}
    const t=startT+(now-startTime)/1000*Number(el('rate').value);
    const next=seekAt(t);
    if (next!==index) show(next,true);
    if (next===input.frames.length-1) pause();
    else raf=requestAnimationFrame(tick);
  }
  function play() {
    if (index===input.frames.length-1) show(0,true);
    startTime=performance.now();startT=input.frames[index].t;
    playing=true;put('play','Pause');
    raf=requestAnimationFrame(tick);
  }
  el('play').onclick=()=>playing?pause():play();
  el('time').oninput=()=>{pause();show(el('time').valueAsNumber,true);};
  el('rate').onchange=()=>{if (playing) {pause();play();}};
  el('view').onchange=()=>show(index);
  el('track').onchange=summary;
  for (const id of ['velocity','coverage']) el(id).onclick=e=>{
    const rect=e.currentTarget.getBoundingClientRect();
    const ratio=(e.clientX-rect.left)/rect.width;
    pause();show(seekAt(input.frames[0].t+ratio*(input.frames.at(-1).t-input.frames[0].t)),true);
  };

  async function attach(file,signal) {
    if (file.size>128*1024*1024) throw Error('Use a clip up to 128 MiB.');
    if (await sha256(await file.arrayBuffer())!==input.videoSha256) throw Error('Clip SHA-256 differs from the observations. Select the original video.');
    signal.throwIfAborted();
    const url=URL.createObjectURL(file), video=document.createElement('video');
    video.muted=true;video.playsInline=true;video.preload='auto';
    try {
      await new Promise((resolve,reject)=>{
        const timeout=setTimeout(()=>finish(Error('Clip load timed out.')),15000);
        const cancel=()=>finish(signal.reason);
        function finish(error) {
          clearTimeout(timeout);signal.removeEventListener('abort',cancel);
          video.onloadeddata=video.onerror=null;
          if (error) reject(error); else resolve();
        }
        signal.addEventListener('abort',cancel,{once:true});
        video.onloadeddata=()=>finish();
        video.onerror=()=>finish(Error('This browser cannot decode the selected recording.'));
        video.src=url;
      });
      signal.throwIfAborted();
      if (video.videoWidth!==input.width || video.videoHeight!==input.height ||
          !Number.isFinite(video.duration) || input.frames.at(-1).t>video.duration)
        throw Error('The video dimensions or timeline do not match.');
    } catch(error) { URL.revokeObjectURL(url);throw error; }
    release();media=video;mediaUrl=url;
    if (input.frames[index].t===0) await seek(media,Math.min(.001,media.duration/2),signal);
    put('source-title','Local clip · landmarks');
    show(index,true);
  }

  async function load(next,signal,file=null,isExample=false) {
    put('progress','Fitting the objects to the camera…');
    const result=await solve(next,signal);
    signal.throwIfAborted();
    input=next;report=result.report;example=isExample;
    index=0;
    el('track').replaceChildren(...input.tracks.map(option));
    el('time').max=input.frames.length-1;
    const origin={authored:'Illustrated example',detector:'Imported detector output','local-tracker':'Manually seeded tracking'}[input.origin];
    put('origin',origin+' · '+input.viewId+' · '+input.frames.length+' samples');
    put('source-title',example?'Illustrated camera · landmarks':'Landmarks only');
    put('digest','Observations SHA-256 · '+report.observationsSha256);
    el('registered').hidden=input.origin==='authored';
    el('exports').hidden=el('review').hidden=false;
    if (!report.results.some(r=>r.observedS>0)) message('No continuous track. Check the camera, dimensions and visible points before trying again.',true);
    summary();
    if (file) await attach(file,signal);
  }
  function runClip({video,file,startSeconds,endSeconds,hz,viewId,dock,controls,tracks,seeds}) {
    return task('Tracking local clip…',async signal=>{
      clear();
      const width=video.videoWidth,height=video.videoHeight;
      const videoSha256=await sha256(await file.arrayBuffer());
      const frames=await trackClip(video,seeds,{startSeconds,endSeconds,hz,signal,
        onFrame:frame=>put('progress','Tracking '+frame.t.toFixed(2)+' / '+endSeconds.toFixed(2)+' s')});
      const next={schema:DOCK_SCHEMA,origin:'local-tracker',viewId,width,height,dock,controls,tracks,frames,videoSha256};
      await load(next,signal,file);
      el('setup').open=false;
      el('review').scrollIntoView({block:'start'});
    });
  }
  el('new').onclick=()=>{
    setup ??= mountSetup(el('form'),{onRun:runClip});
    pause();el('setup').hidden=false;el('setup').open=true;
    el('setup').scrollIntoView({block:'start'});
  };
  el('stop').onclick=()=>controller?.abort();
  const invoke = (label,fn) => task(label,fn).catch(error=>message(error.message,true));
  el('example').onclick=()=>invoke('Preparing the example…',signal=>{
    clear();el('setup').open=false;
    return load(dockExample(),signal,null,true);
  });
  for (const k of ['input','video']) el(k).onchange=()=>{
    const file=el(k).files[0];el(k).value='';
    if (!file) return;
    invoke('Checking source…', async signal=>{
      if (k==='video') return attach(file,signal);
      clear();
      if (file.size>MAX_INPUT) throw Error('Observation file exceeds 8 MiB.');
      const next=JSON.parse(await file.text());
      signal.throwIfAborted();
      el('setup').open=false;
      await load(next,signal);
    });
  };
  el('source').onclick=()=>download('dock-observations.json',JSON.stringify(input));
  el('report').onclick=()=>download('dock-motion.json',{...report,viewId:input.viewId,origin:input.origin,videoSha256:input.videoSha256});
  el('csv').onclick=()=>download('dock-motion.csv',motionCsv(report),'text/csv');
  el('scale').onchange=()=>{el('world').disabled=!el('scale').checked;};
  el('world').onclick=()=>invoke('Preparing World Replay…',async signal=>{
    const result=await solve(input,signal,el('scale').checked);
    signal.throwIfAborted();
    download('dock-registered.json',result.registered);
  });
  document.addEventListener('visibilitychange',()=>{if (document.hidden) pause();});
  window.addEventListener('pagehide',e=>{
    pause();
    if (!e.persisted) {controller?.abort();setup?.dispose();release();}
  });
  el('example').click();
  return {pause};
}
