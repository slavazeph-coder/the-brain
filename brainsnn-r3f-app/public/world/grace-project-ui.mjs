// Grace consumes the existing project client. Credentials and paid entitlements
// stay outside this presentation module; every decision remains an AI receipt.
const list = value => Array.isArray(value) ? value : [];
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const date = value => Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString() : 'Not recorded';
const usd = value => new Intl.NumberFormat(undefined, {style:'currency',currency:'USD',minimumFractionDigits:2,maximumFractionDigits:6}).format((Number(value) || 0) / 1000000);
const badge = (value,tone='') => `<span class="projects-badge"${tone ? ` data-tone="${tone}"` : ''}>${esc(value)}</span>`;
const localDate = value => { const time=new Date(value);return new Date(time.getTime()-time.getTimezoneOffset()*60000).toISOString().slice(0,16); };
const modelId = model => model.id || model.model;
const allowedWriter = me => ['editor','reviewer','admin'].includes(me?.actor?.role) && list(me?.scopes).includes('project:read') && list(me?.scopes).includes('project:write');

export function graceControls({view,me,status='ready',retry=false,now=Date.now()}={}) {
  const active=!!view?.policy?.enabled && Date.parse(view.policy.expires_at)>now;
  const running=list(view?.runs).some(run=>run.status==='running');
  return {
    active,running,
    manage:status==='ready' && !retry && allowedWriter(me) && me.actor.role==='admin' && list(me.scopes).includes('keys:manage'),
    run:status==='ready' && !retry && allowedWriter(me) && view?.account?.paid===true && active && !running,
  };
}

export function graceDefaultModels(models) {
  return list(models).filter(model=>['gemini','openai'].includes(model.provider)).map(modelId).slice(0,3);
}

/** Construct the complete authority request from the form, never account flags. */
export function gracePolicyBody(data,view,{now=Date.now()}={}) {
  const model_ids=data.getAll('model_ids').map(String),models=list(view?.models);
  const max_attempts=Number(data.get('max_attempts')),max_changes=Number(data.get('max_changes'));
  const dollars=Number(data.get('max_run_usd')),max_run_microusd=Math.round(dollars*1000000);
  const expiry=Date.parse(String(data.get('expires_at') || ''));
  const accept_anthropic_retention=data.get('accept_anthropic_retention')==='on';
  if(!model_ids.length || model_ids.length>3 || new Set(model_ids).size!==model_ids.length || model_ids.some(id=>!models.some(model=>modelId(model)===id)))throw Error('Choose one to three models from this workspace’s catalog.');
  if(!Number.isInteger(max_attempts)||max_attempts<1||max_attempts>3||!Number.isInteger(max_changes)||max_changes<1||max_changes>8)throw Error('Choose one to three attempts and one to eight changes per run.');
  if(!Number.isFinite(dollars)||!Number.isSafeInteger(max_run_microusd)||max_run_microusd<1000||max_run_microusd>10000000)throw Error('Set a per-run cap between US$0.001 and US$10.');
  if(!Number.isFinite(expiry)||expiry<=now||expiry>now+90*86400000)throw Error('Set a future delegation expiry within 90 days.');
  if(model_ids.some(id=>models.some(model=>modelId(model)===id&&model.provider==='anthropic'))&&!accept_anthropic_retention)throw Error('Accept the disclosed Anthropic retention terms explicitly before selecting Fable.');
  return {expected_policy_version:view?.policy?.version ?? 0,enabled:data.get('enabled')==='on',model_ids,max_attempts,max_changes,max_run_microusd,expires_at:new Date(expiry).toISOString(),accept_anthropic_retention};
}

function renderModel(model,selected,account) {
  const entitled=list(account?.models).includes(modelId(model));
  return `<label><input type="checkbox" name="model_ids" value="${esc(modelId(model))}"${selected.includes(modelId(model))?' checked':''}><span><strong>${esc(model.label || model.model)}</strong> · ${esc(model.provider)}<br><code>${esc(model.model || model.id)}</code><br>${model.configured===true?'Server credential configured':'Server credential not configured'} · availability unverified · ${entitled?'included in paid permissions':'not included in paid permissions'}${model.retentionDisclosure?`<br>${esc(model.retentionDisclosure)}`:''}</span></label>`;
}

