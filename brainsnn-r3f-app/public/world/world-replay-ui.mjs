import {authoredExample,importRoadwork,importRegistered,frameAt,targetCamera,smoothCamera,frameTiming,auditScene} from './world-replay-core.mjs';
import {sceneHash,fitReferenceAlignment,auditClockPairs,authoredDiagnostics,variantFrom,viewSupport} from './world-replay-studies.mjs';
import {parseEnvironment,authoredEnvironment,environmentAt} from './world-environment.mjs';
import {createReplayRenderer} from './world-replay-renderer.mjs';
const $=id=>document.getElementById(id), MAX=24*1024*1024;
const view=createReplayRenderer($('replay'));
let source=null,baseline=null,scene=null,hash=null,variant=null,weather=null,weatherReceipt=null,diagnostics=null,report=null;
let time=0,playing=false,raf=0,transition=0,last=0,cam=null,timings=[],lastUI=0,quality=1,loadGen=0,weatherGen=0,variantGen=0,diagnosticGen=0,latestRender=null,latestFrame=null,disposed=false;
const reduced=matchMedia('(prefers-reduced-motion: reduce)');
function download(name,data){const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)+'\n'],{type:'application/json'})),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),60000);}
async function readFile(f,budget=MAX){if(!f||!f.size||f.size>budget)throw Error('File missing or exceeds size budget.');return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await f.arrayBuffer());}
function metrics(target,entries){target.replaceChildren(...entries.map(([name,value])=>{const el=document.createElement('div'),strong=document.createElement('strong'),span=document.createElement('span');el.className='metric';strong.textContent=String(value??'Unknown');span.textContent=name;el.append(strong,span);return el;}));}
function clearWeather(){weatherGen++;weather=null;weatherReceipt=null;$('weather-status').textContent='No grid attached.';$('weather-note').textContent='';$('weather-metrics').replaceChildren();$('weather-sample').disabled=true;$('weather-download').disabled=true;}
function invalidateWeatherSample(){weatherGen++;weatherReceipt=null;$('weather-metrics').replaceChildren();$('weather-download').disabled=true;if(weather)$('weather-status').textContent='Grid attached; sample the current replay position.';}
function play(on){cancelAnimationFrame(transition);transition=0;playing=!!(on&&scene&&!disposed&&!document.hidden);cancelAnimationFrame(raf);raf=0;last=0;$('play').textContent=playing?'Pause':'Play';$('play').setAttribute('aria-pressed',String(playing));if(playing){invalidateWeatherSample();raf=requestAnimationFrame(tick);}}
function render(reset=false,dt=0,update=true){
  if(!scene)return;
  latestFrame=frameAt(scene,time);
  const mode=$('camera').value,target=targetCamera(latestFrame,mode);
  cam=reset||reduced.matches?target:smoothCamera(cam,target,dt);
  latestRender=view.draw(latestFrame,cam,{mode,quality});
  if(update)updateUI();
}
function updateUI(){
  $('time').value=time.toFixed(2)+' s';$('scrub').value=String(time);
  const perf=frameTiming(timings);
  metrics($('metrics'),[['Scene time',time.toFixed(2)+' s'],['Visible tracks',latestFrame?.objects.length??0],['Unknown within track',latestFrame?.unknownTrackIds.length??0],['Measured frame rate',perf.meanFps===null?'Not measured':perf.meanFps.toFixed(1)+' FPS']]);
  const support=viewSupport(scene,latestFrame,$('camera').value);
  $('replay-status').textContent=(variant?'COUNTERFACTUAL · ':'BASELINE · ')+(latestFrame?.ego?.basis??'Ego pose unavailable')+' · '+support.status+' · '+(latestRender?.truncated?'Display budget limited; evidence retained. ':'')+(perf.p95IntervalMs===null?'':('p95 frame interval '+perf.p95IntervalMs.toFixed(1)+' ms. '))+'No physical or photorealistic qualification.';
  $('timing-download').disabled=perf.count===0;
}
function tick(now){
  if(!playing||!scene)return;
  const elapsed=last?Math.max(0,now-last):0;last=now;
  // Advance using wall-clock time, not frames rendered. Large gaps are reported rather than hidden.
  if(elapsed>0){timings.push(elapsed);if(timings.length>600)timings.shift();}
  if(elapsed>0&&elapsed<1000)quality=elapsed>45?Math.max(.25,quality*.9):Math.min(1,quality+.015);
  time=Math.min(scene.duration,time+elapsed/1000*Number($('speed').value));invalidateWeatherSampleIfPresent();
  const update=now-lastUI>=150||time===scene.duration;if(update)lastUI=now;
  render(elapsed>250,Math.min(elapsed/1000,.25),update);
  if(time>=scene.duration){play(false);return;}raf=requestAnimationFrame(tick);
}
function invalidateWeatherSampleIfPresent(){if(weatherReceipt){invalidateWeatherSample();}}
function clearVariant(){variantGen++;variant=null;$('variant-status').textContent='No variation active.';$('variant-download').disabled=true;$('baseline').disabled=true;}
async function load(make){
  const ticket=++loadGen;play(false);clearWeather();clearVariant();source=null;scene=null;baseline=null;hash=null;report=null;latestFrame=null;cam=null;timings=[];quality=1;
  $('source-status').textContent='Reading bounded source…';$('metrics').replaceChildren();$('replay-status').textContent='';
  for(const id of ['play','restart','scrub','audit-download','weather-example','variant','timing-download'])$(id).disabled=true;
  try{
    const next=await make();const nextHash=await sceneHash(next.scene);const nextAudit=auditScene(next.scene);
    if(ticket!==loadGen||disposed)return;
    source=next.source;scene=baseline=next.scene;hash=nextHash;report=nextAudit;time=0;
    view.setScene(scene);$('scrub').max=String(scene.duration);$('scrub').disabled=false;
    for(const id of ['play','restart','audit-download','weather-example'])$(id).disabled=false;
    $('track').replaceChildren(...scene.tracks.filter(t=>t.kind==='dynamic').map(t=>{const o=document.createElement('option');o.value=t.id;o.textContent=t.category+' · '+t.id;return o;}));$('variant').disabled=!$('track').options.length;
    $('source-status').textContent=scene.name+' · '+scene.provenance+' · '+scene.ego.length+' ego samples · '+scene.tracks.length+' tracks · SHA-256 '+hash;
    render(true);$('scrub').value='0';
  }catch(e){if(ticket===loadGen){$('source-status').textContent='Source rejected: '+e.message;view.draw(null,null);}}
}
$('example').onclick=()=>load(async()=>{const data=await authoredExample();return {scene:data,source:{kind:'authored-deterministic-fixture'}};});
$('registered').onchange=()=>{const f=$('registered').files[0];if(f)void load(async()=>{const raw=await readFile(f);return {scene:await importRegistered(raw),source:{kind:'registered',files:{'registered.json':raw}}};});};
$('roadwork').onchange=()=>{const files=[...$('roadwork').files];if(files.length)void load(async()=>{if(files.length>6||files.reduce((s,f)=>s+f.size,0)>MAX||new Set(files.map(f=>f.name)).size!==files.length)throw Error('Core file count, names or total size invalid.');const raw=Object.fromEntries(await Promise.all(files.map(async f=>[f.name,await readFile(f)])));return {scene:await importRoadwork(raw),source:{kind:'roadwork4d',files:raw}};});};
$('play').onclick=()=>{if(!scene)return;if(time>=scene.duration){time=0;render(true);}play(!playing);};
$('restart').onclick=()=>{play(false);time=0;invalidateWeatherSample();render(true);};
$('scrub').oninput=()=>{play(false);time=Number($('scrub').value);invalidateWeatherSample();render(true);};
$('camera').onchange=()=>{
  cancelAnimationFrame(transition);transition=0;
  if(!scene)return;
  if(playing)return; // running replay follows the new target on its existing clock
  if(reduced.matches||!cam){render(true);return;}
  const started=performance.now();let previous=started;
  const animate=now=>{
    if(playing||disposed||!scene){transition=0;return;}
    const dt=Math.min(.25,Math.max(0,(now-previous)/1000));previous=now;
    render(now-started>=950,dt,false);
    if(now-started<950)transition=requestAnimationFrame(animate);
    else{transition=0;updateUI();}
  };transition=requestAnimationFrame(animate);
};$('speed').onchange=()=>{last=0;};
$('audit-download').onclick=()=>{if(report)download('world-replay-audit.json',{schema:'brainsnn.replay-audit-bundle.v1',baseline,source,sceneSha256:hash,audit:report});};
$('timing-download').onclick=()=>{if(scene&&timings.length)download('world-replay-timing.json',{schema:'brainsnn.replay-timing.v1',baselineSceneSha256:hash,variant:variant?.receipt??null,intervalsMs:[...timings],metrics:frameTiming(timings),basis:'requestAnimationFrame intervals on this browser, not renderer-only timing',physicalValidated:false});};
$('variant').onclick=async()=>{
  if(!baseline)return;play(false);const ticket=++variantGen,base=baseline,revision=hash;
  try{
    const result=await variantFrom(base,{schema:'brainsnn.replay-variant.v1',sceneSha256:revision,trackId:$('track').value,offsetS:$('offset').valueAsNumber});
    if(ticket!==variantGen||base!==baseline)return;
    variant=result;scene=result.scene;view.setScene(scene);time=0;cam=null;timings=[];invalidateWeatherSample();render(true);
    $('variant-status').textContent='Hypothetical retiming only · '+result.receipt.omittedSamples+' out-of-range samples omitted · SHA-256 '+result.receipt.receiptSha256;$('variant-download').disabled=false;$('baseline').disabled=false;
  }catch(e){if(ticket===variantGen)$('variant-status').textContent='Variation rejected: '+e.message;}
};
$('baseline').onclick=()=>{if(!baseline)return;play(false);scene=baseline;clearVariant();view.setScene(scene);time=0;cam=null;timings=[];invalidateWeatherSample();render(true);};
$('variant-download').onclick=()=>{if(variant)download('world-replay-variant.json',variant.receipt);};
async function diagnostic(make){const ticket=++diagnosticGen;diagnostics=null;$('diagnostics-result').hidden=true;$('diagnostics-download').disabled=true;$('diagnostics-status').textContent='Running bounded diagnostic…';
  try{const next=await make();if(ticket!==diagnosticGen)return;diagnostics=next;$('diagnostics-result').textContent=JSON.stringify(next,null,2);$('diagnostics-result').hidden=false;$('diagnostics-download').disabled=false;$('diagnostics-status').textContent='Diagnostic complete · review required · no source geometry changed.';}
  catch(e){if(ticket===diagnosticGen)$('diagnostics-status').textContent='Diagnostic rejected: '+e.message;}}
