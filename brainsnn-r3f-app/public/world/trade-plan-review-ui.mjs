import {normalizeTradeContext, prepareTradeDesign} from './trade-design.mjs';
import {PLAN_RULE_TYPES, PLAN_STAGES, createPlanReview, planReviewBinding, currentPlanStages,
  planInputPreflight, recordPlanStage, recordPlanCorrection} from './trade-plan-review.mjs';

const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const option=(id,label)=>`<option value="${esc(id)}">${esc(label)}</option>`;
const field=(key,label,type='text',attrs='')=>`<label>${label}<input data-plan-field="${key}" type="${type}" ${attrs}></label>`;
const button=(key,label)=>`<button type="button" data-plan-action="${key}">${label}</button>`;

export function planReviewMarkup(){return `<details class="trade-design-inputs" data-plan-review><summary>Architecture, structure and staged plan review</summary>
  <p>Enter drawing dimensions, required information and reserved spaces. The same requirements follow the service designers and their independent reviewers. Source geometry stays fixed; the floor-plan view edits requirement overlays.</p>
  <div data-plan-view aria-label="Entered floor-plan requirements"></div>
  <label>Plan requirement<select data-plan-rule><option value="">New requirement</option></select></label>
  <div class="trade-design-form">
    <label>Requirement type<select data-plan-field="type">${option('plan-dimension','Drawing dimension')}${option('plan-reservation','Reserved clear space')}${option('required-input','Required project information')}</select></label>
    <label>Discipline<select data-plan-field="discipline">${option('architecture','Architecture')}${option('structure','Structure')}</select></label>
    ${field('name','Requirement name','text','maxlength="160"')}
    <div data-plan-for="plan-dimension">${field('from','First point · X, Y, Z metres')}${field('to','Second point · X, Y, Z metres')}${field('length','Dimension on source drawing · m','number','min=".001" step="any" placeholder="Unknown"')}${field('tolerance','Entered tolerance · m','number','min="0" max="100" step="any" placeholder="Unknown"')}</div>
    <div data-plan-for="plan-reservation" hidden>${field('min','Reserved minimum · X, Y, Z metres')}${field('max','Reserved maximum · X, Y, Z metres')}${field('allowed','Allowed source component IDs','text','placeholder="Optional comma-separated IDs"')}${field('excluded','Exempt service connection IDs','text','placeholder="Optional comma-separated IDs"')}</div>
    <div data-plan-for="required-input" hidden>${field('value','Recorded project information','text','maxlength="1000" placeholder="Unknown until supplied"')}</div>
    ${field('evidence','Evidence document / drawing','text','maxlength="240"')}${field('locator','Page, detail or source locator','text','maxlength="240"')}${field('sha256','Evidence SHA-256, if available','text','maxlength="64" placeholder="Optional exact source-file digest"')}
  </div><label><input data-plan-field="correction" type="checkbox"> Record this edit as an expert correction using the reviewer and note below.</label>
  <div class="trade-buttons">${button('save','Save plan requirement')}${button('new','New requirement')}${button('remove','Remove requirement')}${button('discard','Discard plan edits')}</div>
  <p data-plan-dirty hidden>Save or discard plan edits before running or exporting.</p><div data-plan-preflight></div>
  <h4>Read → check → build → check → approve</h4><p>Each checkpoint records the exact source revision and design inputs. Changes make earlier approvals stale. Reviewers are named declarations; study acceptance does not certify the building.</p>
  <div class="trade-design-form">${field('reviewer','Reviewer name','text','maxlength="160"')}${field('note','Review or correction note','text','maxlength="1000"')}<label>Decision<select data-plan-field="decision">${option('approved','Approve this stage')}${option('changes-requested','Request changes')}</select></label></div>
  <div class="trade-buttons">${Object.entries(PLAN_STAGES).filter(([stage])=>stage!=='build').map(([stage,label])=>button(stage,label)).join('')}</div>
  <ol data-plan-stages></ol><details><summary>Review and correction history</summary><ol data-plan-history></ol></details>
  <p class="trade-status" data-plan-status role="status" aria-live="polite">Add a plan requirement to begin.</p>
</details>`;}

