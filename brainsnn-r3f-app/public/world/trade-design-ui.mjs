import {
  DESIGN_ROLES, REVIEW_ROLES, DESIGN_SERVICES, blankTradeContext, normalizeTradeContext,
  checkTradeSemantics, prepareTradeDesign, localTradeDesign, validateTradeRun,
  tradeDesignExample, tradeDesignCanonical, tradeModelSha256,
} from './trade-design.mjs';
import {createPlanReview, validatePlanReview, validatePlanReviewForDesign} from './trade-plan-review.mjs';
import {planReviewMarkup, mountPlanReview} from './trade-plan-review-ui.mjs';

const STATE_SCHEMA = 'brainsnn.trade-design-state.v1';
const PLAN_STATE_SCHEMA = 'brainsnn.trade-design-state.v2';
const MAX_RECEIPTS = 4;
const validatedStates = new WeakMap();
const esc = value => String(value ?? '').replace(/[&<>\"']/g, c => ({38:'&amp;',60:'&lt;',62:'&gt;',34:'&quot;',39:'&#39;'}[c.charCodeAt(0)]));
const same = (a,b) => tradeDesignCanonical(a) === tradeDesignCanonical(b);
const evidence = label => ({label: String(label ?? '').trim(), sha256:null, locator:String(label ?? '').trim()});
const retainedEvidence = (previous, label) => previous && previous.label === label.trim() ? structuredClone(previous) : evidence(label);
const button = (action,label,extra='') => `<button type='button' data-design-action='${action}' ${extra}>${label}</button>`;
const field = (key,label,type='text',extra='') => `<label>${label}<input data-design-field='${key}' type='${type}' ${extra}></label>`;
const select = (key,label,options) => `<label>${label}<select data-design-field='${key}'>${options}</select></label>`;
const option = (id,label) => `<option value='${esc(id)}'>${esc(label)}</option>`;
const stamp = () => new Date().toISOString();
const sourceEqual = (a,b) => same(a?.source,b?.source);
const boundedText = (value, max) => typeof value === 'string' && value.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value);

export function tradeDesignMarkup(){
  return `<section class='trade-design' data-trade-design aria-label='Service design and independent review'>
    <header class='trade-design-heading'><div><p class='trade-kicker'>SERVICE DESIGN & REVIEW</p><h3>Give each trade the same brief.</h3><p>Describe the connections and project requirements. Compare proposed routes, then review their effect on the whole model.</p></div>${button('example','Open restaurant design example')}</header>
    <div class='trade-design-intro' data-design-empty>Open a building or the authored restaurant example to begin. Connections use explicit equipment ports and dimensions.</div>
    <div data-design-work hidden>
      ${planReviewMarkup()}
      <div class='trade-design-top'><label>Design brief<textarea data-design-field='brief' maxlength='2000' rows='3' placeholder='What should these trades achieve? Include known constraints and open questions.'></textarea></label>
      <fieldset class='trade-design-roles'><legend>Trade designers to include</legend>${Object.entries(DESIGN_ROLES).map(([key,role])=>`<label><input type='checkbox' data-design-role='${key}' checked> ${esc(role.label)}</label>`).join('')}</fieldset></div>
      <p class='trade-hint'>Only trades with defined connections can run. The AI team uses separate model calls for each selected designer and three independent reviewers. The local planner uses geometry calculations.</p>
      <details class='trade-design-inputs'><summary>Equipment, connections and project requirements <span data-design-input-count></span></summary>
        <p>Connection points are outside the equipment envelope. Dimensions, limits and protection evidence are entered design inputs; they are not inferred from an image or certified by a model.</p>
        <div class='trade-buttons'>${button('from-routes','Use current routes as connections')}${button('new-connection','New service connection')}${button('discard-inputs','Discard input edits')}</div>
        <label>Connection to edit<select data-design-connection><option value=''>New connection</option></select></label>
        <div class='trade-design-form'>
          ${field('connection-name','Connection name','text',`maxlength='120'`)}
          ${select('connection-role','Responsible trade',Object.entries(DESIGN_ROLES).map(([id,r])=>option(id,r.label)).join(''))}
          ${select('connection-service','Service',Object.keys(DESIGN_SERVICES).map(id=>option(id,id.replaceAll('-',' '))).join(''))}
          ${field('connection-route','Route identifier','text',`maxlength='80'`)}
          ${field('from-name','From equipment / terminal','text',`maxlength='120'`)}${field('to-name','To equipment / terminal','text',`maxlength='120'`)}
          ${field('from-point','From point · X, Y, Z metres','text',`placeholder='1, 2.5, 1'`)}${field('to-point','To point · X, Y, Z metres','text',`placeholder='8, 2.5, 1'`)}
          ${select('from-component','From source component',option('','Entered design point'))}${select('to-component','To source component',option('','Entered design point'))}
          ${field('width','Width · m','number',`min='.01' max='3' step='.01'`)}${field('height','Height · m','number',`min='.01' max='3' step='.01'`)}
          ${field('clearance','Clearance · m','number',`min='0' max='3' step='.01'`)}${field('rate','Entered rate / metre','number',`min='0' step='.01' placeholder='Unpriced'`)}
          ${field('max-length','Maximum route length · m','number',`min='.01' step='.01' placeholder='No supplied limit'`)}${field('min-slope','Minimum drainage fall · m/m','number',`min='0' max='1' step='.001' placeholder='No supplied fall'`)}
          ${field('requirement-source','Requirement / evidence reference','text',`maxlength='240' placeholder='Project brief, document and section'`)}
          ${select('freeze-protection','Drain protection in cold zones',option('unknown','Unknown / needs review')+option('none','No protection recorded')+option('reviewed','Protection recorded for designer review'))}
          ${field('protection-source','Protection evidence reference','text',`maxlength='240' placeholder='Reviewed method and source reference'`)}
        </div><div class='trade-buttons'>${button('save-connection','Save connection')}${button('remove-connection','Remove connection inputs')}</div>
        <div class='trade-design-secondary'>
          <details><summary>Cold zones</summary><p>Entered temperatures identify potential freezing exposure; a recorded protection method still needs engineering review.</p><label>Zone<select data-design-zone><option value=''>New zone</option></select></label><div class='trade-design-form'>${field('zone-name','Zone name','text',`maxlength='120'`)}${field('zone-min','Minimum X, Y, Z · m')}${field('zone-max','Maximum X, Y, Z · m')}${field('zone-temperature','Lowest entered temperature · °C','number',`step='.1' placeholder='Unknown'`)}${field('zone-evidence','Temperature evidence','text',`maxlength='240'`)}</div><div class='trade-buttons'>${button('save-zone','Save cold zone')}${button('remove-zone','Remove zone')}</div></details>
          <details><summary>Sprinkler and equipment protected spaces</summary><p>Check a specified clear volume against building obstacles and routes. This does not calculate sprinkler discharge, coverage or code spacing.</p><label>Protected space<select data-design-volume><option value=''>New protected space</option></select></label><div class='trade-design-form'>${select('volume-port','Related equipment port','')}${field('volume-min','Minimum X, Y, Z · m')}${field('volume-max','Maximum X, Y, Z · m')}${field('volume-exclusions','Allowed connection IDs','text',`placeholder='Comma-separated IDs, if any'`)}${field('volume-evidence','Protected-space requirement','text',`maxlength='240'`)}</div><div class='trade-buttons'>${button('save-volume','Save protected space')}${button('remove-volume','Remove protected space')}</div></details>
        </div>
        <details class='trade-design-advanced'><summary>Complete equipment and rule data</summary><p>This portable JSON contains the source-bound equipment records, ports, connections, zones and evidence references used by the editors above.</p><textarea data-design-field='context' rows='12' spellcheck='false' aria-label='Equipment and rule JSON'></textarea>${button('apply-context','Apply equipment and rule data')}</details>
        <p data-design-dirty hidden>Apply or discard these input edits before running, accepting or exporting a review.</p>
      </details>
      <div class='trade-design-checks'><div class='trade-editor-title'><h4>Project constraint checks</h4>${button('check','Check connections and requirements')}</div><div data-design-checks></div></div>
      <section class='trade-design-run'><h4>Prepare a design proposal</h4><div class='trade-buttons'>${button('local','Plan routes locally')}${button('ai','Run AI design team','class=primary')}${button('cancel','Cancel design run','hidden')}</div><label class='trade-check'><input type='checkbox' data-design-consent> Send this model, brief, equipment and project requirements to the configured AI provider.</label><p class='trade-hint' data-design-availability>Checking AI service availability…</p><details><summary>Owner connection</summary><p>Use the existing BrainSNN processing passcode. An already connected owner session is reused.</p><div class='trade-design-connect'><label>Passcode<input type='password' data-design-passcode autocomplete='current-password' maxlength='512'></label>${button('connect','Connect owner session')}</div></details></section>
      <div data-design-results></div>
      <div class='trade-buttons trade-design-handoff'>${button('export','Save design review package')}${button('report','Download design review report')}</div><p class='trade-hint'>The package keeps equipment, rule evidence and actual run receipts. The coordination IFC and BCF remain companion geometry exports. Code compliance, equipment sizing and system performance require separate engineering review.</p>
    </div><p class='trade-status' role='status' aria-live='polite' data-design-status>Open a building model to begin.</p>
  </section>`;
}

async function designTask(task,{input,report},signal){
  if(signal?.aborted)throw new DOMException('Design work cancelled','AbortError');
  if(typeof Worker==='undefined')return task==='local'?validateTradeRun(input,await localTradeDesign(input)):validateTradeRun(input,report);
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL('./trade-design-worker.mjs',import.meta.url),{type:'module'}),id=1;
    const finish=(error,value)=>{signal?.removeEventListener('abort',cancel);worker.terminate();error?reject(error):resolve(value);};
    const cancel=()=>finish(new DOMException('Design work cancelled','AbortError'));
    signal?.addEventListener('abort',cancel,{once:true});
    worker.onmessage=event=>{if(event.data?.id!==id)return;finish(event.data.error?Error(event.data.error):null,event.data.report);};
    worker.onerror=()=>finish(Error('The background design check could not complete.'));
    try{worker.postMessage({id,task,input,...(report?{report}:{})});}catch(error){finish(error);}
  });
}