$('diagnostics').onclick=()=>diagnostic(authoredDiagnostics);
$('alignment').onchange=()=>{const f=$('alignment').files[0];if(f)void diagnostic(async()=>fitReferenceAlignment(JSON.parse(await readFile(f,1024*1024))));};
$('clock').onchange=()=>{const f=$('clock').files[0];if(f)void diagnostic(async()=>auditClockPairs(JSON.parse(await readFile(f,1024*1024))));};
$('diagnostics-download').onclick=()=>{if(diagnostics)download('world-reference-diagnostics.json',diagnostics);};
async function attachWeather(make){if(!baseline)return;const base=baseline;clearWeather();const ticket=weatherGen;
  try{const data=await make();if(ticket!==weatherGen||base!==baseline)return;
    if(data.frame.registrationSha256!==hash)throw Error('Grid must declare the exact baseline scene registration hash.');
    weather=data;$('weather-sample').disabled=false;$('weather-status').textContent=data.provider+' · '+data.provenance+' · '+data.members.length+' members · valid '+data.validAt;$('weather-note').textContent=data.license.name+' · '+data.license.attribution+' · '+data.license.useScope+'. Independent permission and registration review required. The replay is relative time; no absolute event-time match is inferred.';
  }catch(e){if(ticket===weatherGen)$('weather-status').textContent='Grid rejected: '+e.message;}}
