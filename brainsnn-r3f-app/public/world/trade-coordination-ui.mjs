import {TRADES,LIMITS,normalizeCoordination,checkCoordination,coordinationFromWorld,coordinationFromScene,coordinationExample,coordinationParts,acceptReroute,routeLength} from './trade-coordination.mjs';
import {coordinationModelSha256,coordinationBCF,coordinationIFC,reportCSV,reportHTML} from './trade-coordination-export.mjs';
import {sha256} from './operational-twin.mjs';
import {readCoordinationFile,sendFieldModel} from './field-ar-model.mjs';
import {mountTradeDesign,tradeDesignMarkup,validateTradeDesignState} from './trade-design-ui.mjs';
import {createSoftwareTwinView} from './operational-twin-view.mjs';
import {buildingStudyMarkup,mountBuildingStudy} from './building-coordination-ui.mjs';
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const button=(id,label,extra='')=>`<button type="button" data-trade-action="${id}" ${extra}>${label}</button>`;
const field=(key,label,value='',type='text',attrs='')=>`<label>${label}<input data-trade-field="${key}" type="${type}" value="${esc(value)}" ${attrs}></label>`;
const tick=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
let rendererPromise;
async function renderer(){if(!window.BrainSNNTwinRenderer){rendererPromise||=import('./twin-renderer.js').catch(e=>{rendererPromise=null;throw e;});await rendererPromise;}return window.BrainSNNTwinRenderer;}