export async function validateTradeDesignState(model, saved, {signal}={}){
  const withPlan=saved?.schema===PLAN_STATE_SCHEMA;
  if(!saved || ![STATE_SCHEMA,PLAN_STATE_SCHEMA].includes(saved.schema) || !boundedText(saved.brief,2000) || !Array.isArray(saved.roles)
    || saved.roles.some(r=>!Object.hasOwn(DESIGN_ROLES,r)) || new Set(saved.roles).size!==saved.roles.length
    || typeof saved.historyTruncated!=='boolean' || Object.keys(saved).length!==(withPlan?7:6)
    || !Array.isArray(saved.receipts) || saved.receipts.length>MAX_RECEIPTS) throw Error('Invalid saved service design state.');
  if(Object.keys(saved).some(k=>!['schema','context','brief','roles','receipts','historyTruncated',...(withPlan?['planReview']:[])].includes(k))) throw Error('Unknown saved service design field.');
  const context=normalizeTradeContext(model,saved.context), receipts=[];
  for(const receipt of saved.receipts){
    if(!receipt || Object.keys(receipt).length!==4 || Object.keys(receipt).some(k=>!['input','report','decision','decidedAt'].includes(k))
      || !['pending','accepted','rejected'].includes(receipt.decision)
      || receipt.decision==='pending' && receipt.decidedAt!==null
      || receipt.decision!=='pending' && (typeof receipt.decidedAt!=='string'||!Number.isFinite(Date.parse(receipt.decidedAt)))
      || !sourceEqual(model,receipt.input?.model)) throw Error('Saved design receipt belongs to another source or has an invalid decision.');
    const input=await prepareTradeDesign(receipt.input);
    if(!same(input,receipt.input)) throw Error('Saved design input has changed.');
    const report=await designTask('validate',{input,report:receipt.report},signal);
    if(receipt.decidedAt!==null&&Date.parse(receipt.decidedAt)<Date.parse(report.execution.completedAt))throw Error('A recorded decision cannot precede its design run.');
    receipts.push({input,report,decision:receipt.decision,decidedAt:receipt.decidedAt});
  }
  const state={schema:withPlan?PLAN_STATE_SCHEMA:STATE_SCHEMA,context,brief:saved.brief,roles:[...saved.roles],receipts,historyTruncated:saved.historyTruncated,...(withPlan?{planReview:validatePlanReviewForDesign(saved.planReview,model,context,saved.brief,saved.roles,receipts)}:{})};validatedStates.set(state,tradeModelSha256(model));return state;
}