$('weather-example').onclick=()=>attachWeather(()=>authoredEnvironment(hash));
$('weather').onchange=()=>{const f=$('weather').files[0];if(f)void attachWeather(async()=>parseEnvironment(await readFile(f,8*1024*1024)));};
$('weather-sample').onclick=async()=>{
  if(!weather||!latestFrame?.ego)return;play(false);const current=weather,ticket=++weatherGen;weatherReceipt=null;$('weather-download').disabled=true;$('weather-metrics').replaceChildren();const p=latestFrame.ego.position;
  try{const receipt=await environmentAt(current,{x:p[0],z:p[2],registrationSha256:hash,validAt:current.validAt});if(ticket!==weatherGen||current!==weather)return;weatherReceipt={...receipt};
    const fmt=x=>x===null?'Unknown':x.toFixed(2);metrics($('weather-metrics'),Object.entries(receipt.values).map(([key,v])=>[key+' · '+v.knownCount+'/'+v.memberCount+' known',fmt(v.mean)+(v.p10===null?'':' ('+fmt(v.p10)+'–'+fmt(v.p90)+')')]));
    $('weather-status').textContent=(receipt.inside?'Sampled grid cell':'Outside grid — unknown')+' · grid valid '+receipt.validAt+' · descriptive only (not matched to event time).';$('weather-download').disabled=false;
  }catch(e){if(ticket===weatherGen)$('weather-status').textContent='Sample rejected: '+e.message;}
};
$('weather-download').onclick=()=>{if(weatherReceipt)download('world-environment-review.json',{grid:weather,sample:weatherReceipt,replaySceneSha256:hash,relativeReplayTimeS:time,variant:variant?.receipt??null,absoluteEventTimeVerified:false});};
document.addEventListener('visibilitychange',()=>{if(document.hidden)play(false);});
window.addEventListener('pagehide',()=>{disposed=true;play(false);view.dispose();},{once:true});
$('example').click();
