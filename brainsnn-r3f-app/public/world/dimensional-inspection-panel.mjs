import {INSPECTION_SCHEMAS,INSPECTION_LIMITS,inspectionBytesHash,inspectionSourceFromSurvey,boundsFromInspectionPicks,
  createInspectionManifest,validateInspectionManifest,validateInspectionReport,compareInspectionReports,
  inspectionAdvisory,createInspectionReview,canonicalInspectionJSON,inspectionHash,parseInspectionJSON} from './dimensional-inspection.mjs';

const copy=value=>JSON.parse(JSON.stringify(value));
const number=value=>value===null || value===undefined?'Unavailable':Number(value).toLocaleString(undefined,{maximumSignificantDigits:10});
// Source-frame coordinates remain exact, even at large georeferenced offsets.
const xyz=value=>value.map(v=>String(v)).join(', ');
const kindLabel={'diameter':'Diameter','center-distance':'Circle center distance','axis-angle':'Acute axis / normal angle','plane-separation':'Parallel plane separation'};

/** Native execution stays with the operator. This panel prepares bounded jobs and
 * checks imported receipts; it never fits the sampled browser display. */
export function mountDimensionalInspection(root,{getContext,download,signal,onAdvisory}={}) {
  if(!root || typeof getContext!=='function') throw Error('Dimensional inspection needs a Survey host and source context.');
  root.classList.add('dimensional-inspection');
  const lifetime=new AbortController(),options={signal:lifetime.signal};
  signal?.addEventListener('abort',()=>lifetime.abort(),{once:true});
  let revision=0,sourceKey=null,manifest=null,report=null,baseline=null,comparison=null,features=[],measurements=[];
  let featureDraftChanged=false,dimensionDraftChanged=false,referenceExtras={},editedUncertainty=null,uncertaintyDraftChanged=false;
  root.innerHTML=`
    <h2>Dimensional inspection</h2>
    <p>Define named regions, fit planes, circles or cylinders on the original scan with the local CLI, then inspect dimensions against a frozen reference.</p>
    <p class="hint" data-inspection-source>Open an original metric cloud to begin.</p>
    <p class="inspection-boundary">The browser cloud selects bounds. The native job reads every source row in those bounds. Fit residuals describe geometry; a separate supplied uncertainty is required for a pass or fail decision. This is a draft review, with physical validation and certification unset.</p>
    <form data-inspection-form>
      <fieldset data-inspection-job>
        <details data-inspection-reference open><summary>1. Source and frozen reference</summary>
          <div class="inspection-fields"><label>Original source path for the operator<input data-source-path maxlength="2048" autocomplete="off" spellcheck="false" required></label>
          <label>Reference identity<input data-reference-id maxlength="128" placeholder="Drawing or inspection plan ID" required></label>
          <label>Reference revision<input data-reference-revision maxlength="128" placeholder="Revision A" required></label>
          <label>Reference SHA-256<input data-reference-sha maxlength="64" pattern="[a-f0-9]{64}" placeholder="64 lowercase hexadecimal characters" spellcheck="false" required></label>
          <label>Reference path for the CLI (optional)<input data-reference-path maxlength="2048" placeholder="reference.pdf, beside the native job" autocomplete="off" spellcheck="false"></label></div>
          <label>Fingerprint a local reference file (optional)<input data-reference-file type="file"></label>
          <p class="hint">The fingerprint freezes your reference identity. A supplied path makes the CLI check the actual reference file bytes. Enter nominal values and tolerances from that reference below; the fingerprint does not verify their transcription.</p>
          <label class="inspection-check"><input data-registered type="checkbox">The original scan is already registered in the declared frame, and I have checked its unit declaration.</label>
        </details>
        <details open><summary>2. Named source regions</summary>
          <div class="inspection-fields"><label>Feature name<input data-feature-id maxlength="64" placeholder="bore-A" pattern="[A-Za-z0-9][A-Za-z0-9_.-]{0,63}"></label>
          <label>Primitive<select data-feature-kind><option value="plane">Plane</option><option value="circle">Circle / circular edge</option><option value="cylinder">Cylinder surface</option></select></label></div>
          <p class="hint">Bounds are metres in the displayed right-handed Y-up frame. Picked points set a box only; its contents are selected again from the original file by the native job.</p>
          <div class="inspection-bounds">${['X','Y','Z'].map((axis,i)=>`<fieldset><legend>${axis} bounds (m)</legend><label>Minimum ${axis}<input data-bound-min="${i}" type="number" step="any"></label><label>Maximum ${axis}<input data-bound-max="${i}" type="number" step="any"></label></fieldset>`).join('')}</div>
          <div class="inspection-actions"><label>Padding around picks (m)<input data-pick-padding type="number" min="0" step="any" value="0.005"></label><button data-use-picks type="button" class="secondary">Use picked bounds</button></div>
          <div class="inspection-fields"><label>Maximum RMS residual (m)<input data-fit-rms type="number" step="any" min="0.000000001" value="0.001"></label>
          <label>Maximum P95 residual (m)<input data-fit-p95 type="number" step="any" min="0.000000001" value="0.002"></label>
          <label>Minimum feature span (m)<input data-fit-span type="number" step="any" min="0.000000001" value="0.001"></label>
          <label data-curved-option>Minimum angular coverage (°)<input data-fit-coverage type="number" step="any" min="180" max="360" value="210"></label>
          <label data-cylinder-option>Minimum axial span (m)<input data-fit-axial type="number" step="any" min="0.000000001" value="0.01"></label></div>
          <p class="hint">These are explicit fit limits to review for your task. Short arcs, weak cylinder coverage and poorly conditioned fits remain indeterminate. A job supports up to 100,000 original rows per region and 250,000 selected rows in total; it refuses larger selections without thinning.</p>
          <div class="inspection-actions"><button data-add-feature type="button" class="secondary">Save named region</button><button data-clear-feature-draft type="button" class="secondary">Clear region draft</button></div>
          <ul data-feature-list class="inspection-list" aria-label="Named source regions"></ul>
        </details>
        <details open><summary>3. Dimensions, tolerances and uncertainty</summary>
          <div class="inspection-fields"><label>Dimension name<input data-dimension-id maxlength="64" placeholder="bore-diameter" pattern="[A-Za-z0-9][A-Za-z0-9_.-]{0,63}"></label>
          <label>Dimension<select data-dimension-kind>${Object.entries(kindLabel).map(([value,text])=>`<option value="${value}">${text}</option>`).join('')}</select></label>
          <label>First feature<select data-feature-a></select></label><label data-second-feature>Second feature<select data-feature-b></select></label>
          <label>Nominal value <span data-dimension-units>(m)</span><input data-nominal type="number" step="any" min="0"></label>
          <label>Lower tolerance offset <span data-dimension-units>(m)</span><input data-tolerance-lower type="number" step="any" max="0" placeholder="-0.001"></label>
          <label>Upper tolerance offset <span data-dimension-units>(m)</span><input data-tolerance-upper type="number" step="any" min="0" placeholder="0.001"></label>
          <label data-parallel-option>Maximum plane nonparallelism (°)<input data-parallel-limit type="number" step="any" min="0" max="1" value="0.1"></label>
          <label>Supplied expanded uncertainty <span data-dimension-units>(m)</span><input data-uncertainty type="number" step="any" min="0" placeholder="Blank keeps decision indeterminate"></label>
          <label>Uncertainty coverage factor<input data-coverage-factor type="number" step="any" min="1" max="10" value="2"></label></div>
          <label>Uncertainty basis<input data-uncertainty-basis maxlength="1000" placeholder="Calibration / method / uncertainty budget reference"></label>
          <p class="hint">The acceptance interval is nominal + lower/upper offsets. The measured interval is measured ± supplied expanded uncertainty. Passing requires the whole measured interval inside tolerance; partial overlap is indeterminate. Circle center distance uses circle centers. Cylinder centers depend on the scanned axial extent.</p>
          <div class="inspection-actions"><button data-add-dimension type="button" class="secondary">Save dimension</button><button data-clear-dimension-draft type="button" class="secondary">Clear dimension draft</button></div>
          <ul data-dimension-list class="inspection-list" aria-label="Dimensions to inspect"></ul>
        </details>
        <div class="inspection-actions"><button data-export-manifest type="submit">Download native job JSON</button><label>Open a saved native job<input data-manifest-file type="file" accept=".json,application/json"></label></div>
      </fieldset>
    </form>
    <details><summary>Run the native job locally</summary><p>Keep the original source and frozen reference available to the operator. Set the source path in the downloaded job to that exact file before running. If the path is changed, open the saved job here before importing its report.</p>
      <pre><code>python robotics/world_worker/dimensional_inspection.py --manifest inspection-manifest.json --out inspection-report.json</code></pre>
      <p class="hint">The CLI verifies the source bytes, reads the original file, records the selected row ranges and fits the declared regions. The import checks source binding, hashes and geometric arithmetic; it does not independently rerun the full fit in the browser.</p></details>
    <label>Import native inspection report<input data-report-file type="file" accept=".json,application/json"></label>
    <p data-inspection-status role="status" aria-live="polite">Prepare a job or import a source-matched native report.</p>
    <div data-inspection-result hidden>
      <h3 data-result-heading></h3><p data-result-basis></p>
      <div data-result-summary class="inspection-summary"></div>
      <h3>Fitted features</h3><div data-feature-results class="inspection-results"></div>
      <h3>Dimensions and tolerance decisions</h3><div data-dimension-results class="inspection-results"></div>
      <details><summary>Frozen job, source identity and integrity checks</summary><p class="hint">Hashes bind the imported record and settings. They are not a signature from an independent inspection authority.</p><pre data-receipt-details></pre></details>
      <details data-repeat-details><summary>Repeat-scan comparison</summary><p>Import a previous native report with the same frozen reference, named regions, dimensions and quality settings. Both scans must have a common registered physical frame.</p>
        <label>Previous scan report<input data-baseline-file type="file" accept=".json,application/json"></label>
        <label class="inspection-check"><input data-common-frame type="checkbox">I confirm both scans are registered to the same physical reference frame.</label>
        <p data-repeat-status role="status"></p><div data-repeat-results class="inspection-results"></div>
        <p class="hint">Change intervals sum the two supplied expanded uncertainty bounds conservatively. An interval that overlaps zero cannot establish a change. This does not validate the registration or replace the individual tolerance decisions.</p></details>
      <details open><summary>Draft review and advisory</summary>
        <div class="inspection-fields"><label>Reviewer (optional)<input data-reviewer maxlength="128"></label><label>Review decision<select data-review-decision><option value="draft">Draft</option><option value="reviewed">Reviewed by operator</option><option value="needs-follow-up">Needs follow-up</option></select></label></div>
        <label>Review notes<textarea data-review-note rows="3" maxlength="4000" placeholder="Reference checks, findings or next measurements"></textarea></label>
        <div class="inspection-actions"><button data-export-review type="button" class="secondary">Download source-bound draft review</button><button data-export-advisory type="button" class="secondary">Prepare Grace advisory summary</button></div>
        <p class="hint">Grace receives only a typed aggregate with source fingerprints and counts. This handoff grants no physical commands or survey certification.</p>
        <pre data-advisory-preview hidden></pre>
      </details>
    </div>`;
  const q=selector=>root.querySelector(selector);
  const all=selector=>[...root.querySelectorAll(selector)];
  const value=selector=>q(selector).value;
  const numeric=selector=>q(selector).valueAsNumber;
  const say=message=>{q('[data-inspection-status]').textContent=message;};
  function listen(selector,type,callback) {
    q(selector).addEventListener(type,event=>{
      let result;
      try {result=callback(event);}catch(error) {if(!lifetime.signal.aborted) say(error.message);return;}
      // Capture after the callback's synchronous invalidation and before its first
      // await. A stale rejection must not replace the status of a changed source/job.
      const token=revision,key=sourceKey;
      Promise.resolve(result).catch(error=>{if(!lifetime.signal.aborted && token===revision && key===sourceKey) say(error.message);});
    },options);
  }
  function save(name,object) {
    const bytes=JSON.stringify(object,null,2)+'\n';
    if(download) return download(name,bytes,'application/json');
    const url=URL.createObjectURL(new Blob([bytes],{type:'application/json'})),link=document.createElement('a');
    link.href=url;link.download=name;root.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
  }
  function currentKey() {
    const context=getContext();if(!context?.source) return null;
    return canonicalInspectionJSON({source:inspectionSourceFromSurvey(context),previewSha256:context.source.pointsSha256??null,sourceFrame:context.source.sourceFrame??null,fromSource:context.source.fromSource??null});
  }
  function sourceForJob() {
    const context=getContext(),source=inspectionSourceFromSurvey(context,value('[data-source-path]'));
    source.evidenceBasis=context.source.scaleSource==='authored-example'?'authored-regression-fixture':context.source.depthBasis==='model-estimated'?'model-estimated':'operator-supplied-scan';
    return source;
  }
  function invalidate(message='Settings changed. Export the current job and rerun the native inspection before importing its report.') {
    revision++;manifest=null;report=null;baseline=null;comparison=null;
    q('[data-inspection-result]').hidden=true;q('[data-advisory-preview]').hidden=true;q('[data-common-frame]').checked=false;
    q('[data-report-file]').value='';q('[data-baseline-file]').value='';
    if(message) say(message);
  }
  function updateKinds() {
    const kind=value('[data-feature-kind]'),measurement=value('[data-dimension-kind]');
    q('[data-curved-option]').hidden=kind==='plane';q('[data-cylinder-option]').hidden=kind!=='cylinder';
    q('[data-second-feature]').hidden=measurement==='diameter';q('[data-parallel-option]').hidden=measurement!=='plane-separation';
    for(const node of all('[data-dimension-units]')) node.textContent=measurement==='axis-angle'?'(°)':'(m)';
  }
  function action(labelText,callback) {
    const button=document.createElement('button');button.type='button';button.className='secondary';button.textContent=labelText;
    button.addEventListener('click',callback,options);return button;
  }
  function refreshLists() {
    const list=q('[data-feature-list]');list.replaceChildren();
    for(const f of features) {
      const li=document.createElement('li'),description=document.createElement('p');
      description.textContent=`${f.id} · ${f.kind} · min [${xyz(f.roi.min)}], max [${xyz(f.roi.max)}] m · RMS ≤ ${number(f.settings.maxRmsResidualMetres)} m · P95 ≤ ${number(f.settings.maxP95ResidualMetres)} m`;
      li.append(description,action(`Edit ${f.id}`,()=>{
        invalidate();q('[data-feature-id]').value=f.id;q('[data-feature-kind]').value=f.kind;
        f.roi.min.forEach((v,i)=>{q(`[data-bound-min="${i}"]`).value=String(v);q(`[data-bound-max="${i}"]`).value=String(f.roi.max[i]);});
        q('[data-fit-rms]').value=f.settings.maxRmsResidualMetres;q('[data-fit-p95]').value=f.settings.maxP95ResidualMetres;q('[data-fit-span]').value=f.settings.minSpanMetres??.001;
        q('[data-fit-coverage]').value=f.settings.minCoverageDegrees??210;q('[data-fit-axial]').value=f.settings.minAxialSpanMetres??.01;featureDraftChanged=false;updateKinds();q('[data-feature-id]').focus();
      }),action(`Remove ${f.id}`,()=>{
        invalidate();features=features.filter(entry=>entry.id!==f.id);measurements=measurements.filter(entry=>!entry.features.includes(f.id));refreshLists();
      }));list.append(li);
    }
    for(const selector of ['[data-feature-a]','[data-feature-b]']) {
      const select=q(selector),before=select.value;select.replaceChildren();
      for(const f of features) {const option=document.createElement('option');option.value=f.id;option.textContent=`${f.id} (${f.kind})`;select.append(option);}
      if(features.some(f=>f.id===before)) select.value=before;
    }
    const dimensions=q('[data-dimension-list]');dimensions.replaceChildren();
    for(const m of measurements) {
      const li=document.createElement('li'),description=document.createElement('p'),units=m.kind==='axis-angle'?'°':'m';
      description.textContent=`${m.id} · ${kindLabel[m.kind]} · ${m.features.join(' / ')} · nominal ${number(m.nominal)} ${units}, tolerance ${number(m.tolerance.lower)} to +${number(m.tolerance.upper)} ${units} · ${m.uncertainty?`supplied expanded uncertainty ±${number(m.uncertainty.expanded)} ${units}`:'uncertainty not supplied; decision indeterminate'}`;
      li.append(description,action(`Edit ${m.id}`,()=>{
        invalidate();q('[data-dimension-id]').value=m.id;q('[data-dimension-kind]').value=m.kind;q('[data-feature-a]').value=m.features[0];if(m.features[1]) q('[data-feature-b]').value=m.features[1];
        q('[data-nominal]').value=m.nominal;q('[data-tolerance-lower]').value=m.tolerance.lower;q('[data-tolerance-upper]').value=m.tolerance.upper;
        q('[data-uncertainty]').value=m.uncertainty?.expanded??'';q('[data-coverage-factor]').value=m.uncertainty?.coverageFactor??2;q('[data-uncertainty-basis]').value=m.uncertainty?.basis??'';q('[data-parallel-limit]').value=m.parallelismToleranceDegrees??.1;editedUncertainty=m.uncertainty?copy(m.uncertainty):null;uncertaintyDraftChanged=false;dimensionDraftChanged=false;updateKinds();q('[data-dimension-id]').focus();
      }),action(`Remove ${m.id}`,()=>{invalidate();measurements=measurements.filter(entry=>entry.id!==m.id);refreshLists();}));dimensions.append(li);
    }
  }
  function jobWith(nextFeatures=features,nextMeasurements=measurements) {
    if(featureDraftChanged || dimensionDraftChanged) throw Error(`Save or clear the edited ${featureDraftChanged?'region':'dimension'} draft before downloading a native job. The job uses the named entries in the saved lists.`);
    if(!q('[data-registered]').checked) throw Error('Confirm the original scan registration and declared units before freezing a job.');
    const reference={...referenceExtras,id:value('[data-reference-id]').trim(),revision:value('[data-reference-revision]').trim(),sha256:value('[data-reference-sha]').trim(),frozen:true};
    if(value('[data-reference-path]').trim()) reference.path=value('[data-reference-path]').trim();
    return createInspectionManifest({source:sourceForJob(),reference,features:nextFeatures,measurements:nextMeasurements});
  }
  function validateDraftFeature(feature) {
    const candidate={schema:INSPECTION_SCHEMAS.manifest,source:sourceForJob(),reference:{id:'draft-region-validation',revision:'draft',sha256:'0'.repeat(64),frozen:true},features:[feature],measurements:[{id:'draft-validation',kind:'axis-angle',features:[feature.id,'validation-helper'],nominal:0,tolerance:{lower:0,upper:0}}]};
    candidate.features.push({...copy(feature),id:'validation-helper'});
    if(feature.id==='validation-helper') candidate.features[1].id='validation-helper-2',candidate.measurements[0].features[1]='validation-helper-2';
    validateInspectionManifest(candidate);
  }
  function hydrate(job) {
    features=copy(job.features);measurements=copy(job.measurements);
    referenceExtras=Object.fromEntries(Object.entries(copy(job.reference)).filter(([key])=>!['id','revision','sha256','frozen','path'].includes(key)));
    q('[data-source-path]').value=job.source.path;q('[data-reference-id]').value=job.reference.id;q('[data-reference-revision]').value=job.reference.revision;q('[data-reference-sha]').value=job.reference.sha256;q('[data-reference-path]').value=job.reference.path??'';q('[data-registered]').checked=true;
    featureDraftChanged=dimensionDraftChanged=false;editedUncertainty=null;uncertaintyDraftChanged=false;
    refreshLists();updateKinds();
  }
  function termList(entries) {
    const dl=document.createElement('dl');
    for(const [name,text] of entries) {const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=name;dd.textContent=String(text);dl.append(dt,dd);}return dl;
  }
  function renderReport() {
    q('[data-inspection-result]').hidden=!report;if(!report) return;
    q('[data-result-heading]').textContent=`Native inspection: ${report.overallStatus}`;
    const evidence=report.evidenceBasis || report.source.evidenceBasis || manifest.source.evidenceBasis || 'operator-supplied-scan';
    q('[data-result-basis]').textContent=evidence==='authored-regression-fixture'?'Authored regression fixture · native fits of authored points. This is software evidence, not a physical survey.':evidence==='model-estimated'?'Model-estimated source geometry · native fit of the supplied file. Estimated scale and physical dimensions require independent validation.':'Operator-supplied source · native report with matching source, settings and arithmetic. Physical accuracy is unverified.';
    const counts=inspectionAdvisory(report).dimensionCounts;
    q('[data-result-summary]').replaceChildren(termList([['Source rows',`${report.source.pointCount.toLocaleString()} decoded; ${report.source.nonFiniteRows.toLocaleString()} non-finite rows reported`],['Fit results',`${report.features.filter(f=>f.quality.accepted).length} / ${report.features.length} accepted by declared fit limits`],['Tolerance decisions',`${counts.pass} pass · ${counts.fail} fail · ${counts.indeterminate} indeterminate`],['Physical validation / certification','False / false']]));
    const featureHost=q('[data-feature-results]');featureHost.replaceChildren();
    for(const f of report.features) {
      const article=document.createElement('article'),heading=document.createElement('h4'),spec=manifest.features.find(entry=>entry.id===f.id),fit=f.fit,quality=f.quality;
      heading.textContent=`${f.id} · ${f.kind} · ${quality.accepted?'accepted fit':'rejected / unavailable fit'}`;article.append(heading);
      const entries=[['Original rows selected',f.sourceRows.count.toLocaleString()],['Center / axis point (m)',fit?`[${xyz(fit.center)}]`:'Unavailable'],[f.kind==='cylinder'?'Axis direction':'Plane normal',fit?`[${xyz(fit.axis || fit.normal)}]`:'Unavailable']];
      if(f.kind!=='plane') entries.push(['Diameter (m)',fit?number(2*fit.radiusMetres):'Unavailable']);
      entries.push(['RMS residual / limit (m)',`${number(quality.rmsResidualMetres)} / ${number(spec.settings.maxRmsResidualMetres)}`],['P95 residual / limit (m)',`${number(quality.p95ResidualMetres)} / ${number(spec.settings.maxP95ResidualMetres)}`],['Maximum residual (m)',number(quality.maxResidualMetres)]);
      if(f.kind!=='plane') entries.push(['Angular coverage',`${number(quality.angularCoverageDegrees)}° · ${quality.angularBinsOccupied??'unavailable'} / 24 bins`]);
      if(f.kind==='cylinder') entries.push(['Axial span (m)',number(quality.axialSpanMetres)]);
      if(f.kind==='plane' && fit) entries.push(['Plane equation in source review frame',`${number(fit.normal[0])} X + ${number(fit.normal[1])} Y + ${number(fit.normal[2])} Z = ${number(fit.center.reduce((sum,v,i)=>sum+v*fit.normal[i],0))} m`]);
      if(f.kind!=='cylinder') entries.push(['Normal identifiability ratio / minimum',`${number(quality.normalIdentifiabilityRatio)} / 0.1`],['Normal condition number / maximum',`${number(quality.normalConditionNumber)} / 10`]);
      entries.push(['Coordinate numeric resolution (m)',number(quality.numericResolutionMetres)],['Condition number',number(quality.conditionNumber)],['Quality reasons',quality.reasons.join(' · ') || 'All declared fit gates met']);
      article.append(termList(entries));featureHost.append(article);
    }
    const dimensionHost=q('[data-dimension-results]');dimensionHost.replaceChildren();
    for(const m of report.measurements) {
      const article=document.createElement('article'),heading=document.createElement('h4');article.dataset.status=m.status;heading.textContent=`${m.id} · ${kindLabel[m.kind]} · ${m.status}`;article.append(heading);
      const unit=m.units==='degrees'?'°':'m',residuals=m.features.map(id=>report.features.find(f=>f.id===id).quality.rmsResidualMetres).filter(Number.isFinite),maxResidual=residuals.length?Math.max(...residuals):null;
      const entries=[['Features',m.features.join(' / ')],['Measured',`${number(m.measured)} ${unit}`],['Nominal',`${number(m.nominal)} ${unit}`],['Deviation',`${number(m.deviation)} ${unit}`],['Allowed interval',`${number(m.nominal+m.tolerance.lower)} to ${number(m.nominal+m.tolerance.upper)} ${unit}`],['Measured uncertainty interval',m.interval?`${number(m.interval[0])} to ${number(m.interval[1])} ${unit}`:'Not available'],['Supplied expanded uncertainty',m.uncertainty?.available?`±${number(m.uncertainty.expanded)} ${unit}; coverage factor ${number(m.uncertainty.coverageFactor)}; ${m.uncertainty.basis}`:'Unavailable; decision indeterminate'],['Largest contributing RMS residual',`${number(maxResidual)} m. Residual is not measurement uncertainty.`]];
      if(m.kind==='plane-separation') entries.push(['Plane nonparallelism',`${number(m.parallelismDegrees)}°`]);
      entries.push(['Decision reasons',m.reasons.join(' · ') || 'Entire supplied uncertainty interval is inside the declared tolerance']);article.append(termList(entries));dimensionHost.append(article);
    }
    q('[data-receipt-details]').textContent=JSON.stringify({source:report.source,producer:report.producer,reportSha256:report.reportSha256,manifestSha256:report.manifestSha256,settingsSha256:report.settingsSha256,frozenManifest:report.frozenManifest,physicalValidated:false,certified:false},null,2);
  }
  function renderComparison() {
    const host=q('[data-repeat-results]');host.replaceChildren();comparison=null;
    if(!baseline || !report) {q('[data-repeat-status]').textContent='Import a previous native report to compare the same inspection plan.';return;}
    if(!q('[data-common-frame]').checked) {q('[data-repeat-status]').textContent='Previous receipt integrity and arithmetic checks passed. Confirm the common physical frame to compare the scans.';return;}
    try {comparison=compareInspectionReports(report,baseline,{registrationConfirmed:true});}
    catch(error) {q('[data-repeat-status]').textContent=error.message;return;}
    q('[data-repeat-status]').textContent=`Compared ${comparison.dimensions.length} dimensions from different source files against the same frozen reference.`;
    for(const m of comparison.dimensions) {const article=document.createElement('article'),heading=document.createElement('h4');heading.textContent=`${m.id} · ${m.status.replaceAll('-',' ')}`;article.append(heading,termList([['Previous / current',`${number(m.baseline)} / ${number(m.current)} ${m.units}`],['Current − previous',`${number(m.delta)} ${m.units}`],['Change interval',m.interval?`${number(m.interval[0])} to ${number(m.interval[1])} ${m.units}`:'Indeterminate: missing geometry, quality acceptance or supplied uncertainty'],['Previous / current tolerance decision',`${m.baselineStatus} / ${m.currentStatus}`]]));host.append(article);}
  }
  async function parseInput(input) {
    if(input && typeof input.text==='function') {if(!input.size || input.size>INSPECTION_LIMITS.reportBytes) throw Error('Choose an inspection JSON file of up to 16 MiB.');return parseInspectionJSON(await input.text());}
    if(typeof input==='string') return parseInspectionJSON(input);
    return input;
  }
  async function importReport(input) {
    refresh();if(!sourceKey) throw Error('Open the original source cloud before importing its inspection report.');
    const context=getContext(),expectedManifest=manifest,expectedSource=inspectionSourceFromSurvey(context),key=sourceKey,token=++revision;
    if(/\.json$/i.test(context.source.name)) {expectedSource.fromSource=context.source.fromSource??null;expectedSource.sourceFrame=context.source.sourceFrame??null;}
    report=null;baseline=null;comparison=null;q('[data-inspection-result]').hidden=true;say('Checking the original source, frozen settings, hashes and dimension arithmetic…');
    const parsed=await parseInput(input),candidate=await validateInspectionReport(parsed,{source:expectedSource,manifest:expectedManifest});
    if(lifetime.signal.aborted || token!==revision || key!==currentKey()) return null;
    report=candidate;manifest=candidate.frozenManifest;hydrate(manifest);q('[data-common-frame]').checked=false;renderReport();renderComparison();
    say(`Native report imported: ${candidate.overallStatus}. Source, settings and arithmetic checks passed; physical validation and certification remain false.`);return report;
  }
  function clear() {
    revision++;sourceKey=null;manifest=report=baseline=comparison=null;features=[];measurements=[];
    featureDraftChanged=dimensionDraftChanged=false;referenceExtras={};editedUncertainty=null;uncertaintyDraftChanged=false;
    q('[data-inspection-form]').reset();q('[data-reviewer]').value='';q('[data-review-note]').value='';q('[data-review-decision]').value='draft';q('[data-report-file]').value='';q('[data-baseline-file]').value='';q('[data-common-frame]').checked=false;
    q('[data-inspection-job]').disabled=true;q('[data-report-file]').disabled=true;q('[data-inspection-result]').hidden=true;q('[data-advisory-preview]').hidden=true;
    q('[data-inspection-source]').textContent='Open an original metric cloud to begin.';refreshLists();updateKinds();say('Prepare a job or import a source-matched native report.');
  }
  function refresh() {
    let context,key;
    try {context=getContext();key=currentKey();}catch(error) {clear();say(error.message);return;}
    if(!key) {if(sourceKey) clear();return;}
    if(key!==sourceKey) {clear();sourceKey=key;q('[data-source-path]').value=context.source.name;say('Define a source-bound job or import a matching native report.');}
    q('[data-inspection-job]').disabled=false;q('[data-report-file]').disabled=false;
    const declaration=inspectionSourceFromSurvey(context),rows=context.points?.length??context.source.pointCount;
    q('[data-inspection-source]').textContent=`${context.source.name} · ${rows.toLocaleString()} rows in this browser view${context.preparation?.originalRows?` from ${context.preparation.originalRows.toLocaleString()} original rows`:''}. Native source declaration: ${declaration.inputUpAxis.toUpperCase()} up, ${number(declaration.metresPerUnit)} metres per input unit. Review frame: metres, right-handed Y up. SHA-256 ${declaration.sha256}`;
    q('[data-use-picks]').disabled=!!context.filtered || !Array.isArray(context.selectedIndices) || context.selectedIndices.length<2;
  }
  function markDraft(event) {
    if(event.target.matches('[data-feature-id],[data-feature-kind],[data-bound-min],[data-bound-max],[data-fit-rms],[data-fit-p95],[data-fit-span],[data-fit-coverage],[data-fit-axial]')) featureDraftChanged=true;
    if(event.target.matches('[data-dimension-id],[data-dimension-kind],[data-feature-a],[data-feature-b],[data-nominal],[data-tolerance-lower],[data-tolerance-upper],[data-parallel-limit],[data-uncertainty],[data-coverage-factor],[data-uncertainty-basis]')) dimensionDraftChanged=true;
    if(event.target.matches('[data-uncertainty],[data-coverage-factor],[data-uncertainty-basis]')) uncertaintyDraftChanged=true;
  }
  q('[data-inspection-form]').addEventListener('input',event=>{markDraft(event);invalidate();},options);
  q('[data-inspection-form]').addEventListener('change',event=>{markDraft(event);if(!event.target.matches('[data-manifest-file],[data-reference-file]')) invalidate();updateKinds();},options);
  listen('[data-use-picks]','click',()=>{
    const context=getContext();if(context?.filtered) throw Error('Return to the original cloud before using picked bounds.');
    const bounds=boundsFromInspectionPicks(context.points,context.selectedIndices,numeric('[data-pick-padding]'));
    invalidate();featureDraftChanged=true;bounds.min.forEach((v,i)=>{q(`[data-bound-min="${i}"]`).value=String(v);q(`[data-bound-max="${i}"]`).value=String(bounds.max[i]);});say('Bounds copied from picked preview coordinates. The native job will select every original row inside the box. Save this region before downloading the job.');
  });
  listen('[data-reference-file]','change',async()=>{
    const file=q('[data-reference-file]').files[0];if(!file) return;if(file.size>128*1024**2) throw Error('Choose a reference file of up to 128 MiB to fingerprint in the browser.');
    invalidate();const token=revision,hash=await inspectionBytesHash(await file.arrayBuffer());if(token!==revision || lifetime.signal.aborted) return;q('[data-reference-sha]').value=hash;if(!value('[data-reference-id]')) q('[data-reference-id]').value=file.name.slice(0,128);if(!value('[data-reference-path]')) q('[data-reference-path]').value=file.name;say('Reference fingerprint recorded. Keep that file at the declared CLI path, enter its revision and transcribe the required nominal values and tolerances.');
  });
  listen('[data-add-feature]','click',()=>{
    const kind=value('[data-feature-kind]'),feature={id:value('[data-feature-id]').trim(),kind,roi:{min:[0,1,2].map(i=>numeric(`[data-bound-min="${i}"]`)),max:[0,1,2].map(i=>numeric(`[data-bound-max="${i}"]`))},settings:{maxRmsResidualMetres:numeric('[data-fit-rms]'),maxP95ResidualMetres:numeric('[data-fit-p95]'),minSpanMetres:numeric('[data-fit-span]')}};
    if(kind!=='plane') feature.settings.minCoverageDegrees=numeric('[data-fit-coverage]');if(kind==='cylinder') feature.settings.minAxialSpanMetres=numeric('[data-fit-axial]');
    validateDraftFeature(feature);const index=features.findIndex(f=>f.id===feature.id);if(index<0 && features.length>=INSPECTION_LIMITS.features) throw Error('A native job supports at most 32 named regions.');
    invalidate();if(index<0) features.push(feature);else features[index]=feature;featureDraftChanged=false;refreshLists();say(`Saved region ${feature.id}. Its bounds will be applied to the original file.`);
  });
  listen('[data-add-dimension]','click',()=>{
    const kind=value('[data-dimension-kind]'),dimension={id:value('[data-dimension-id]').trim(),kind,features:[value('[data-feature-a]')],nominal:numeric('[data-nominal]'),tolerance:{lower:numeric('[data-tolerance-lower]'),upper:numeric('[data-tolerance-upper]')}};
    if(kind!=='diameter') dimension.features.push(value('[data-feature-b]'));
    if(kind==='plane-separation') dimension.parallelismToleranceDegrees=numeric('[data-parallel-limit]');
    if(editedUncertainty && !uncertaintyDraftChanged) dimension.uncertainty=copy(editedUncertainty);
    else if(value('[data-uncertainty]').trim()) dimension.uncertainty={expanded:numeric('[data-uncertainty]'),coverageFactor:numeric('[data-coverage-factor]'),basis:value('[data-uncertainty-basis]').trim()};
    const next=measurements.filter(m=>m.id!==dimension.id).concat(dimension);
    validateInspectionManifest({schema:INSPECTION_SCHEMAS.manifest,source:sourceForJob(),reference:{id:'draft-dimension-validation',revision:'draft',sha256:'0'.repeat(64),frozen:true},features,measurements:next});
    invalidate();measurements=next;dimensionDraftChanged=false;editedUncertainty=dimension.uncertainty?copy(dimension.uncertainty):null;uncertaintyDraftChanged=false;refreshLists();say(`Saved dimension ${dimension.id}${dimension.uncertainty?'.':'; without supplied uncertainty its decision will be indeterminate.'}`);
  });
  listen('[data-clear-feature-draft]','click',()=>{
    q('[data-feature-id]').value='';q('[data-feature-kind]').value='plane';for(const input of all('[data-bound-min],[data-bound-max]')) input.value='';
    q('[data-fit-rms]').value='.001';q('[data-fit-p95]').value='.002';q('[data-fit-span]').value='.001';q('[data-fit-coverage]').value='210';q('[data-fit-axial]').value='.01';featureDraftChanged=false;updateKinds();say('Region editor cleared. Saved named regions remain in the list.');
  });
  listen('[data-clear-dimension-draft]','click',()=>{
    for(const input of all('[data-dimension-id],[data-nominal],[data-tolerance-lower],[data-tolerance-upper],[data-uncertainty],[data-uncertainty-basis]')) input.value='';
    q('[data-dimension-kind]').value='diameter';q('[data-coverage-factor]').value='2';q('[data-parallel-limit]').value='.1';dimensionDraftChanged=false;editedUncertainty=null;uncertaintyDraftChanged=false;updateKinds();say('Dimension editor cleared. Saved dimensions remain in the list.');
  });
  listen('[data-inspection-form]','submit',async event=>{
    event.preventDefault();const job=jobWith(),token=++revision,key=sourceKey,hash=await inspectionHash(job);if(token!==revision || key!==currentKey()) return;
    manifest=job;report=baseline=comparison=null;q('[data-inspection-result]').hidden=true;save('inspection-manifest.json',job);say(`Native job exported with ${job.features.length} regions and ${job.measurements.length} dimensions. Frozen job SHA-256 ${hash}. Run the local CLI on the original file, then import its report.`);
  });
  listen('[data-manifest-file]','change',async()=>{
    const file=q('[data-manifest-file]').files[0];if(!file) return;const key=sourceKey;invalidate('Checking the saved job…');const token=revision,job=validateInspectionManifest(await parseInput(file)),source=inspectionSourceFromSurvey(getContext());
    for(const field of ['sha256','units','coordinateFrame','inputUpAxis','metresPerUnit']) if(job.source[field]!==source[field]) throw Error('The saved job belongs to a different source file or axis/unit declaration.');
    if(token!==revision || key!==currentKey()) return;manifest=job;hydrate(job);say('Saved native job opened and bound to the current source. Import the report produced from this exact job.');
  });
  listen('[data-report-file]','change',()=>{const file=q('[data-report-file]').files[0];if(file) return importReport(file);});
  listen('[data-baseline-file]','change',async()=>{
    const file=q('[data-baseline-file]').files[0];if(!file || !report) return;const token=++revision,active=report;
    baseline=comparison=null;q('[data-repeat-status]').textContent='Checking the previous report…';const candidate=await validateInspectionReport(await parseInput(file));
    if(token!==revision || report!==active || lifetime.signal.aborted) return;baseline=candidate;renderComparison();
  });
  listen('[data-common-frame]','change',renderComparison);
  function getReview() {refresh();return report?createInspectionReview({report,comparison,decision:value('[data-review-decision]'),reviewer:value('[data-reviewer]'),note:value('[data-review-note]')}):null;}
  listen('[data-export-review]','click',()=>{const review=getReview();if(!review) throw Error('Import a current native report before exporting a draft review.');save('dimensional-inspection-review.json',review);say('Source-bound draft review exported with the original report, frozen reference and operator notes.');});
  listen('[data-export-advisory]','click',()=>{
    const review=getReview();if(!review) throw Error('Import a current native report before preparing an advisory.');const advisory=inspectionAdvisory(report,comparison);q('[data-advisory-preview]').hidden=false;q('[data-advisory-preview]').textContent=JSON.stringify(advisory,null,2);
    if(onAdvisory) onAdvisory(advisory);else save('dimensional-inspection-advisory.json',advisory);say('Typed aggregate advisory prepared. It contains source fingerprints and counts, with no physical commands or certification.');
  });
  clear();refresh();
  return {refresh,clear,importReport,getReview,getAdvisory:()=>{refresh();return report?inspectionAdvisory(report,comparison):null;},destroy(){revision++;lifetime.abort();}};
}