async function responseJSON(response,limit=2*1024*1024){
  const reader=response.body?.getReader();if(!reader)throw Error('The design service returned an empty response.');
  const chunks=[];let size=0;
  try{for(;;){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>limit)throw Error('The design response exceeds its size limit.');chunks.push(value);}}
  finally{void reader.cancel().catch(()=>{});}
  const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  let result;try{result=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{throw Error('The design service returned invalid JSON.');}
  if(!response.ok)throw Error(typeof result?.detail==='string'?result.detail.slice(0,400):`Design request failed (${response.status}).`);
  return result;
}

export function mountTradeDesign({host,getModel,getToken=()=>null,assertReady=()=>{},onApply,onPreview=()=>{},onStateChange=()=>{},onExample}){
  const q=s=>host.querySelector(s), read=key=>q(`[data-design-field=${key}]`).value;
  const abort=new AbortController();let disposed=false,active=true,epoch=0,controller=null,busy=false,dirty=false,enabled=false;
  let context=null,modelKey='',sourceKey='',receipts=[],historyTruncated=false,api=null,ownerToken=null,selectedConnection='',selectedZone='',selectedVolume='',candidateCurrent=false,applying=false;
  let brief='Coordinate these services using the entered connection points and project requirements. Keep unresolved engineering questions visible.';
  let roles=Object.keys(DESIGN_ROLES),planLedger=null;
  const say=(text,error=false)=>{q('[data-design-status]').textContent=text;q('[data-design-status]').classList.toggle('error',error);};
  const number=key=>read(key).trim()===''?null:Number(read(key));
  const point=key=>{const values=read(key).trim().split(/[,\s]+/);if(values.length!==3||values.some(v=>!v||!Number.isFinite(Number(v))))throw Error('Enter three finite X, Y, Z coordinates.');return values.map(Number);};
  const put=(key,value)=>{q(`[data-design-field=${key}]`).value=value??'';};
  const latest=()=>receipts.at(-1);
  const presentRoles=()=>new Set(context?.connections.map(c=>c.role)||[]);
  const nextId=(prefix,values)=>{let n=1;const used=new Set(values.map(v=>v.id));while(used.has(`${prefix}-${n}`))n++;return `${prefix}-${n}`;};
  const download=(name,data,type)=>{const url=URL.createObjectURL(new Blob([data],{type})),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1500);};
  const attempt=fn=>{let intent;return Promise.resolve().then(()=>{try{return fn();}finally{intent=epoch;}}).catch(error=>{if(!disposed&&intent===epoch&&error.name!=='AbortError')say(error.message,true);});};
  const planUI=mountPlanReview({host:q('[data-plan-review]'),assertReady:options=>{if(options?.designEdits&&dirty)throw Error('Apply or discard the equipment and rule edits before saving a plan requirement.');assertReady(options);},
    getState:()=>{const active=roles.filter(role=>presentRoles().has(role));return {model:getModel(),context,brief,roles:active.length?active:roles.length?roles:Object.keys(DESIGN_ROLES),receipts,ledger:planLedger};},
    onContext:saveContext,onLedger:ledger=>{planLedger=ledger;if(ledger.entries.length)enabled=true;controls();},
    onDirty:pending=>{if(pending===false)controls();else invalidate('Plan inputs have unapplied edits.');},
  });
  function invalidate(message,{pending=false}={}){
    epoch++;controller?.abort();controller=null;busy=false;candidateCurrent=false;
    if(pending){dirty=true;q('[data-design-dirty]').hidden=false;}
    void onPreview(null);controls();renderResults();if(message)say(message);
  }
  function controls(){
    const model=getModel(), hasConnections=Boolean(context?.connections.length);
    for(const element of host.querySelectorAll('[data-design-action]')){
      const action=element.dataset.designAction;
      element.disabled=busy&&!['cancel'].includes(action);
      if(['local','ai','accept','preview','export','report','check'].includes(action))element.disabled||=!model||dirty||planUI.hasPendingEdits();
      if(['local','ai'].includes(action))element.disabled||=!hasConnections||!roles.some(r=>presentRoles().has(r))||!planUI.canRun();
      if(action==='ai')element.disabled||=!api?.available;
      if(['accept','preview','reject'].includes(action))element.disabled||=!candidateCurrent;
      if(['export','report'].includes(action))element.disabled||=!enabled;
    }
    q('[data-design-action=cancel]').hidden=!busy;
    for(const element of host.querySelectorAll('input,textarea,select'))element.disabled=busy;
    for(const box of host.querySelectorAll('[data-design-role]'))box.disabled=busy||!presentRoles().has(box.dataset.designRole);
    planUI.lock(busy);q('[data-design-work]').hidden=!model;q('[data-design-empty]').hidden=Boolean(model);onStateChange();
  }
  function renderConnection(){
    const connection=context?.connections.find(c=>c.id===selectedConnection), model=getModel();if(!model)return;
    const from=context.ports.find(p=>p.id===connection?.fromPortId),to=context.ports.find(p=>p.id===connection?.toPortId);
    const fromEquipment=context.equipment.find(e=>e.id===from?.equipmentId),toEquipment=context.equipment.find(e=>e.id===to?.equipmentId);
    const max=context.rules.find(r=>r.type==='maximum-length'&&r.connectionId===connection?.id),fall=context.rules.find(r=>r.type==='gravity-fall'&&r.connectionId===connection?.id),freeze=context.rules.find(r=>r.type==='freeze-exposure'&&r.connectionId===connection?.id);
    put('connection-name',connection?.name||'');put('connection-role',connection?.role||'water');put('connection-service',from?.service||'cold-water');
    put('connection-route',connection?.routeId||nextId('service-route',[...model.routes,...model.obstacles]));
    put('from-name',fromEquipment?.name||'');put('to-name',toEquipment?.name||'');put('from-point',from?.point.join(', ')||'');put('to-point',to?.point.join(', ')||'');
    for(const key of ['from-component','to-component'])q(`[data-design-field=${key}]`).innerHTML=option('','Entered design point')+model.obstacles.map(o=>option(o.id,o.name)).join('');
    put('from-component',fromEquipment?.componentId||'');put('to-component',toEquipment?.componentId||'');
    for(const key of ['width','height','clearance'])put(key,connection?.[key]??.1);put('rate',connection?.unitCost??'');
    put('max-length',max?.maxLengthM??'');put('min-slope',fall?.minSlope??'');put('requirement-source',max?.evidence.label||fall?.evidence.label||fromEquipment?.evidence.label||'');
    put('freeze-protection',freeze?.protection||'unknown');put('protection-source',freeze?.protectionEvidence.label||'');
  }
  function renderInputs(){
    const model=getModel();if(!model||!context)return;
    q('[data-design-input-count]').textContent=`${context.connections.length} connections · ${context.rules.length} rules`;
    q('[data-design-connection]').innerHTML=option('','New connection')+context.connections.map(c=>option(c.id,c.name)).join('');q('[data-design-connection]').value=selectedConnection;
    q('[data-design-zone]').innerHTML=option('','New zone')+context.zones.map(z=>option(z.id,z.name)).join('');q('[data-design-zone]').value=selectedZone;
    q('[data-design-volume]').innerHTML=option('','New protected space')+context.rules.filter(r=>r.type==='protected-volume').map(r=>option(r.id,r.id)).join('');q('[data-design-volume]').value=selectedVolume;
    q('[data-design-field=volume-port]').innerHTML=context.ports.map(p=>option(p.id,p.name)).join('');
    put('brief',brief);put('context',JSON.stringify(context,null,2));
    for(const box of host.querySelectorAll('[data-design-role]'))box.checked=roles.includes(box.dataset.designRole);
    renderConnection();renderZone();renderVolume();dirty=false;q('[data-design-dirty]').hidden=true;planUI.refresh({reset:true});controls();renderChecks();
  }
  function renderZone(){const zone=context?.zones.find(z=>z.id===selectedZone);put('zone-name',zone?.name||'');put('zone-min',zone?.min.join(', ')||'');put('zone-max',zone?.max.join(', ')||'');put('zone-temperature',zone?.temperatureC??'');put('zone-evidence',zone?.evidence.label||'');}
  function renderVolume(){const rule=context?.rules.find(r=>r.id===selectedVolume&&r.type==='protected-volume');put('volume-port',rule?.portId||context?.ports[0]?.id||'');put('volume-min',rule?.min.join(', ')||'');put('volume-max',rule?.max.join(', ')||'');put('volume-exclusions',rule?.excludeConnectionIds.join(', ')||'');put('volume-evidence',rule?.evidence.label||'');}
  function renderChecks(){
    if(!context||!getModel())return;
    let checks;try{checks=checkTradeSemantics(getModel(),context);}catch(error){q('[data-design-checks]').innerHTML=`<p class='error'>Project checks need updated inputs: ${esc(error.message)}</p>`;return;}
    q('[data-design-checks]').innerHTML=`<p class='trade-design-totals'>${checks.totals.passed} passed · ${checks.totals.failed} failed · ${checks.totals.notEvaluated} not evaluated</p>`+checks.checks.map(c=>`<article class='trade-design-finding' data-status='${esc(c.status)}'><strong>${esc(c.status.replaceAll('-',' '))} · ${esc(c.type.replaceAll('-',' '))}</strong><p>${esc(c.message)}</p>${c.ruleId?`<small>Project requirement: ${esc(c.ruleId)}</small>`:''}</article>`).join('');
  }
  function renderResults(){
    planUI.refresh();
    const receipt=latest();if(!receipt){q('[data-design-results]').innerHTML='';return;}
    const report=receipt.report, isAI=report.execution.mode==='ai-team';
    q('[data-design-results]').innerHTML=`<section class='trade-design-proposal'><div class='trade-editor-title'><h4>${isAI?'AI design team review':'Local route proposal'}</h4><span>${esc(receipt.decision.toUpperCase())}${!candidateCurrent&&receipt.decision==='pending'?' · EARLIER INPUTS':''}</span></div><p>${isAI?`${report.execution.callCount} recorded provider calls. Three independent review roles evaluate the combined candidate.`:'Geometry planner only. No AI provider was called and no independent AI review is claimed.'}</p><p>${report.geometry?.totals?.openIssues??0} geometric issues · ${report.semantics?.totals?.failed??0} failed project checks · ${report.semantics?.totals?.notEvaluated??0} checks not evaluated.</p><div class='trade-buttons'>${button('preview','Preview proposed design')}${button('accept','Accept design proposal','class=primary')}${button('reject','Reject proposal')}</div><p class='trade-hint'>Acceptance records a design choice. It does not approve code compliance or equipment performance. Open findings stay in the review.</p><details class='trade-design-open-findings'><summary>Open findings in this proposal</summary>${report.semantics.checks.filter(c=>c.status!=='pass').map(c=>`<p><strong>${esc(c.status)} · ${esc(c.type)}</strong><br>${esc(c.message)}</p>`).join('')}${report.geometry.issues.slice(0,100).map(i=>`<p>${esc(i.kind)}: ${esc(i.message)}</p>`).join('')}${report.geometry.issues.length>100?'<p>The complete geometry findings are retained in the review package.</p>':''}${!report.semantics.findings.length&&!report.geometry.issues.length?'<p>No open computed findings. Engineering review remains required.</p>':''}</details><div class='trade-design-transcript'>${report.stages.map(stage=>`<article><strong>${esc(DESIGN_ROLES[stage.role]?.label||REVIEW_ROLES[stage.role]?.label||stage.role)}${stage.revision?' · revision':''}</strong><p>${esc(stage.output.summary)}</p>${stage.toolResults.map(t=>`<p class='trade-design-tool'>${esc(t.routeId)} · ${esc(t.status)}: ${esc(t.reason)}</p>`).join('')}${(stage.output.requests||[]).map(r=>`<p class='trade-design-request'>To ${esc(DESIGN_ROLES[r.toRole]?.label||r.toRole)}: ${esc(r.message)}</p>`).join('')}${(stage.output.findings||[]).map(f=>`<p class='trade-design-request'>${esc(f.severity)}: ${esc(f.message)}</p>`).join('')}${(stage.output.questions||[]).map(s=>`<p>Open question: ${esc(s)}</p>`).join('')}</article>`).join('')}</div><small>Input ${esc(report.inputSha256)}<br>Candidate ${esc(report.candidateModelSha256)}<br>Provider identity and imported decisions are declarations, not signed attestations.</small></section>`;
    controls();
  }
  function saveContext(value,message){
    if(planUI.hasPendingEdits())throw Error('Save or discard plan edits before changing the equipment and rule inputs.');
    assertReady({designEdits:true});const next=normalizeTradeContext(getModel(),value);invalidate();context=next;enabled=true;roles=roles.filter(r=>presentRoles().has(r));if(!roles.length)roles=[...presentRoles()];renderInputs();say(message);
  }
  function saveConnection(){
    const next=structuredClone(context),old=next.connections.find(c=>c.id===selectedConnection),id=old?.id||nextId('connection',next.connections);
    const role=read('connection-role'),trade=DESIGN_ROLES[role].trade,service=read('connection-service');
    const previousRules=Object.fromEntries(['maximum-length','gravity-fall','freeze-exposure'].map(type=>[type,next.rules.find(r=>r.type===type&&r.connectionId===id)]));
    const oldFrom=next.ports.find(p=>p.id===old?.fromPortId),oldEquipment=next.equipment.find(e=>e.id===oldFrom?.equipmentId);
    const shownReference=previousRules['maximum-length']?.evidence.label||previousRules['gravity-fall']?.evidence.label||oldEquipment?.evidence.label||'';
    const changedReference=read('requirement-source').trim()!==shownReference;
    const requirementEvidence=previous=>previous&&!changedReference?structuredClone(previous):evidence(read('requirement-source'));
    const fromId=old?.fromPortId||`${id}-from`,toId=old?.toPortId||`${id}-to`;
    for(const [side,portId] of [['from',fromId],['to',toId]]){
      const previous=next.ports.find(p=>p.id===portId),equipmentId=previous?.equipmentId||`${id}-${side}-equipment`,priorEquipment=next.equipment.find(e=>e.id===equipmentId);
      const equipment={id:equipmentId,name:read(`${side}-name`).trim()||`${read('connection-name')} ${side}`,kind:priorEquipment?.kind||'service-terminal',componentId:read(`${side}-component`)||null,evidence:requirementEvidence(priorEquipment?.evidence)};
      const equipmentIndex=next.equipment.findIndex(e=>e.id===equipmentId);if(equipmentIndex<0)next.equipment.push(equipment);else next.equipment[equipmentIndex]=equipment;
      const port={id:portId,name:previous?.name||equipment.name,equipmentId,trade,service,point:point(`${side}-point`)};
      const portIndex=next.ports.findIndex(p=>p.id===portId);if(portIndex<0)next.ports.push(port);else next.ports[portIndex]=port;
    }
    const connection={id,name:read('connection-name').trim(),role,fromPortId:fromId,toPortId:toId,routeId:read('connection-route').trim(),width:number('width'),height:number('height'),clearance:number('clearance'),unitCost:number('rate')};
    const connectionIndex=next.connections.findIndex(c=>c.id===id);if(connectionIndex<0)next.connections.push(connection);else next.connections[connectionIndex]=connection;
    for(const [type,key,property,suffix] of [['maximum-length','max-length','maxLengthM','length'],['gravity-fall','min-slope','minSlope','fall']]){
      const previous=previousRules[type],value=number(key);if(previous)next.rules=next.rules.filter(r=>r.id!==previous.id);
      if(value!==null)next.rules.push({id:previous?.id||nextId(`${id}-${suffix}`,next.rules),type,connectionId:id,[property]:value,evidence:requirementEvidence(previous?.evidence)});
    }
    const freeze=previousRules['freeze-exposure'];
    if(freeze||role==='drainage'&&next.zones.length){
      if(freeze)next.rules=next.rules.filter(r=>r.id!==freeze.id);
      next.rules.push({id:freeze?.id||nextId(`${id}-freeze`,next.rules),type:'freeze-exposure',connectionId:id,zoneIds:freeze?.zoneIds||next.zones.map(z=>z.id),protection:read('freeze-protection'),protectionEvidence:retainedEvidence(freeze?.protectionEvidence,read('protection-source')),evidence:requirementEvidence(freeze?.evidence)});
    }
    normalizeTradeContext(getModel(),next);selectedConnection=id;saveContext(next,'Connection saved. Existing source references and additional rules retained. Run a new proposal for these inputs.');
  }
  function fromRoutes(){
    const next=structuredClone(context), model=getModel();
    for(const route of model.routes){
      if(next.connections.some(c=>c.routeId===route.id))continue;
      const role=Object.keys(DESIGN_ROLES).find(r=>r!=='kitchen-exhaust'&&DESIGN_ROLES[r].trade===route.trade);if(!role)continue;
      const service=({hvac:'supply-air',gas:'natural-gas',water:'cold-water',drainage:'gravity-drain',power:'electrical-power',fire:'fire-water'})[role],id=nextId('connection',next.connections);
      for(const [side,index] of [['from',0],['to',route.points.length-1]]){
        const key=`${id}-${side}`;next.equipment.push({id:key,name:`${route.name} ${side}`,kind:'service-terminal',componentId:null,evidence:evidence('Existing entered route endpoint')});next.ports.push({id:`${key}-port`,name:`${route.name} ${side}`,equipmentId:key,trade:route.trade,service,point:route.points[index]});
      }
      next.connections.push({id,name:route.name,role,fromPortId:`${id}-from-port`,toPortId:`${id}-to-port`,routeId:route.id,width:route.width,height:route.height,clearance:route.clearance,unitCost:route.unitCost});
    }
    saveContext(next,'Current route endpoints retained as design connections. Review service types and add sourced project requirements.');
  }
  async function prepared(){assertReady();if(dirty)throw Error('Apply or discard the equipment and rule edits first.');return prepareTradeDesign({model:getModel(),context,brief,roles:roles.filter(r=>presentRoles().has(r))});}
  async function run(mode){
    if(!planUI.canRun())throw Error('Read and check the current plan inputs before building a proposal.');
    const startedEpoch=epoch,input=await prepared();if(disposed||!active||startedEpoch!==epoch)return;if(mode==='ai'&&!q('[data-design-consent]').checked)throw Error('Approve sending this design and its requirements before running the AI team.');
    const token=mode==='ai'?(ownerToken||await getToken()):null;if(disposed||!active||startedEpoch!==epoch)return;if(mode==='ai'&&!token)throw Error('Connect an owner session before running the AI team.');
    invalidate();const intent=epoch;busy=true;controller=new AbortController();const signal=controller.signal;controls();say(mode==='ai'?'The selected trade designers and independent reviewers are working on one proposed model…':'Calculating routes and checking the entered project requirements…');
    try{
      let report;
      if(mode==='local'){report=await designTask('local',{input},signal);}
      else{const response=await fetch('/api/world/trade-review/run',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`},body:JSON.stringify({model:input.model,context:input.context,brief:input.brief,roles:input.roles,inputSha256:input.inputSha256,consent:true}),signal});const result=await responseJSON(response);report=result.report;}
      if(mode!=='local')report=await designTask('validate',{input,report},signal);if(disposed||intent!==epoch||signal.aborted)return;
      const fresh=await prepareTradeDesign({model:getModel(),context,brief,roles:roles.filter(r=>presentRoles().has(r))});if(fresh.inputSha256!==input.inputSha256)throw Error('The design changed during review. Run again using the current inputs.');
      await planUI.recordBuild(input,report);if(disposed||intent!==epoch||signal.aborted)return;
      receipts.push({input,report,decision:'pending',decidedAt:null});if(receipts.length>MAX_RECEIPTS){receipts.shift();historyTruncated=true;}candidateCurrent=true;enabled=true;renderResults();say(mode==='ai'?'AI design review complete. Inspect the proposed geometry and all open findings.':'Local route proposal ready. Review the geometry and unresolved project requirements.');
    }catch(error){if(!disposed&&intent===epoch&&error.name!=='AbortError')say(error.message,true);}
    finally{if(intent===epoch){busy=false;controller=null;controls();}}
  }
  async function accept(){
    const intent=epoch,receipt=latest();if(!receipt||!candidateCurrent)throw Error('Run a proposal against the current design first.');const input=await prepared();if(disposed||intent!==epoch)return;if(input.inputSha256!==receipt.input.inputSha256)throw Error('This proposal belongs to earlier design inputs.');
    const report=await designTask('validate',{input,report:receipt.report},abort.signal);if(disposed||!active||intent!==epoch||!candidateCurrent)return;assertReady();applying=true;try{await onApply(report.model,'Accepted service design proposal');}finally{applying=false;}if(disposed||intent!==epoch)return;
    receipt.decision='accepted';receipt.decidedAt=stamp();candidateCurrent=false;modelKey=tradeModelSha256(getModel());renderChecks();renderResults();say('Proposed routes accepted. Remaining geometric and engineering findings stay open.');
  }
  function savedState(){
    if(!enabled)return null;if(dirty||planUI.hasPendingEdits())throw Error('Apply or discard equipment and rule edits before exporting.');
    const checkedContext=normalizeTradeContext(getModel(),context),withPlan=Boolean(planLedger?.entries.length);return structuredClone({schema:withPlan?PLAN_STATE_SCHEMA:STATE_SCHEMA,context:checkedContext,brief,roles,receipts,historyTruncated,...(withPlan?{planReview:validatePlanReview(planLedger,getModel())}:{})});
  }
  async function exportPackage(html=false){
    assertReady();const intent=epoch,snapshot=savedState();if(!snapshot)throw Error('Add service design inputs first.');const model=structuredClone(getModel());
    const state=await validateTradeDesignState(model,snapshot,{signal:abort.signal});
    if(disposed||!active||intent!==epoch||!getModel()||tradeModelSha256(getModel())!==tradeModelSha256(model))return;
    const packet={schema:'brainsnn.trade-design-package.v1',model,modelSha256:tradeModelSha256(model),design:state,codeCompliance:'not-assessed'};
    if(new TextEncoder().encode(JSON.stringify(packet)).length>8*1024*1024)throw Error('The design review package exceeds 8 MiB. Export a smaller model slice.');
    if(!html){download('service-design-review.json',JSON.stringify(packet),'application/json');say('Equipment, requirements and actual review receipts exported.');return;}
    const checks=checkTradeSemantics(model,state.context),receipt=state.receipts.at(-1);
    const content=`<!doctype html><html lang='en'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><meta http-equiv='Content-Security-Policy' content="default-src 'none'; style-src 'unsafe-inline'"><title>Service design review · BrainSNN</title><style>body{max-width:1000px;margin:40px auto;padding:0 24px;font:16px/1.6 system-ui;color:#172536}h1{font-size:36px}article{padding:14px 0;border-bottom:1px solid #ccd5df}small{overflow-wrap:anywhere}pre{white-space:pre-wrap;overflow-wrap:anywhere}th,td{text-align:left;padding:8px;border-bottom:1px solid #ddd}table{border-collapse:collapse;width:100%}@media print{details{display:none}}</style></head><body><h1>${esc(model.name)} · service design review</h1><p>${esc(state.brief)}</p><p>Design study. Engineering design and code compliance remain unassessed. Requirements are supplied project inputs; recorded decisions and provider identity are declarations.</p><h2>Service connections</h2><table><tr><th>Connection</th><th>Trade</th><th>Route</th></tr>${state.context.connections.map(c=>`<tr><td>${esc(c.name)}</td><td>${esc(DESIGN_ROLES[c.role].label)}</td><td>${esc(c.routeId)}</td></tr>`).join('')}</table><h2>Computed project checks</h2>${checks.checks.map(c=>`<article><strong>${esc(c.status)} · ${esc(c.type)}</strong><p>${esc(c.message)}</p></article>`).join('')}${receipt?`<h2>Latest recorded run · ${esc(receipt.decision)}</h2><p>${receipt.report.execution.callCount} model calls; ${esc(receipt.report.execution.mode)}. Findings below belong to the input hash recorded with that run.</p>${receipt.report.stages.map(s=>`<article><strong>${esc(s.role)}</strong><p>${esc(s.output.summary)}</p>${(s.output.findings||[]).map(f=>`<p>${esc(f.severity)}: ${esc(f.message)}</p>`).join('')}</article>`).join('')}`:''}${state.planReview?`<h2>Plan review and expert corrections</h2><p>Named declarations bound to exact inputs; not engineering certification.</p>${state.planReview.entries.map(entry=>`<article><strong>${esc(entry.kind==='stage'?entry.stage+' · '+entry.decision:'Correction · '+entry.ruleId)}</strong><p>${esc(entry.reviewer)} · ${esc(entry.note)}</p><small>${esc(entry.binding.inputSha256)}</small></article>`).join('')}`:''}<h2>Source</h2><small>Source SHA-256: ${esc(model.source.sha256)}<br>Current model SHA-256: ${esc(packet.modelSha256)}</small><details><summary>Complete source-bound review data</summary><pre>${esc(JSON.stringify(packet,null,2))}</pre></details></body></html>`;
    download('service-design-review.html',content,'text/html');say('Printable service design report exported.');
  }
  async function connect(){
    const passcode=q('[data-design-passcode]').value;if(!passcode)throw Error('Enter your existing processing passcode.');
    const intent=epoch;const response=await fetch('/api/world/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({passcode})});const result=await responseJSON(response,16384);
    if(disposed||intent!==epoch)return;if(result.kind!=='owner')throw Error('An owner session is required for AI design review.');ownerToken=result.token||null;q('[data-design-passcode]').value='';if(!ownerToken)throw Error('The server did not return an owner session.');say('Owner session connected for this tab.');
  }
  async function checkAvailability(){
    try{const response=await fetch('/api/world/trade-review/status',{cache:'no-store',signal:abort.signal});api=await responseJSON(response,16384);if(disposed)return;q('[data-design-availability]').textContent=api.available?`AI service ready · ${api.model||'configured model'} · up to ${api.limits?.maxCalls||11} calls per full team run. An owner session is required.`:'AI design service is not configured here. The local planner and project checks are available.';}
    catch(error){if(disposed)return;api={available:false};q('[data-design-availability]').textContent='AI service unavailable. Local design and project checks remain available.';}controls();
  }
  function sync(model){
    if(!model){invalidate();planLedger=null;context=null;modelKey='';sourceKey='';receipts=[];enabled=false;controls();return;}
    const key=tradeModelSha256(model),source=tradeDesignCanonical(model.source);if(key===modelKey)return;
    if(source!==sourceKey){invalidate();sourceKey=source;context=blankTradeContext(model);planLedger=createPlanReview(model);receipts=[];historyTruncated=false;enabled=false;selectedConnection='';selectedZone='';selectedVolume='';}
    else if(!applying||latest()?.report.candidateModelSha256!==key){invalidate('The building or route design changed. Previous team proposals require a new run.');}
    modelKey=key;renderInputs();renderResults();
  }
  async function restore(model,state){
    const intent=epoch,key=tradeModelSha256(model),validated=state?(validatedStates.get(state)===key?state:await validateTradeDesignState(model,state,{signal:abort.signal})):null;
    if(disposed||intent!==epoch||!getModel()||tradeModelSha256(getModel())!==key)return;
    invalidate();const restoredEpoch=epoch;modelKey=key;sourceKey=tradeDesignCanonical(model.source);context=validated?.context||blankTradeContext(model);planLedger=validated?.planReview||createPlanReview(model);brief=validated?.brief||brief;roles=validated?.roles||Object.keys(DESIGN_ROLES);receipts=validated?.receipts||[];historyTruncated=validated?.historyTruncated||false;enabled=Boolean(validated);selectedConnection=context.connections[0]?.id||'';selectedZone='';selectedVolume='';renderInputs();
    const receipt=latest();if(receipt?.decision==='pending'){
      try{const input=await prepareTradeDesign({model,context,brief,roles:roles.filter(r=>presentRoles().has(r))});if(disposed||restoredEpoch!==epoch)return;candidateCurrent=input.inputSha256===receipt.input.inputSha256;}catch{candidateCurrent=false;}
    }
    if(disposed||restoredEpoch!==epoch)return;renderResults();say(validated?'Service design inputs and validated run receipts restored.':'Add service connections and project requirements.');
  }
  host.addEventListener('input',event=>{
    if(busy)return;const key=event.target.dataset.designField;
    if(key==='brief'){brief=event.target.value;enabled=true;invalidate('Brief changed. Run a new review for these inputs.');}
    else if(key)invalidate('Service design inputs have unapplied edits.',{pending:true});
  },{signal:abort.signal});
  host.addEventListener('change',event=>{
    if(event.target.matches('[data-design-role]')){roles=[...host.querySelectorAll('[data-design-role]:checked')].map(x=>x.dataset.designRole);enabled=true;invalidate('Trade selection changed.');}
    else if(event.target.matches('[data-design-connection]')){if(dirty){event.target.value=selectedConnection;say('Apply or discard input edits before selecting another connection.',true);return;}selectedConnection=event.target.value;renderConnection();}
    else if(event.target.matches('[data-design-zone]')){if(dirty){event.target.value=selectedZone;say('Apply or discard input edits before selecting another zone.',true);return;}selectedZone=event.target.value;renderZone();}
    else if(event.target.matches('[data-design-volume]')){if(dirty){event.target.value=selectedVolume;say('Apply or discard input edits before selecting another protected space.',true);return;}selectedVolume=event.target.value;renderVolume();}
  },{signal:abort.signal});
  host.addEventListener('click',event=>{
    const action=event.target.closest('[data-design-action]')?.dataset.designAction;if(!action)return;
    void attempt(async()=>{
      if(['save-connection','remove-connection','from-routes','apply-context','save-zone','remove-zone','save-volume','remove-volume','discard-inputs'].includes(action)&&planUI.hasPendingEdits())throw Error('Save or discard plan edits before changing the equipment and rule inputs.');
      if(action==='example'){invalidate();const intent=epoch;const example=await tradeDesignExample();if(disposed||intent!==epoch)return;await onExample(example);return;}
      if(action==='cancel'){invalidate('Design run cancelled. Current model retained.');return;}
      if(action==='connect'){await connect();return;}
      if(action==='discard-inputs'){renderInputs();say('Unapplied equipment and requirement edits discarded.');return;}
      if(action==='new-connection'){if(dirty)throw Error('Apply or discard the current input edits first.');selectedConnection='';renderConnection();return;}
      if(action==='save-connection'){saveConnection();return;}
      if(action==='from-routes'){fromRoutes();return;}
      if(action==='apply-context'){saveContext(JSON.parse(read('context')),'Equipment and project requirements applied.');return;}
      if(action==='remove-connection'){
        const next=structuredClone(context),connection=next.connections.find(c=>c.id===selectedConnection);if(!connection)throw Error('Choose a connection first.');
        next.connections=next.connections.filter(c=>c.id!==connection.id);next.rules=next.rules.filter(r=>r.connectionId!==connection.id).map(r=>['protected-volume','plan-reservation'].includes(r.type)?{...r,excludeConnectionIds:r.excludeConnectionIds.filter(id=>id!==connection.id)}:r);
        selectedConnection='';saveContext(next,'Connection inputs removed. Existing geometry stays in the route editor.');return;
      }
      if(action==='save-zone'){
        const next=structuredClone(context),id=selectedZone||nextId('zone',next.zones),zone={id,name:read('zone-name').trim(),min:point('zone-min'),max:point('zone-max'),temperatureC:number('zone-temperature'),evidence:retainedEvidence(next.zones.find(z=>z.id===id)?.evidence,read('zone-evidence'))};
        next.zones=next.zones.filter(z=>z.id!==id);next.zones.push(zone);selectedZone=id;saveContext(next,'Cold zone saved. Add its freezing-exposure check to the affected drainage connections.');return;
      }
      if(action==='remove-zone'){const dependent=context.rules.filter(r=>r.type==='freeze-exposure'&&r.zoneIds.includes(selectedZone));if(dependent.length)throw Error('This zone is used by freezing-exposure rules. Update those rules in the complete equipment and rule data before removing the zone.');const next=structuredClone(context);next.zones=next.zones.filter(z=>z.id!==selectedZone);next.rules=next.rules.map(r=>r.type==='freeze-exposure'?{...r,zoneIds:r.zoneIds.filter(id=>id!==selectedZone)}:r);selectedZone='';saveContext(next,'Zone removed. Affected checks require review.');return;}
      if(action==='save-volume'){
        const next=structuredClone(context),id=selectedVolume||nextId('protected-space',next.rules),rule={id,type:'protected-volume',portId:read('volume-port'),min:point('volume-min'),max:point('volume-max'),excludeConnectionIds:read('volume-exclusions').split(',').map(s=>s.trim()).filter(Boolean),evidence:retainedEvidence(next.rules.find(r=>r.id===id)?.evidence,read('volume-evidence'))};
        next.rules=next.rules.filter(r=>r.id!==id);next.rules.push(rule);selectedVolume=id;saveContext(next,'Protected-space requirement saved.');return;
      }
      if(action==='remove-volume'){const next=structuredClone(context);next.rules=next.rules.filter(r=>r.id!==selectedVolume);selectedVolume='';saveContext(next,'Protected-space requirement removed.');return;}
      if(action==='local'||action==='ai'){await run(action);return;}
      if(action==='check'){assertReady();renderChecks();say('Connection and project requirement checks recomputed. Code compliance remains unassessed.');return;}
      if(action==='preview'){const input=await prepared(),receipt=latest();if(!candidateCurrent||input.inputSha256!==receipt?.input.inputSha256)throw Error('Run a current proposal first.');await onPreview(receipt.report.model);say('Showing proposed geometry. Current design is unchanged.');return;}
      if(action==='accept'){await accept();return;}
      if(action==='reject'){assertReady();const receipt=latest();if(!candidateCurrent||!receipt)throw Error('There is no current proposal to reject.');receipt.decision='rejected';receipt.decidedAt=stamp();candidateCurrent=false;await onPreview(null);renderResults();say('Proposal rejected. Current design retained.');return;}
      if(action==='export'||action==='report')await exportPackage(action==='report');
    });
  },{signal:abort.signal});
  void checkAvailability();
  return {sync,restore,exportState:savedState,hasPendingEdits:()=>dirty||planUI.hasPendingEdits(),isBusy:()=>busy,
    cancel(){invalidate('Design run cancelled.');},
    changed(message){invalidate(message||'Building inputs changed. Run a new design review.');},
    suspend(){active=false;if(busy)invalidate('Design run cancelled while leaving the tool.');},
    open(){active=true;controls();},
    dispose(){disposed=true;controller?.abort();planUI.dispose();abort.abort();},
  };
}