function renderRun(run) {
  const receipt=run.receipt || {},attempts=list(receipt.attempts),decisions=list(receipt.decisions);
  return `<article class="projects-record"><div class="projects-record-header"><h4>Grace · AI review</h4>${badge(run.status || 'Recorded',receipt.human_required?'warning':run.status==='complete'?'good':'')}</div>
    <p>${esc(receipt.summary || (run.status==='running'?'Grace is reviewing the retained project record. Refresh status to see the outcome.':'No summary recorded.'))}</p>
    <dl><dt>Run</dt><dd><code>${esc(run.id)}</code></dd><dt>Record version</dt><dd>${esc(run.project_version)} · delegation ${esc(run.policy_version)}</dd><dt>Updated</dt><dd>${esc(date(run.updated_at || run.created_at))}</dd><dt>Charged</dt><dd>${esc(usd(run.charged_microusd))}</dd><dt>Reserved at start</dt><dd>${esc(usd(run.reservation_microusd))}</dd><dt>Usage pending reconciliation</dt><dd>${esc(usd(run.uncertain_microusd))}</dd></dl>
    ${list(receipt.dispatch_simulations).map(s=>`<p>Dispatch simulation · ${esc(s.policy)} · ${esc(s.scenarios)} shift trials · 95th percentile ${esc(s.p95_seconds)} s against a ${esc(s.target_minutes)} min target. Simulated only. <code>${esc(s.run_id)}</code></p>`).join('')}
    ${receipt.qualification?`<p>${esc(receipt.qualification)}</p>`:''}
    ${attempts.filter(a=>a.continuity).map(a=>`<p>Handoff · ${esc(a.model)} · ${a.continuity.ok===true?'review matched the handoff':'handoff rejected · '+esc(list(a.continuity.reasons).join(', '))}. No execution rights.</p>`).join('')}
    ${attempts.length?`<details><summary>${attempts.length} provider attempt${attempts.length===1?'':'s'}</summary><ul>${attempts.map(attempt=>`<li>${esc(attempt.provider)} · <code>${esc(attempt.model)}</code>${attempt.returned_model?' · returned '+esc(attempt.returned_model):''} · ${esc(attempt.state)}${attempt.code?' · '+esc(attempt.code):''}${attempt.cost_microusd!==undefined?' · '+esc(usd(attempt.cost_microusd)):''}</li>`).join('')}</ul></details>`:'<p>No paid provider attempt is recorded.</p>'}
    ${decisions.length?`<details open><summary>${decisions.length} AI decision${decisions.length===1?'':'s'}</summary><ul>${decisions.map(decision=>`<li><strong>${esc(decision.decision)}</strong> · <code>${esc(decision.change_id)}</code><br>${esc(decision.reason)}</li>`).join('')}</ul></details>`:''}
    <details><summary>Full AI review receipt</summary><pre>${esc(JSON.stringify(receipt,null,2))}</pre></details></article>`;
}

function renderExceptions(runs,lastResult) {
  const latest=runs[0],receipt=lastResult || latest?.receipt;
  const needsHuman=receipt?.human_required===true;
  return `<section aria-labelledby="grace-exceptions-heading"><h3 id="grace-exceptions-heading">Human exception queue</h3><p>Grace handles routine review within the delegation. A person is the last resort for unresolved evidence, independent authority or exhausted recovery. This queue reflects the latest result; earlier exceptions remain in the receipts.</p>
    ${needsHuman?`<article class="projects-record">${badge('Human exception','warning')}<p>${esc(receipt.summary || 'Review the latest exception before continuing.')}</p>${receipt.escalation_code?`<p><code>${esc(receipt.escalation_code)}</code></p>`:''}${list(receipt.blockers).length?`<ul>${receipt.blockers.map(blocker=>`<li>${esc(blocker.message || blocker.code || blocker)}${blocker.change_id?' · change '+esc(blocker.change_id):''}${blocker.evidence_id?' · evidence '+esc(blocker.evidence_id):''}</li>`).join('')}</ul>`:''}<div class="projects-actions"><button type="button" data-section="evidence">Review evidence</button><button type="button" data-section="changes">Review proposed changes</button></div></article>`:`<p class="projects-muted">${!lastResult&&latest?.status==='running'?'Grace is reviewing. The queue updates when its result is recorded.':receipt?'The latest result did not request human intervention.':'No review result has been loaded yet.'}</p>`}</section>`;
}