export function mountPlanReview({host,getState,onContext,onLedger,onDirty,assertReady=()=>{}}){
  const q=selector=>host.querySelector(selector),read=key=>q(`[data-plan-field="${key}"]`).value;
  const put=(key,value)=>{q(`[data-plan-field="${key}"]`).value=value??'';};
  const abort=new AbortController();let selected='',dirty=false,disposed=false,generation=0,locked=false;
  const say=(message,error=false)=>{q('[data-plan-status]').textContent=message;q('[data-plan-status]').classList.toggle('error',error);};
  const number=key=>read(key).trim()===''?null:Number(read(key));
  const point=key=>{const parts=read(key).trim().split(/[,\s]+/);if(parts.length!==3||parts.some(n=>!n||!Number.isFinite(Number(n))))throw Error('Enter three finite X, Y, Z coordinates in metres.');return parts.map(Number);};
  const ids=key=>read(key).split(',').map(value=>value.trim()).filter(Boolean);
  const planRules=()=>getState().context?.rules.filter(rule=>PLAN_RULE_TYPES.includes(rule.type))||[];
  const current=()=>{const state=getState();if(!state.model||!state.context)return null;
    let binding;try{binding=planReviewBinding(state.model,state.context,state.brief,state.roles);}catch(error){return {...state,invalid:error.message};}
    const receipt=state.receipts.at(-1);
    const newRead=state.ledger&&currentPlanStages(state.ledger,binding).read;
    const matching=receipt&&(receipt.input.inputSha256===binding.inputSha256||receipt.decision==='accepted'&&!newRead
      &&receipt.report.candidateModelSha256===binding.modelSha256&&receipt.input.contextSha256===binding.contextSha256
      &&receipt.input.brief===state.brief.trim()&&JSON.stringify(receipt.input.roles)===JSON.stringify(state.roles));
    return {...state,binding:matching?planReviewBinding(receipt.input.model,receipt.input.context,receipt.input.brief,receipt.input.roles):binding,
      receipt:matching?receipt:null,ledger:state.ledger||createPlanReview(state.model)};
  };
  function form(){
    const rule=planRules().find(rule=>rule.id===selected),type=rule?.type||'plan-dimension';
    for(const key of ['name','discipline','type'])put(key,rule?.[key]??(key==='discipline'?'architecture':key==='type'?type:''));
    put('from',rule?.from?.join(', '));put('to',rule?.to?.join(', '));put('length',rule?.expectedLengthM);put('tolerance',rule?.toleranceM);
    put('min',rule?.min?.join(', '));put('max',rule?.max?.join(', '));put('allowed',rule?.allowedObstacleIds?.join(', '));put('excluded',rule?.excludeConnectionIds?.join(', '));put('value',rule?.value);
    put('evidence',rule?.evidence.label);put('locator',rule?.evidence.locator);put('sha256',rule?.evidence.sha256);q('[data-plan-field=correction]').checked=false;
    for(const section of host.querySelectorAll('[data-plan-for]'))section.hidden=section.dataset.planFor!==type;
    dirty=false;q('[data-plan-dirty]').hidden=true;
  }
  function draw(state){
    const model=state.receipt?.report.model||state.model,lo=model.bounds.min,hi=model.bounds.max,w=hi[0]-lo[0],h=hi[2]-lo[2],scale=Math.min(720/w,340/h),sx=x=>40+(x-lo[0])*scale,sy=z=>30+(z-lo[2])*scale;
    const box=(value,fill,stroke,attrs='')=>`<rect x="${sx(value.min[0])}" y="${sy(value.min[2])}" width="${(value.max[0]-value.min[0])*scale}" height="${(value.max[2]-value.min[2])*scale}" fill="${fill}" stroke="${stroke}" ${attrs}/>`;
    const rules=planRules();
    q('[data-plan-view]').innerHTML=`<svg viewBox="0 0 800 410" width="100%" role="img" aria-label="Top view of entered source bounds, service routes and plan requirements"><rect x="0" y="0" width="800" height="410" fill="#111b29"/>${box(model.bounds,'none','#91a4b8')}${model.obstacles.map(obstacle=>box(obstacle,'#506479','#758ba3',`opacity=".55"`)).join('')}${model.routes.map(route=>`<polyline points="${route.points.map(point=>`${sx(point[0])},${sy(point[2])}`).join(' ')}" fill="none" stroke="#f5b96c" stroke-width="3"/>`).join('')}${rules.map(rule=>rule.type==='plan-reservation'?box(rule,'#5ad6be33',rule.id===selected?'#fff':'#5ad6be',`data-plan-select="${esc(rule.id)}" tabindex="0" aria-label="${esc(rule.name)}"`):rule.type==='plan-dimension'?`<g data-plan-select="${esc(rule.id)}" tabindex="0" aria-label="${esc(rule.name)}"><line x1="${sx(rule.from[0])}" y1="${sy(rule.from[2])}" x2="${sx(rule.to[0])}" y2="${sy(rule.to[2])}" stroke="${rule.id===selected?'#fff':'#c3a7ff'}" stroke-width="4"/><text x="${sx((rule.from[0]+rule.to[0])/2)}" y="${sy((rule.from[2]+rule.to[2])/2)-8}" fill="#d8c8ff" font-size="13">${esc(rule.name)}</text></g>`:'').join('')}<text x="40" y="395" fill="#aebed0" font-size="14">X/Z plan · source outlines in grey · service paths in amber · requirements in green / purple</text></svg>`;
  }
  function refresh({reset=false}={}){
    generation++;const state=current();if(!state)return;
    if(state.invalid){
      q('[data-plan-preflight]').textContent=`Update the plan and service inputs: ${state.invalid}`;
      q('[data-plan-stages]').innerHTML=Object.values(PLAN_STAGES).map(label=>`<li>${label}: <strong>pending for updated inputs</strong></li>`).join('');
      q('[data-plan-view]').replaceChildren();q('[data-plan-history]').innerHTML='<li>Update the inputs to inspect their applicable review records.</li>';return;
    }
    const rules=planRules();if(!rules.some(rule=>rule.id===selected))selected='';
    if(reset)form();
    q('[data-plan-rule]').innerHTML=option('','New requirement')+rules.map(rule=>option(rule.id,rule.name)).join('');q('[data-plan-rule]').value=selected;
    const preflight=planInputPreflight(state.model,state.context),stages=currentPlanStages(state.ledger,state.binding,state.receipt?.report);
    q('[data-plan-preflight]').innerHTML=`<p>${rules.length} plan requirements · ${preflight.blockers.length} input blockers</p>`+preflight.checks.map(check=>`<p><strong>${esc(check.status)}</strong> · ${esc(check.message)}</p>`).join('');
    q('[data-plan-stages]').innerHTML=Object.entries(PLAN_STAGES).map(([stage,label])=>`<li data-plan-stage="${stage}">${label}: <strong>${esc(stages[stage]?.decision||'pending for current inputs')}</strong></li>`).join('');
    q('[data-plan-history]').innerHTML=state.ledger.entries.map(entry=>`<li>${esc(entry.at)} · ${esc(entry.reviewer)} · ${esc(entry.kind==='correction'?`Corrected ${entry.ruleId}`:`${PLAN_STAGES[entry.stage]}: ${entry.decision}`)}<br>${esc(entry.note)}<br><small>${entry.binding.inputSha256===state.binding.inputSha256?'Current inputs':'Earlier inputs'} · ${esc(entry.binding.inputSha256.slice(0,16))}</small></li>`).join('')||'<li>No review records yet.</li>';
    draw(state);lock(locked);
  }
  function lock(value){locked=value;for(const element of host.querySelectorAll('input,select,button'))element.disabled=value;}
  async function save(){
    assertReady({designEdits:true});const state=getState(),before=state.context,next=structuredClone(before);
    const existing=planRules().find(rule=>rule.id===selected);let id=existing?.id;
    if(!id){let n=1;const used=new Set([...next.rules,...next.connections,...next.equipment,...next.ports,...next.zones].map(row=>row.id));while(used.has(`plan-${n}`))n++;id=`plan-${n}`;}
    const type=read('type'),common={id,type,name:read('name').trim(),discipline:read('discipline')},evidence={label:read('evidence').trim(),locator:read('locator').trim(),sha256:read('sha256').trim()||null};
    const rule=type==='plan-dimension'?{...common,from:point('from'),to:point('to'),expectedLengthM:number('length'),toleranceM:number('tolerance'),evidence}
      :type==='plan-reservation'?{...common,min:point('min'),max:point('max'),allowedObstacleIds:ids('allowed'),excludeConnectionIds:ids('excluded'),evidence}
      :{...common,value:read('value').trim()||null,evidence};
    next.rules=next.rules.filter(row=>row.id!==id);next.rules.push(rule);normalizeTradeContext(state.model,next);
    let ledger=state.ledger||createPlanReview(state.model);
    if(q('[data-plan-field=correction]').checked)ledger=recordPlanCorrection(ledger,state.model,before,next,{ruleId:id,reviewer:read('reviewer'),note:read('note'),brief:state.brief,roles:state.roles});
    selected=id;dirty=false;q('[data-plan-dirty]').hidden=true;onLedger(ledger);onContext(next,'Plan requirement saved. Review checkpoints now require these exact inputs.');selected=id;refresh({reset:true});say('Plan requirement saved and checked against the source model.');
  }
  async function stage(name){
    assertReady();if(dirty)throw Error('Save or discard plan edits first.');const state=current(),intent=generation;
    if(!state||!planRules().length)throw Error('Add an entered plan requirement first.');
    if(state.invalid)throw Error(state.invalid);
    const input=['read','check-input'].includes(name)?await prepareTradeDesign({model:state.model,context:state.context,brief:state.brief,roles:state.roles})
      :state.receipt?.input||await prepareTradeDesign({model:state.model,context:state.context,brief:state.brief,roles:state.roles});
    const next=await recordPlanStage(state.ledger,input,{stage:name,decision:read('decision'),reviewer:read('reviewer'),note:read('note'),report:state.receipt?.report});
    if(disposed||intent!==generation)return;onLedger(next);refresh();say('Review decision recorded for this exact source revision and design.');
  }
  host.addEventListener('input',event=>{
    const key=event.target.dataset.planField;if(!key||['reviewer','note','decision','correction'].includes(key))return;
    dirty=true;q('[data-plan-dirty]').hidden=false;onDirty();
    if(key==='type')for(const section of host.querySelectorAll('[data-plan-for]'))section.hidden=section.dataset.planFor!==read('type');
  },{signal:abort.signal});
  host.addEventListener('change',event=>{if(event.target.matches('[data-plan-rule]')){if(dirty){event.target.value=selected;say('Save or discard plan edits first.',true);return;}selected=event.target.value;form();refresh();}},{signal:abort.signal});
  host.addEventListener('click',event=>{
    const selectedRule=event.target.closest('[data-plan-select]')?.dataset.planSelect;if(selectedRule&&!dirty){selected=selectedRule;form();refresh();}
    const action=event.target.closest('[data-plan-action]')?.dataset.planAction;if(!action)return;
    void Promise.resolve().then(async()=>{
      if(locked)throw Error('Finish the current design run first.');
      if(action==='save')return save();
      if(action==='discard'){form();refresh();onDirty(false);say('Unapplied plan edits discarded.');return;}
      if(action==='new'){if(dirty)throw Error('Save or discard plan edits first.');selected='';form();refresh();return;}
      if(action==='remove'){assertReady({designEdits:true});if(!selected)throw Error('Select a plan requirement first.');const next=structuredClone(getState().context);next.rules=next.rules.filter(rule=>rule.id!==selected);selected='';dirty=false;onContext(next,'Plan requirement removed. Previous approvals are stale.');refresh({reset:true});return;}
      if(Object.hasOwn(PLAN_STAGES,action))return stage(action);
    }).catch(error=>{if(!disposed)say(error.message,true);});
  },{signal:abort.signal});
  return {refresh,lock,hasPendingEdits:()=>dirty,
    canRun(){if(!planRules().length)return true;const state=current();return Boolean(state&&!state.invalid&&currentPlanStages(state.ledger,planReviewBinding(state.model,state.context,state.brief,state.roles))['check-input']?.decision==='approved');},
    async recordBuild(input,report){if(!planRules().length)return;const state=getState(),intent=generation;
      const next=await recordPlanStage(state.ledger||createPlanReview(state.model),input,{stage:'build',reviewer:report.execution.mode==='local-planner'?'Local route planner':'Recorded AI design team',note:'The existing design runner completed; candidate geometry and receipt replayed.',report});
      if(!disposed&&intent===generation)onLedger(next);
    },
    dispose(){disposed=true;abort.abort();},
  };
}
