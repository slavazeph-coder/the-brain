import {mountRecovery} from './multiview-recovery-ui.mjs';
import {reconstruct,verifyReport,silhouetteIoU,fuseSurfaceColor} from './multiview-evidence.mjs';
import {authoredMultiview} from './multiview-example.mjs';
import {authoredSyncRequest} from './multiview-sync.mjs';
import {digest} from './world-replay-core.mjs';
const $=id=>document.getElementById(id), canvas=$('plot'),ctx=canvas.getContext('2d');
let source=null,report=null,master=0,playing=false,raf=0,last=0,loadEpoch=0,syncEpoch=0,worker=null,syncBundle=null,checksEpoch=0,checksBundle=null;
const clips=new Map(),MAX_CLIP=128*1024*1024;
let bounds=null,drawnSample=null;
const recovery = mountRecovery({authorized:$('authorized'), metric, read, download});
/** Same-page SDK entry point. An authorized operator supplies a local NDJSON
 * byte stream. Revocation, replacing the input or closing the page cancels it. */
export function reviewRecoveryFeed(stream, referenceCameraIds) {
  return recovery.feed(stream, referenceCameraIds);
}

const status=(id,text)=>{$(id).textContent=text;};
const format=(x,d=2)=>Number.isFinite(x)?x.toFixed(d):'Unknown';
function download(name,data){const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)+'\n'],{type:'application/json'})),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),60000);}
async function read(file,max){if(!file||file.size<=0||file.size>max)throw Error('Missing file or size limit exceeded.');return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await file.arrayBuffer());}
function metric(name,value){const el=document.createElement('div'),v=document.createElement('strong'),l=document.createElement('span');el.className='metric';v.textContent=String(value);l.textContent=name;el.append(v,l);return el;}
function stop(){playing=false;cancelAnimationFrame(raf);raf=0;last=0;for(const c of clips.values())c.video.pause();$('play').disabled=!report||report.frames.length<2;$('pause').disabled=true;}
function clearClips(){stop();for(const c of clips.values()){c.active=false;c.video.pause();c.video.removeAttribute('src');c.video.load();if(c.url)URL.revokeObjectURL(c.url);}clips.clear();$('clips').replaceChildren();status('clip-status','No local clips attached.');}
function syncClips(){
  for(const c of clips.values()){
    if(!c.url||c.video.readyState<1)continue;
    const t=master+c.camera.offsetS,inside=t>=0&&Number.isFinite(c.video.duration)&&t<c.video.duration;
    if(!inside){c.video.pause();c.video.hidden=true;c.label.textContent='No source video at this master time.';continue;}
    c.video.hidden=false;
    if(Math.abs(c.video.currentTime-t)>(playing ? .12 : .025)){try{c.video.currentTime=t;}catch{}}
    c.label.textContent='Local source · '+format(t)+' s · offset '+format(c.camera.offsetS,3)+' s';
    if(playing&&c.video.paused)c.video.play().catch(()=>{c.label.textContent='Playback blocked; seek still available.';});
    else if(!playing)c.video.pause();
  }
}
function draw(){
  const rect=canvas.getBoundingClientRect(),w=Math.max(1,rect.width),h=Math.max(1,rect.height),dpr=Math.min(2,devicePixelRatio||1);
  if(canvas.width!==Math.round(w*dpr)||canvas.height!==Math.round(h*dpr)){canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);}
  ctx.setTransform(dpr,0,0,dpr,0,0);ctx.fillStyle='#0b121b';ctx.fillRect(0,0,w,h);
  if(!report)return;
  if(!bounds){
    const all=report.cameras.map(c=>c.centreM).concat(report.frames.flatMap(f=>f.points.filter(p=>p.pointM).map(p=>p.pointM)));
    let xmin=Infinity,xmax=-Infinity,zmin=Infinity,zmax=-Infinity;
    for(const p of all){xmin=Math.min(xmin,p[0]);xmax=Math.max(xmax,p[0]);zmin=Math.min(zmin,p[2]);zmax=Math.max(zmax,p[2]);}
    bounds={xmin,xmax,zmin,zmax};
  }
  const {xmin,xmax,zmin,zmax}=bounds;
  const scale=Math.min((w-48)/Math.max(1,xmax-xmin),(h-48)/Math.max(1,zmax-zmin));
  const point=p=>[w/2+(p[0]-(xmin+xmax)/2)*scale,h/2+(p[2]-(zmin+zmax)/2)*scale];
  ctx.strokeStyle='#253544';ctx.lineWidth=1;for(let i=1;i<8;i++){ctx.beginPath();ctx.moveTo(i*w/8,0);ctx.lineTo(i*w/8,h);ctx.stroke();ctx.beginPath();ctx.moveTo(0,i*h/8);ctx.lineTo(w,i*h/8);ctx.stroke();}
  // Only show the exact sampled frame, not interpolated or stale positions.
  let sample=null,dist=Infinity;
  for(const f of report.frames){const e=Math.abs(f.timeS-master);if(e<dist){dist=e;sample=f;}}
  if(dist>.051)sample=null;
  for(const c of report.cameras){const [x,y]=point(c.centreM);ctx.fillStyle='#97cce0';ctx.beginPath();ctx.arc(x,y,5,0,Math.PI*2);ctx.fill();ctx.font='12px system-ui';ctx.fillText(c.id,x+7,y-8);}
  const known=sample?.points.filter(p=>p.pointM)??[];
  for(const p of known){const [x,y]=point(p.pointM);ctx.strokeStyle='#31546a';for(const c of report.cameras.filter(c=>p.fitCameraIds.includes(c.id))){const [a,b]=point(c.centreM);ctx.beginPath();ctx.moveTo(a,b);ctx.lineTo(x,y);ctx.stroke();}ctx.fillStyle='#f6bc65';ctx.beginPath();ctx.arc(x,y,6,0,Math.PI*2);ctx.fill();ctx.font='12px system-ui';ctx.fillText(p.id,x+9,y-8);}
  if(report.skeleton&&sample){const map=new Map(known.map(p=>[p.id,p.pointM]));ctx.strokeStyle='#f6bc65';ctx.lineWidth=2;for(const [a,b] of report.skeleton.edges){if(!map.has(a)||!map.has(b))continue;ctx.beginPath();ctx.moveTo(...point(map.get(a)));ctx.lineTo(...point(map.get(b)));ctx.stroke();}}
  status('coverage',sample?'Source sample '+format(sample.timeS,3)+' s · '+known.length+' reconstructed hypotheses · '+(sample.points.length-known.length)+' unknown.':'No source sample within 51 ms; positions remain unknown.');
}
const resize=new ResizeObserver(draw);resize.observe(canvas);
function showTime(){status('time',format(master)+' s');$('scrub').value=String(master);draw();syncClips();}
function tick(now){
  if(!playing||!report)return;
  if(last)master=Math.min(report.frames.at(-1).timeS,master+(now-last)/1000);
  last=now;showTime();if(master>=report.frames.at(-1).timeS){stop();return;}raf=requestAnimationFrame(tick);
}
$('play').onclick=()=>{if(!report)return;if(master>=report.frames.at(-1).timeS)master=report.frames[0].timeS;stop();playing=true;$('play').disabled=true;$('pause').disabled=false;raf=requestAnimationFrame(tick);};
$('pause').onclick=()=>{stop();showTime();};$('scrub').oninput=()=>{stop();master=Number($('scrub').value);showTime();};
function makeClips(){
  clearClips();
  for(const camera of report.cameras){
    const el=document.createElement('div');el.className='clip';const name=document.createElement('b');name.textContent=camera.id;
    const video=document.createElement('video');video.muted=true;video.playsInline=true;video.preload='metadata';video.hidden=true;
    const label=document.createElement('p');label.textContent='No recording attached.';
    const input=document.createElement('input');input.type='file';input.accept='video/*';input.disabled=!$('authorized').checked;input.setAttribute('aria-label','Authorized clip for '+camera.id);
    const c={camera,video,label,input,url:null,active:true,epoch:0};clips.set(camera.id,c);
    input.onchange=async()=>{
      const f=input.files?.[0],epoch=++c.epoch;
      video.pause();video.hidden=true;video.removeAttribute('src');video.load();if(c.url)URL.revokeObjectURL(c.url);c.url=null;
      try{
        if(!$('authorized').checked||!f||f.size>MAX_CLIP||f.size<=0)throw Error('Authorize and choose a local clip up to 128 MiB.');
        label.textContent='Checking exact recording SHA-256…';
        const hash=await digest(await f.arrayBuffer());
        if(!c.active||epoch!==c.epoch||!$('authorized').checked)return;
        if(hash!==camera.sourceSha256)throw Error('Recording hash does not match the rig declaration.');
        c.url=URL.createObjectURL(f);video.src=c.url;label.textContent='Source hash matched; reading clip metadata.';
        video.onloadedmetadata=()=>{if(c.active){if(video.videoWidth!==camera.width||video.videoHeight!==camera.height){video.pause();video.hidden=true;video.removeAttribute('src');if(c.url)URL.revokeObjectURL(c.url);c.url=null;label.textContent='Clip dimensions differ from the calibrated pinhole frame.';return;}syncClips();}};
        video.onerror=()=>{if(c.active)label.textContent='Clip could not be decoded; no replacement recording.';};
      }catch(e){if(c.active&&epoch===c.epoch)label.textContent=e.message;}
    };
    el.append(name,video,label,input);$('clips').append(el);
  }
}
async function load(make,{authored=false}={}){
  recovery.clear();
  $('recover-current').disabled = true;
  $('recover-current').onclick = null;
  const epoch=++loadEpoch;clearClips();report=null;source=null;bounds=null;drawnSample=null;$('export').disabled=true;$('scrub').disabled=true;$('play').disabled=true;$('metrics').replaceChildren();draw();status('status','Reconstructing explicit correspondences…');
  try{const raw=await make();if(!authored&&!$('authorized').checked)throw Error('Authorization required.');
    const next=await reconstruct(raw);if(epoch!==loadEpoch)return;
    source=raw;report=next;master=next.frames[0].timeS;$('scrub').min=String(master);$('scrub').max=String(next.frames.at(-1).timeS);$('scrub').disabled=false;$('export').disabled=false;$('play').disabled=next.frames.length<2;
    const c=next.coverage,m=next.metrics;
    $('recover-current').disabled = next.cameras.length<3;
    $('recover-current').onclick = () => {
      if (epoch!==loadEpoch) return;
      void recovery.load({raw,authored});
      $('recovery').scrollIntoView({block:'start'});
    };
    $('metrics').replaceChildren(metric('Calibrated views (declared)',c.cameraCount),metric('Reconstructed / unknown',c.reconstructed+' / '+c.unknown),metric('Median fit reprojection',format(m.medianFitReprojectionPx,3)+' px'),metric('Held-out within gate',m.holdoutWithinGate+' / '+m.holdoutViewCount));
    status('status',(authored?'AUTHORED FIXTURE · ':'LOCAL EVIDENCE · ')+'Review required. '+next.reportSha256);makeClips();showTime();
  }catch(e){if(epoch===loadEpoch)status('status','Rejected: '+e.message);}
}
$('example').onclick=()=>load(async()=>JSON.stringify(await authoredMultiview()),{authored:true});
$('input').onchange=()=>{const file=$('input').files?.[0];if(file)void load(()=>read(file,8*1024*1024));};
$('export').onclick=async()=>{if(!source||!report)return;const raw=source,current=report;try{await verifyReport(raw,current);if(current===report)download('brainsnn-multiview-evidence.json',{sourceText:raw,report:current});}catch(e){status('status','Export rejected: '+e.message);}};
function runSync(make,{authored=false}={}){
  const epoch=++syncEpoch;worker?.terminate();worker=null;syncBundle=null;$('sync-export').disabled=true;$('sync-result').hidden=true;status('sync-status','Computing bounded GCC-PHAT correlation…');
  void (async()=>{try{const raw=await make();if(epoch!==syncEpoch)return;if(!authored&&!$('authorized').checked)throw Error('Authorization required.');
    const w=new Worker('./multiview-sync-worker.mjs',{type:'module'});worker=w;
    w.onmessage=({data})=>{w.terminate();if(epoch!==syncEpoch)return;worker=null;if(data.error){status('sync-status','Rejected: '+data.error);return;}syncBundle={sourceText:raw,report:data.result};$('sync-result').textContent=JSON.stringify(data.result,null,2);$('sync-result').hidden=false;$('sync-export').disabled=false;status('sync-status',(authored?'Authored fixture · ':'Local calibration · ')+(data.result.consistentWithin10Ms?'Event offsets consistent within 10 ms; independent accuracy unverified.':'Offsets disagree; review before use.'));};
    w.onerror=()=>{w.terminate();if(epoch===syncEpoch){worker=null;status('sync-status','Audio worker failed; no result.');}};w.postMessage({raw});
  }catch(e){if(epoch===syncEpoch)status('sync-status','Rejected: '+e.message);}})();
}
$('sync-example').onclick=()=>runSync(async()=>authoredSyncRequest(),{authored:true});
$('sync-input').onchange=()=>{const f=$('sync-input').files?.[0];if(f)runSync(()=>read(f,24*1024*1024));};
$('sync-export').onclick=()=>{if(syncBundle)download('brainsnn-audio-calibration.json',syncBundle);};
$('authorized').onchange=()=>{
  const a=$('authorized').checked;$('input').disabled=!a;$('sync-input').disabled=!a;$('check-input').disabled=!a;
  if(!a){
    $('recover-current').disabled = true;
    $('recover-current').onclick = null;
    for (const id of ['input','sync-input','check-input']) $(id).value = '';
    for (const id of ['sync-result','check-result']) $(id).textContent = '';
    loadEpoch++;syncEpoch++;checksEpoch++;worker?.terminate();worker=null;syncBundle=null;checksBundle=null;source=null;report=null;bounds=null;drawnSample=null;clearClips();$('export').disabled=true;$('scrub').disabled=true;$('sync-export').disabled=true;$('check-export').disabled=true;$('metrics').replaceChildren();$('sync-result').hidden=true;$('check-result').hidden=true;status('status','Local source cleared.');status('coverage','');status('sync-status','Local calibration cleared.');status('check-status','Local evidence cleared.');draw();}
  else for(const c of clips.values())c.input.disabled=false;
};
$('check-input').onchange=async()=>{
  const epoch=++checksEpoch,f=$('check-input').files?.[0];checksBundle=null;$('check-export').disabled=true;$('check-result').hidden=true;
  try{
    if(!$('authorized').checked)throw Error('Authorization required.');
    const raw=await read(f,8*1024*1024),x=JSON.parse(raw);
    if(!x||x.schema!=='brainsnn.multiview-check.v1')throw Error('Expected multiview check schema.');
    let value;
    if(x.kind==='silhouette-iou')value=silhouetteIoU(x.reference,x.candidate);
    else if(x.kind==='surface-color')value=fuseSurfaceColor(x.pointM,x.normal,x.views);
    else throw Error('Unsupported check.');
    const receipt={schema:'brainsnn.multiview-check-report.v1',kind:x.kind,sourceSha256:await digest(raw),value,reviewRequired:true,physicalValidated:false};
    if(epoch!==checksEpoch||!$('authorized').checked)return;
    checksBundle={sourceText:raw,report:receipt,reportSha256:await digest(JSON.stringify(receipt))};
    if(epoch!==checksEpoch)return;
    $('check-result').textContent=JSON.stringify(receipt,null,2);$('check-result').hidden=false;$('check-export').disabled=false;status('check-status','Check complete. Provided masks and color samples are not independently authenticated.');
  }catch(e){if(epoch===checksEpoch)status('check-status','Rejected: '+e.message);}
};
$('check-export').onclick=()=>{if(checksBundle)download('brainsnn-multiview-check.json',checksBundle);};
document.addEventListener('visibilitychange',()=>{if(document.hidden)stop();});
window.addEventListener('pagehide',()=>{worker?.terminate();clearClips();resize.disconnect();},{once:true});