export function renderGraceProject({view=null,me=null,status='idle',error='',retry=false,lastResult=null,busy=false,now=Date.now()}={}) {
  const heading=`<div class="projects-panel-heading"><div><h3>Grace · AI review first</h3><p>Optional paid delegation for routine project decisions. Grace reviews retained records, keeps an AI receipt and escalates unresolved exceptions to a person.</p></div><button type="button" data-grace-refresh${busy?' disabled':''}>Refresh Grace status</button></div>`;
  if(!view)return heading+`<p class="projects-notice" role="status">${esc(status==='loading'?'Loading paid access, delegation and review receipts…':error || 'Refresh Grace status to load this project’s delegation.')}</p><p>Your saved project tabs remain available. Grace does not execute hardware or establish physical verification.</p>`;
  const account=view.account || {},policy=view.policy,models=list(view.models),runs=list(view.runs);
  const controls=graceControls({view,me,status,retry,now});
  const selected=policy?.model_ids || graceDefaultModels(models);
  const expiry=policy?.expires_at && Number.isFinite(Date.parse(policy.expires_at))?policy.expires_at:new Date(now+30*86400000).toISOString();
  const activeLabel=controls.active?'Delegation active':policy?.enabled?'Delegation expired':policy?'Delegation paused':'Delegation not set';
  const recovery=retry?'<div class="projects-notice" role="status">The last outcome is uncertain. Refresh status, then retry the same saved request if needed. Its body and idempotency key stay fixed.</div><div class="projects-actions"><button type="button" data-grace-retry>Retry the same Grace request</button><button type="button" data-grace-discard>Dismiss Grace retry</button></div>':'';
  return heading+(error?`<p class="projects-notice" data-tone="warning" role="status">${esc(error)}</p>`:'')+recovery+
    `<section class="projects-record" aria-labelledby="grace-account-heading"><div class="projects-record-header"><h4 id="grace-account-heading">Workspace access</h4><div class="projects-badges">${badge(account.paid===true?'Paid access active':'Paid access inactive',account.paid===true?'good':'warning')}${badge(activeLabel,controls.active?'good':'warning')}</div></div>
      <div class="projects-counts"><div><strong>${esc(usd(account.remaining_microusd))}</strong><span>Available credit</span></div><div><strong>${esc(usd(account.spent_microusd))}</strong><span>Account spend</span></div><div><strong>${esc(usd(account.reserved_microusd))}</strong><span>Reserved credit</span></div><div><strong>${esc(usd(policy?.max_run_microusd))}</strong><span>Per-run cap${policy?'':' · not set'}</span></div></div>
      <p>Paid through ${esc(date(account.paid_until))}. Funding and provider permissions come from the server’s paid account record; this page cannot activate or fund access.</p>${account.paid===true&&Number(account.remaining_microusd)<=0?'<p>Available credit is exhausted. Model calls require additional paid credit.</p>':''}
      ${policy?`<p>Delegation version ${esc(policy.version)} · expires ${esc(date(policy.expires_at))} · at most ${esc(policy.max_attempts)} provider attempts and ${esc(policy.max_changes)} changes per run.</p>`:''}
      <p>With active paid access and delegation, normal project updates trigger Grace to review pending changes. The server checks evidence, authority, model permissions and the spending bound before applying any AI decision. Pause the delegation to stop new automatic reviews.</p></section>
    <form id="grace-policy-form" class="projects-form"><fieldset data-grace-policy-fields${busy||!controls.manage?' disabled':''}><h3>Delegate routine review</h3><p>A workspace administrator with project access and <code>keys:manage</code> can save this policy. Gemini and OpenAI are selected for a new policy; Fable is optional.</p>
      <label><input type="checkbox" name="enabled"${policy?.enabled?' checked':''}> Enable automatic Grace review for this project</label>
      <div class="projects-choice-list">${models.map(model=>renderModel(model,selected,account)).join('') || '<p>No server model catalog is available.</p>'}</div>
      <p>Catalog entries and configured credentials do not establish live model access. Each paid attempt records the provider and model that actually responded.</p>
      <label><input type="checkbox" name="accept_anthropic_retention"${policy?.accept_anthropic_retention===true?' checked':''}> I explicitly accept the Anthropic retention terms disclosed above for this project.</label>
      <div class="projects-form-grid"><label>Maximum spend per run (USD)<input name="max_run_usd" type="number" min="0.001" max="10" step="0.001" required value="${esc((policy?.max_run_microusd ?? 1000000)/1000000)}"></label><label>Maximum provider attempts<input name="max_attempts" type="number" min="1" max="3" step="1" required value="${esc(policy?.max_attempts ?? 2)}"></label><label>Maximum changes per run<input name="max_changes" type="number" min="1" max="8" step="1" required value="${esc(policy?.max_changes ?? 4)}"></label><label>Delegation expires (your local time)<input name="expires_at" type="datetime-local" required min="${esc(localDate(now+60000))}" max="${esc(localDate(now+90*86400000))}" value="${esc(localDate(expiry))}"></label></div>
      <p>The cap includes every permitted recovery attempt. Account credit also limits total spending. Uncertain provider usage stays reserved until reconciled. Delegation lasts at most 90 days.</p><button type="submit" class="primary">Save Grace delegation</button></fieldset></form>
    <form id="grace-run-form" class="projects-form"><fieldset data-grace-run-fields${busy||!controls.run?' disabled':''}><h3>Run Grace now</h3><label>Review goal<textarea name="goal" rows="3" required maxlength="1200">Review pending changes against the current evidence and resolve routine decisions.</textarea></label><p>${controls.running?'A review is in progress. Refresh status to load its receipt.':account.paid!==true?'Paid workspace access is required.':!controls.active?'Ask a workspace administrator to enable a current delegation.':'Review can take up to 110 seconds. The server applies the active delegation and paid spending limits.'}</p><button type="submit" class="primary">Run Grace now</button></fieldset></form>
    ${lastResult?`<p class="projects-notice" role="status">${esc(lastResult.summary || lastResult.state)}</p>`:''}
    ${renderExceptions(runs,lastResult)}
    <section aria-labelledby="grace-receipts-heading"><h3 id="grace-receipts-heading">AI review receipts</h3><p>Grace is an AI reviewer. These records do not claim human approval, certify measurements or execute robot hardware.</p><div class="projects-records">${runs.length?runs.map(renderRun).join(''):'<p class="projects-muted">No Grace runs recorded for this project.</p>'}</div></section>`;
}