export function tradeCoordinationMarkup(){return `<div class="trade-coordination">
  <header class="trade-heading"><div><p class="eyebrow">BUILDING DESIGN REVIEW</p><h3>Give every trade room.</h3><p>Bring ducts, pipes and cable routes into one view. Find envelope clashes, try a route around them, then hand the review to your designer.</p></div><span class="trade-local">On this device</span></header>
  ${buildingStudyMarkup()}
  <div class="trade-intake">${button('example','Open coordination example')}${button('world','Use workspace map')}<label>Review height · m<input data-trade-height type="number" value="3" min="1" max="30" step=".1"></label><label class="trade-file">Open IFC, compiled scene or saved review<input data-trade-file type="file" accept=".ifc,.json,application/json"></label></div>
  <p><a data-trade-cabinet href="/world/?open=cabinet-placement">Compare cabinet placements for a service cart</a></p>
  <div class="trade-intake"><label>Compiled model from this workspace<select data-trade-result><option value="">Choose a completed model</option></select></label>${button('result','Use compiled model')}</div>
  <p class="trade-hint">Use the current floor map, a metric scene.json, or an IFC model slice. Images and PDFs can be traced into the workspace map first. Original files stay unchanged.</p>
  <p data-trade-status role="status" aria-live="polite">Open the example or a building model to begin.</p>${button('cancel','Cancel operation','hidden')}
  <section data-trade-work hidden>
    <div class="trade-source"><strong data-trade-source></strong><span data-trade-binding></span><span data-trade-stale hidden>The workspace map changed. Reload it before continuing this review.</span></div>
    <div class="trade-stats" data-trade-stats></div>
    <div class="trade-layout"><div class="trade-scene"><div class="trade-view-tools">${button('reset-view','Whole building')}${button('plan-view','Plan view')}${button('current','Show current design')}${button('field-ar','Open current design in AR')}<span data-trade-view-label>Current design</span></div><div class="trade-stage" data-trade-stage aria-label="Shared building and trade route envelopes"></div><div class="trade-legend">${Object.entries(TRADES).map(([key,t])=>`<span><i style="background:${t.color}"></i>${esc(t.label)}</span>`).join('')}<span><i style="background:#657b91"></i>Building</span></div><p class="trade-hint">Coloured boxes show route envelopes. Building bounds are conservative; openings and diagonal geometry may need closer review.</p></div>
    <section class="trade-editor" aria-label="Edit a trade route"><div class="trade-editor-title"><h4>Trade routes</h4>${button('add','Add route')}</div><label>Selected route<select data-trade-route><option value="">Choose a route</option></select></label><div data-trade-editor hidden>
      ${field('name','Route name','','text','maxlength="160"')}
      <label>Trade<select data-trade-field="trade">${Object.entries(TRADES).map(([key,t])=>`<option value="${key}">${t.label}</option>`).join('')}</select></label>
      <div class="trade-fields">${field('width','Width · m','.1','number','min=".01" max="3" step=".01"')}${field('height','Height · m','.1','number','min=".01" max="3" step=".01"')}${field('clearance','Required clearance · m','.1','number','min="0" max="3" step=".01"')}${field('unitCost','Entered rate / metre','','number','min="0" max="10000000" step=".01" placeholder="Unpriced"')}</div>
      <label>Centreline points · X, Y, Z in metres<textarea data-trade-field="points" rows="5" spellcheck="false" aria-describedby="trade-points-help"></textarea></label><p id="trade-points-help" class="trade-hint">One point per line. Y is height. Points and dimensions are design inputs, not measured services.</p>
      <label class="trade-check"><input data-trade-field="locked" type="checkbox">Lock route during coordination</label><p data-trade-dirty hidden>Changes need to be applied before checking or exporting.</p>
      <div class="trade-buttons">${button('apply','Apply route changes','class="primary"')}${button('discard','Discard edits')}${button('remove','Remove route')}</div>
      <div class="trade-buttons">${button('propose','Propose a clear route')}</div><p class="trade-hint">The bounded planner preserves endpoints and checks every represented obstacle and route. Drainage requires a designer-reviewed continuous fall and is edited manually.</p>
    </div></section></div>
    <section class="trade-proposal" data-trade-proposal hidden><h4>Review proposed route</h4><p data-trade-proposal-text></p><div class="trade-buttons">${button('accept','Accept proposal','class="primary"')}${button('reject','Reject proposal')}</div><p class="trade-hint">Check fittings, capacities, access and installation constraints with the responsible designer.</p></section>
    <div class="trade-review-grid"><section><div class="trade-editor-title"><h4>Clashes and clearances</h4>${button('check','Run coordination check')}</div><div data-trade-issues class="trade-issues"></div></section><section><h4>Design review</h4><div data-trade-checks></div><div class="trade-fields">${field('jurisdiction','Jurisdiction','','text','maxlength="160"')}${field('codeEdition','Code / standard editions','','text','maxlength="240"')}${field('reviewer','Reviewer','','text','maxlength="160"')}${field('currency','Rate currency','CAD','text','maxlength="3"')}</div><label>Review notes<textarea data-trade-field="notes" rows="3" maxlength="3000" placeholder="Record checked requirements, outstanding decisions and source references."></textarea></label>${button('review','Save review notes')}<p class="trade-hint">Code compliance and system performance remain unassessed. A clear geometric route does not complete an engineering review.</p></section></div>
    <details class="trade-replay"><summary>Coordination history and replay</summary><p>Recorded edits and accepted proposals from this session. Replay shows saved design states; it is not AI conversation or construction timing.</p><label>Saved design step<input data-trade-replay type="range" min="0" max="0" value="0" step="1"></label><p data-trade-replay-label></p><ol data-trade-history></ol>${button('video','Record design replay video')}<p class="trade-hint">Video support depends on your browser. JSON includes the recorded steps on every device.</p></details>
    <div class="trade-export"><h4>Hand off this review</h4><div class="trade-buttons">${button('json','Save review & replay (JSON)')}${button('ifc','Export coordination IFC')}${button('bcf','Export clash issues (BCF)')}${button('csv','Export quantities & costs')}${button('report','Download print-ready report')}${button('project','Add to saved project')}</div><p class="trade-hint">IFC contains design proxies with source references. BCF points to that coordination IFC. Rates are entered by you; fittings, equipment, labour and tax are not inferred.</p></div>
  </section>${tradeDesignMarkup()}</div>`;}

export function mountTradeCoordination({root,getWorld=()=>null,getResults=()=>[],getResult,saveToProject,getToken=()=>null}){
  const q=s=>root.querySelector(s),abort=new AbortController(),signal=abort.signal;
  let model=null,report=null,selected='',dirty=false,reviewDirty=false,proposal=null,view=null,viewEpoch=0,epoch=0,disposed=false,active=false,busy=false,worker=null,journal=[],truncated=false,stale=false,sourceWorld=null,replayIndex=null,recorder=null,workerReject=null;
  let design=null,intake=null,closeHandoff=null;
  const study=mountBuildingStudy({root:q('[data-building-study]'),getToken});
  function supersedeIntake(){const wasRunning=Boolean(worker||recorder);intake?.abort();intake=null;epoch++;if(worker){workerReject?.(new DOMException('Search cancelled','AbortError'));workerReject=null;worker.terminate();worker=null;busy=false;}if(recorder){if(recorder.state!=='inactive')recorder.stop();recorder=null;busy=false;}if(wasRunning)say('Search or recording cancelled after newer input. Current design retained.');}
  function beginIntake(){supersedeIntake();intake=new AbortController();lock();return epoch;}
  const read=key=>q(`[data-trade-field="${key}"]`).value;
  const numeric=key=>read(key).trim()===''?NaN:Number(read(key));
  const say=(message,error=false)=>{q('[data-trade-status]').textContent=message;q('[data-trade-status]').classList.toggle('error',error);};
  const download=(name,data,type)=>{const url=URL.createObjectURL(new Blob([data],{type})),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1500);};
  const attempt=fn=>{let intent;return Promise.resolve().then(()=>{
    // An async intake can advance epoch before its first await. Capture after
    // invocation, including synchronous throws, so only superseded errors vanish.
    try{return fn();}finally{intent=epoch;}
  }).catch(e=>{if(!disposed&&intent===epoch&&e.name!=='AbortError'){intake?.abort();intake=null;lock();say(e.message,true);}});};
  function ready({edits=false,designEdits=false}={}){if(!model)throw Error('Open a building model first.');refresh();if(stale)throw Error('The workspace map changed. Reload it to start a review for the new source.');if(busy||design?.isBusy())throw Error('Finish or cancel the current operation first.');if(!designEdits&&design?.hasPendingEdits())throw Error('Apply or discard the equipment and rule edits first.');if(!edits&&(dirty||reviewDirty))throw Error('Apply or discard the pending route and review edits first.');}
  function lock(){for(const b of root.querySelectorAll('[data-trade-action]')){const action=b.dataset.tradeAction;b.disabled=(busy||design?.isBusy())&&!['cancel'].includes(action)||stale&&!['example','world','result','cancel'].includes(action);if(action==='field-ar')b.disabled||=Boolean(intake);if(['json','ifc','bcf','csv','report','project','propose','check','accept','video','field-ar'].includes(action))b.disabled||=dirty||reviewDirty||Boolean(design?.hasPendingEdits());if(action==='bcf')b.disabled||=!report?.issues.length;if(action==='propose'){const route=model?.routes.find(r=>r.id===selected);b.disabled||=!route||route.locked||route.trade==='drainage';b.title=route?.locked?'Unlock this route to request a proposal.':route?.trade==='drainage'?'Drainage needs a reviewed continuous fall. Edit the points manually.':'';}}q('[data-trade-action="cancel"]').hidden=!worker&&!recorder&&!intake;q('[data-trade-file]').disabled=busy||Boolean(design?.isBusy());q('[data-trade-route]').disabled=busy||Boolean(design?.isBusy());for(const input of root.querySelectorAll('[data-trade-field]'))input.disabled=busy||stale||Boolean(design?.isBusy());}
  function history(action){journal.push({at:new Date().toISOString(),action,model:structuredClone(model)});if(journal.length>32){journal.shift();truncated=true;}replayIndex=null;renderHistory();}
  function renderHistory(){q('[data-trade-replay]').max=Math.max(0,journal.length-1);q('[data-trade-replay]').value=replayIndex??Math.max(0,journal.length-1);q('[data-trade-history]').innerHTML=journal.map(e=>`<li><time>${esc(new Date(e.at).toLocaleTimeString())}</time> ${esc(e.action)}</li>`).join('');q('[data-trade-replay-label]').textContent=journal.length?`${truncated?'Latest 32 steps · ':''}Step ${(replayIndex??journal.length-1)+1}: ${journal[replayIndex??journal.length-1].action}`:'No recorded changes.';}
  function cancel(){supersedeIntake();workerReject?.(new DOMException('Search cancelled','AbortError'));workerReject=null;worker?.terminate();worker=null;busy=false;if(recorder&&recorder.state!=='inactive')recorder.stop();recorder=null;lock();}
  function clearView(){viewEpoch++;view?.dispose();view=null;q('[data-trade-stage]').replaceChildren();}
  async function draw(value=model,{candidate=proposal,preserve=true}={}){
    if(!value||!active)return;const previous=preserve?view?.getView():null;clearView();const stamp=viewEpoch,{parts,frame}=coordinationParts(value,{proposal:candidate});
    let module;try{module=await renderer();}catch{/* The bounded software view uses the same envelopes. */}
    if(disposed||!active||stamp!==viewEpoch)return;
    const onSelect=id=>{const routeId=parts.find(p=>p.componentId===id)?.routeId,route=value.routes.find(r=>r.id===routeId);if(route&&!dirty)void attempt(()=>select(route.id));};
    try{if(!module)throw Error('WebGL unavailable');view=module.create(q('[data-trade-stage]'),{parts,frame,onSelect});}
    catch{view=createSoftwareTwinView(q('[data-trade-stage]'),{parts,frame,onSelect});}
    if(previous)view.setView(previous);if(selected)view.select(`route:${selected}:0`);await tick();
  }
  function renderEditor(){
    q('[data-trade-route]').innerHTML='<option value="">Choose a route</option>'+model.routes.map(r=>`<option value="${esc(r.id)}">${esc(r.name)} · ${esc(TRADES[r.trade].label)}${r.locked?' · locked':''}</option>`).join('');q('[data-trade-route]').value=selected;
    const route=model.routes.find(r=>r.id===selected);q('[data-trade-editor]').hidden=!route;
    if(route){for(const key of ['name','trade','width','height','clearance','unitCost'])q(`[data-trade-field="${key}"]`).value=route[key]??'';q('[data-trade-field="locked"]').checked=route.locked;q('[data-trade-field="points"]').value=route.points.map(p=>p.map(n=>Number(n.toFixed(6))).join(', ')).join('\n');}
    dirty=false;q('[data-trade-dirty]').hidden=true;lock();
  }
  function select(id){ready({edits:true});if(dirty){q('[data-trade-route]').value=selected;throw Error('Apply or discard this route’s edits before choosing another.');}selected=id;renderEditor();view?.select(`route:${selected}:0`);view?.focus?.(`route:${selected}:0`);}
  function render(){
    if(!model)return;q('[data-trade-work]').hidden=false;report=checkCoordination(model);
    const s=report.totals;q('[data-trade-source]').textContent=model.name;q('[data-trade-binding]').textContent=`${model.obstacles.length} building envelopes · ${model.routes.length} trade routes · ${model.source.kind==='authored'?'AUTHORED EXAMPLE':model.source.scaleStatus} · source ${model.source.sha256.slice(0,12)}`;
    q('[data-trade-stats]').innerHTML=`<span><b>${s.hardClashes}</b> hard clashes</span><span><b>${s.clearanceIssues}</b> clearance issues</span><span><b>${s.openIssues}</b> open issues</span><span><b>${s.routeLength.toFixed(2)} m</b> routes</span><span><b>${s.pricedTotal.toFixed(2)} ${esc(model.currency)}</b> priced subtotal · ${s.unpricedRoutes} unpriced</span>`;
    q('[data-trade-issues]').innerHTML=report.issues.length?report.issues.map(i=>`<button type="button" class="trade-issue" data-trade-issue="${esc(i.routeId)}"><strong>${esc(i.kind.replaceAll('-',' '))}</strong><span>${esc(i.message)}</span><small>OPEN · ${i.point.map(n=>n.toFixed(2)).join(', ')} m</small></button>`).join(''):'<p class="trade-clear">'+(model.routes.length?'No envelope conflicts found in this model. Design review is still required.':'Add a route to check its fit.')+'</p>';
    q('[data-trade-checks]').innerHTML=report.checks.map(c=>`<p><strong>${c.status==='pass'?'GEOMETRY CHECK PASSED':c.status==='fail'?'OPEN ISSUES':'REVIEW NEEDED'}</strong><br>${esc(c.message)}</p>`).join('');
    for(const k of ['jurisdiction','codeEdition','reviewer','notes'])q(`[data-trade-field="${k}"]`).value=model.review[k];q('[data-trade-field="currency"]').value=model.currency;reviewDirty=false;
    renderEditor();renderHistory();design?.sync(model);lock();
  }
  async function load(next,action,{world=null,steps=null,historyTruncated=false,designState=null,intent=epoch}={}){
    if(disposed||intent!==epoch)return;const checked=normalizeCoordination(next);
    const checkedDesign=designState?await validateTradeDesignState(checked,designState,{signal:intake?.signal||signal}):null;
    if(disposed||intent!==epoch)return;cancel();const generation=epoch;design?.cancel();model=checked;proposal=null;stale=false;sourceWorld=world;selected=model.routes[0]?.id??'';journal=steps??[];truncated=historyTruncated;if(!steps?.length)history(action);replayIndex=null;q('[data-trade-proposal]').hidden=true;q('[data-trade-stale]').hidden=true;q('[data-trade-view-label]').textContent='Current design';render();await design?.restore(model,checkedDesign);if(disposed||generation!==epoch)return;await draw(model,{preserve:false});if(disposed||generation!==epoch||!model)return;say(`${action}. ${model.routes.length} trade routes ready for review.`);
  }
  async function openFile(file){
    if(!file)return;
    const intent=beginIntake(),operation=intake;
    try{
      if(/\.ifc$/i.test(file.name))say('Reading IFC geometry locally…');
      const {model:next,...options}=await readCoordinationFile(file,{height:Number(q('[data-trade-height]').value),signal:operation.signal});
      if(disposed||intent!==epoch)return;
      await load(next,`Opened ${file.name}`,{...options,intent});
    }finally{if(intake===operation)intake=null;lock();}
  }
  function openField(){
    const snapshot=model,intent=epoch;
    closeHandoff?.();
    closeHandoff=sendFieldModel(snapshot,()=>{
      if(disposed||model!==snapshot||intent!==epoch||intake)return false;
      try{ready();return true;}catch{return false;}
    });
    say('Opening a copy of the current design in AR. Pending proposals and replay steps stay here.');
  }
  function refresh(){const select=q('[data-trade-result]'),chosen=select.value,rows=getResults().filter(r=>r.artifacts?.some(a=>a.name==='scene.json'));const signature=JSON.stringify(rows.map(r=>r.key));if(select.dataset.signature!==signature){select.innerHTML='<option value="">Choose a completed model</option>'+rows.map(r=>`<option value="${esc(r.key)}">${esc(r.sourceNames?.join(', ')||r.id||'Building model')}</option>`).join('');select.value=chosen;select.dataset.signature=signature;}if(model&&sourceWorld){const nextStale=JSON.stringify(getWorld())!==sourceWorld;if(nextStale&&!stale)design?.changed('The workspace map changed. Reload the source before reviewing this design.');stale=nextStale;q('[data-trade-stale]').hidden=!stale;}lock();}
  function persistRoute(){
    ready({edits:true});const old=model.routes.find(r=>r.id===selected);if(!old)throw Error('Choose a route.');
    const raw=read('points').trim().split(/\n+/),points=raw.map(line=>{const tokens=line.trim().split(/[,\s]+/);if(tokens.some(t=>!t))throw Error('Enter all three coordinates on every line.');return tokens.map(Number);});
    const updated={...old,name:read('name').trim(),trade:read('trade'),width:numeric('width'),height:numeric('height'),clearance:numeric('clearance'),unitCost:read('unitCost').trim()===''?null:Number(read('unitCost')),points,locked:q('[data-trade-field="locked"]').checked};
    const review=Object.fromEntries(['jurisdiction','codeEdition','reviewer','notes'].map(k=>[k,read(k).trim()]));const next=normalizeCoordination({...model,routes:model.routes.map(r=>r.id===selected?updated:r),currency:read('currency').trim().toUpperCase(),review});model=next;proposal=null;q('[data-trade-proposal]').hidden=true;history(`Edited ${updated.name}`);render();void draw();say('Route saved and coordination checked.');
  }
  async function propose(){
    ready();const route=model.routes.find(r=>r.id===selected);if(!route)throw Error('Choose a route.');
    const intent=++epoch;worker=new Worker(new URL('./trade-coordination-worker.mjs',import.meta.url),{type:'module'});busy=true;lock();say('Searching for a clear route on a bounded grid…');
    const next=await new Promise((resolve,reject)=>{workerReject=reject;worker.onmessage=e=>e.data.error?reject(Error(e.data.error)):resolve(e.data.proposal);worker.onerror=()=>reject(Error('The route search could not run.'));worker.postMessage({id:intent,model,routeId:route.id});}).finally(()=>{if(intent===epoch){workerReject=null;worker?.terminate();worker=null;busy=false;lock();}});
    if(disposed||intent!==epoch)return;if(next.status!=='proposal'){say(next.reason,true);return;}proposal=next;q('[data-trade-proposal]').hidden=false;q('[data-trade-proposal-text]').textContent=`${route.name}: ${routeLength(route).toFixed(2)} m → ${routeLength({...route,points:next.points}).toFixed(2)} m. ${next.reason}`;q('[data-trade-view-label]').textContent='Proposed route · not accepted';await draw();say('Proposal ready. Inspect it and choose Accept or Reject.');
  }
  function session(){ready();const designState=design?.exportState();const saved={schema:designState?'brainsnn.trade-session.v2':'brainsnn.trade-session.v1',model,modelSha256:coordinationModelSha256(model),report:checkCoordination(model),journal:[...journal],historyTruncated:truncated,codeCompliance:'not-assessed',...(designState?{design:designState}:{})};while(new TextEncoder().encode(JSON.stringify(saved)).length>12*1024*1024&&saved.journal.length>1){saved.journal.shift();saved.historyTruncated=true;}if(new TextEncoder().encode(JSON.stringify(saved)).length>12*1024*1024)throw Error('This review is too large to reopen. Use a smaller building slice.');return saved;}
  async function exportFile(type){
    const saved=session(),options={modelSha256:saved.modelSha256};
    if(type==='json')download('coordination-review.json',JSON.stringify(saved),'application/json');
    if(type==='csv')download('coordination-quantities.csv',reportCSV(model,saved.report,options),'text/csv');
    if(type==='ifc')download('trade-coordination.ifc',coordinationIFC(model,saved.report,options),'application/x-step');
    if(type==='bcf')download('trade-coordination.bcfzip',coordinationBCF(model,saved.report,options),'application/zip');
    if(type==='report')download('coordination-report.html',reportHTML(model,saved.report,options),'text/html');
    if(type==='project'){if(!saveToProject)throw Error('Open this tool in the shared workspace to save a project.');const content_text=JSON.stringify({...saved,journal:[{at:new Date().toISOString(),action:'Saved project design snapshot',model}],historyTruncated:journal.length>1||truncated});if(new TextEncoder().encode(content_text).length>512*1024)throw Error('This review exceeds the saved-project limit. Download the complete JSON.');await saveToProject({name:model.name+' · coordination review',content_text});}
    say(type==='project'?'Choose the project for this review.':'Current design exported with source and model hashes.');
  }
  async function recordVideo(){
    ready();if(typeof MediaRecorder==='undefined'||!HTMLCanvasElement.prototype.captureStream)throw Error('This browser cannot record a canvas replay. Save the review JSON instead.');
    const types=['video/webm;codecs=vp9','video/webm;codecs=vp8','video/mp4'];const mimeType=types.find(t=>MediaRecorder.isTypeSupported(t));if(!mimeType)throw Error('No supported recording codec. Save the review JSON instead.');
    const intent=++epoch,canvas=document.createElement('canvas');canvas.width=1280;canvas.height=800;const context=canvas.getContext('2d'),stream=canvas.captureStream(10),chunks=[];
    recorder=new MediaRecorder(stream,{mimeType});const recording=recorder,complete=new Promise(resolve=>{recording.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};recording.onstop=resolve;});busy=true;lock();recording.start();
    try{for(let i=0;i<journal.length;i++){if(intent!==epoch)break;await draw(journal[i].model,{candidate:null});if(intent!==epoch||disposed)break;const source=q('[data-trade-stage] canvas');if(!source)throw Error('Video export needs the WebGL view. Save the JSON replay on this device.');
      context.fillStyle='#101b2a';context.fillRect(0,0,1280,800);context.fillStyle='#eef6ff';context.font='26px sans-serif';context.fillText('BrainSNN · recorded coordination edits',32,42);context.font='19px sans-serif';context.fillText(journal[i].action.slice(0,100),32,76);context.drawImage(source,32,100,1216,640);context.fillText(`Step ${i+1}/${journal.length} · design envelopes · code compliance not assessed`,32,780);say(`Recording saved design step ${i+1} of ${journal.length}…`);await new Promise(resolve=>setTimeout(resolve,700));}
      if(recording.state!=='inactive')recording.stop();await complete;if(intent===epoch)download('coordination-replay.'+(mimeType.startsWith('video/mp4')?'mp4':'webm'),new Blob(chunks,{type:mimeType}),mimeType);
    }finally{if(recording.state!=='inactive')recording.stop();stream.getTracks().forEach(t=>t.stop());if(intent===epoch){recorder=null;busy=false;lock();replayIndex=null;q('[data-trade-view-label]').textContent='Current design';renderHistory();await draw(model,{candidate:null});if(!disposed&&intent===epoch)say('Design replay recording finished.');}}
  }
  root.addEventListener('input',e=>{if(e.target.dataset.designField||e.target.dataset.designRole||e.target.matches('[data-trade-height]')){supersedeIntake();lock();return;}const key=e.target.dataset.tradeField;if(!key||busy)return;supersedeIntake();design?.changed('Building or route form inputs changed. Run a new review after applying or discarding them.');if(['jurisdiction','codeEdition','reviewer','currency','notes'].includes(key))reviewDirty=true;else{dirty=true;q('[data-trade-dirty]').hidden=false;}proposal=null;replayIndex=null;q('[data-trade-proposal]').hidden=true;q('[data-trade-view-label]').textContent='Current design · unapplied form edits';void draw(model,{candidate:null});lock();},{signal});
  q('[data-trade-cabinet]').addEventListener('click', e => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (window.brainsnnWorkspace?.open(e.currentTarget.href)) e.preventDefault();
  }, {signal});
  q('[data-trade-route]').addEventListener('change',e=>void attempt(()=>select(e.target.value)),{signal});
  q('[data-trade-file]').addEventListener('change',e=>void attempt(()=>openFile(e.target.files[0])),{signal});
  q('[data-trade-replay]').addEventListener('input',e=>void attempt(async()=>{ready();proposal=null;q('[data-trade-proposal]').hidden=true;replayIndex=Number(e.target.value);q('[data-trade-view-label]').textContent=`Recorded step ${replayIndex+1} · current design retained`;renderHistory();await draw(journal[replayIndex].model,{candidate:null});}),{signal});
  root.addEventListener('click',e=>{const designAction=e.target.closest('[data-design-action]')?.dataset.designAction;if(['save-connection','remove-connection','from-routes','apply-context','save-zone','remove-zone','save-volume','remove-volume','local','ai','accept','reject','discard-inputs'].includes(designAction))supersedeIntake();const issue=e.target.closest('[data-trade-issue]');if(issue){void attempt(()=>select(issue.dataset.tradeIssue));return;}const action=e.target.closest('[data-trade-action]')?.dataset.tradeAction;if(!action)return;if(['apply','review','add','remove','accept','reject','discard'].includes(action))supersedeIntake();void attempt(async()=>{
    if(action==='example'){const intent=beginIntake();await load(await coordinationExample(),'Opened authored example',{intent});return;}
    if(action==='world'){const intent=beginIntake(),world=structuredClone(getWorld()),worldJSON=JSON.stringify(world);await load(await coordinationFromWorld(world,{height:Number(q('[data-trade-height]').value)}),'Opened workspace map',{world:worldJSON,intent});return;}
    if(action==='result'){const context=getResult?.(q('[data-trade-result]').value);if(!context)throw Error('Choose a completed model from this workspace.');const index=context.job.artifacts.findIndex(a=>a.name==='scene.json');if(index<0)throw Error('The result has no compiled scene.');const intent=beginIntake(),bytes=await context.sourceClient.previewArtifact(context.job,index),digest=await sha256(bytes);if(digest!==context.job.artifacts[index].sha256)throw Error('The compiled model does not match its output manifest.');const next=coordinationFromScene(JSON.parse(new TextDecoder().decode(bytes)),digest);if(intent===epoch&&!disposed)await load(next,'Opened compiled workspace model',{intent});return;}
    if(action==='cancel'){cancel();const intent=epoch;replayIndex=null;q('[data-trade-view-label]').textContent='Current design';renderHistory();await draw(model,{candidate:null});if(!disposed&&intent===epoch)say('Search or recording cancelled. Current design kept.');return;}
    if(action==='reset-view'){view?.reset();return;}if(action==='plan-view'){const v=view?.getView();if(v)view.setView({...v,pitch:Math.PI/2-.001,yaw:0});return;}
    if(action==='current'){replayIndex=null;proposal=null;q('[data-trade-proposal]').hidden=true;q('[data-trade-view-label]').textContent='Current design';renderHistory();await draw();return;}
    if(action==='discard'){renderEditor();q('[data-trade-view-label]').textContent='Current design';await draw(model,{candidate:null});return;}
    if(action==='apply'){persistRoute();return;}
    if(action==='review'){ready({edits:true});if(dirty)throw Error('Apply or discard the pending route edits before saving review notes.');const review=Object.fromEntries(['jurisdiction','codeEdition','reviewer','notes'].map(k=>[k,read(k).trim()]));model=normalizeCoordination({...model,currency:read('currency').trim().toUpperCase(),review});proposal=null;history('Saved design review notes');q('[data-trade-proposal]').hidden=true;render();say('Review notes retained. Code compliance is not assessed automatically.');return;}
    ready();
    if(action==='field-ar'){openField();return;}
    if(action==='add'){if(model.routes.length>=LIMITS.routes)throw Error('The review supports at most 48 routes.');const {min,max}=model.bounds,c=min.map((n,i)=>(n+max[i])/2);let n=1;while([...model.routes,...model.obstacles].some(r=>r.id===`route-${n}`))n++;const route={id:`route-${n}`,name:`Route ${n}`,trade:'water',points:[[min[0]+(max[0]-min[0])*.15,c[1],c[2]],[max[0]-(max[0]-min[0])*.15,c[1],c[2]]],width:.1,height:.1,clearance:.1,locked:false,unitCost:null};model=normalizeCoordination({...model,routes:[...model.routes,route]});selected=route.id;history('Added '+route.name);render();await draw();say('Edit the new route’s dimensions and points.');}
    else if(action==='remove'){const route=model.routes.find(r=>r.id===selected);if(!route)throw Error('Choose a route.');model=normalizeCoordination({...model,routes:model.routes.filter(r=>r.id!==selected)});selected=model.routes[0]?.id??'';proposal=null;q('[data-trade-proposal]').hidden=true;history('Removed '+route.name);render();await draw();}
    else if(action==='check'){report=checkCoordination(model);history('Checked coordination');render();say(`${report.issues.length} open geometry issues. Engineering review remains pending.`);}
    else if(action==='propose')await propose();
    else if(action==='accept'){model=acceptReroute(model,proposal);history('Accepted route proposal');proposal=null;q('[data-trade-proposal]').hidden=true;q('[data-trade-view-label]').textContent='Current design';render();await draw();say('Proposal accepted and all current envelopes checked again.');}
    else if(action==='reject'){proposal=null;history('Rejected route proposal');q('[data-trade-proposal]').hidden=true;q('[data-trade-view-label]').textContent='Current design';await draw();say('Proposal rejected. Current design kept.');}
    else if(action==='video')await recordVideo();
    else if(['json','ifc','bcf','csv','report','project'].includes(action))await exportFile(action);
  });},{signal});
  design=mountTradeDesign({host:q('[data-trade-design]'),getModel:()=>model,getToken,assertReady:ready,onStateChange:lock,
    onPreview:next=>{if(!model)return;replayIndex=null;proposal=null;q('[data-trade-proposal]').hidden=true;q('[data-trade-view-label]').textContent=next?'Proposed service design · not accepted':'Current design';return draw(next||model,{candidate:null});},
    onApply:(next,action)=>{ready();supersedeIntake();model=normalizeCoordination(next);proposal=null;selected=model.routes.some(r=>r.id===selected)?selected:model.routes[0]?.id||'';history(action);q('[data-trade-proposal]').hidden=true;q('[data-trade-view-label]').textContent='Current design';render();void draw(model,{candidate:null});},
    onExample:async example=>{const intent=beginIntake();await load(example.model,'Opened authored restaurant service example',{intent,designState:{schema:'brainsnn.trade-design-state.v1',context:example.context,brief:'Coordinate these restaurant services using the entered connection points and project requirements. Keep the fixed beam obstruction open for designer review.',roles:[...new Set(example.context.connections.map(c=>c.role))],receipts:[],historyTruncated:false}});},
  });
  return {open(){active=true;design.open();study.open();refresh();void draw();},suspend(){active=false;design.suspend();study.suspend();if(recorder)cancel();clearView();},refresh,clear(){cancel();model=null;report=null;proposal=null;sourceWorld=null;journal=[];dirty=false;reviewDirty=false;stale=false;design.sync(null);clearView();q('[data-trade-work]').hidden=true;q('[data-trade-file]').value='';say('Coordination session cleared.');},dispose(){disposed=true;closeHandoff?.();design.dispose();study.dispose();cancel();abort.abort();clearView();},getReport(){return model?session():null;}};
}
