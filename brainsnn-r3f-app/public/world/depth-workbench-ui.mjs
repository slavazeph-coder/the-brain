import {zipParts} from '../walk/walk-zip.mjs';
import {geometryBytes, LIGHT_PRESETS, relightDepthFrame} from './depth-appearance.mjs';
import {authoredDepthSequence,authoredZedDepthSequence,parseDepthSequence,verifyDepthSource,depthRange,depthColour,probeDepth,depthFramePoints,exportDepthFramePLY,samePixelChange,depthReviewSummary,reviewZedDepthFrame,MAX_DEPTH_SEQUENCE_BYTES,ZED_DEPTH_ENGINE} from './depth-sequence.mjs';
import {createLayerJobRunner} from './layer-job-client.mjs';
import {createVisualViewer} from './visual-viewer.mjs';
import {inspectStereoPhoto} from './stereo-photo.mjs';
import {hashSourceFile} from './projects-client.mjs';

const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const metres=value=>`${value.toFixed(value<10?2:1)} m`;
const engines=[['metric-depth-sequence','Photo / video depth · MoGe-2'],['depth-pro-2','Depth Pro 2 · separately licensed worker']];
const sha256=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');

const TUM_SOURCE_SHA = '669244dee38937eb17b270a013139c59fe45840e2bfb4e363cf50612bd9ce741';
const TUM_RESULT_SHA = 'ed5aa4e3ad9fae7b249077fe99656c95bfcef89b8e8345a63e0b8830945bef7f';
const TUM_CREDIT = {
  title: 'TUM RGB-D SLAM benchmark, Freiburg3 structure texture near',
  authors: 'J. Sturm, N. Engelhard, F. Endres, W. Burgard and D. Cremers',
  source: 'https://cvg.cit.tum.de/data/datasets/rgbd-dataset',
  license: 'CC BY 4.0', licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
  adaptation: 'BrainSNN selected and resampled RGB frames, estimated depth and rendered this lighting preview.',
};

export function depthWorkbenchMarkup(){return `<div class="depth-workbench">
  <header class="depth-heading"><span class="depth-eyebrow">CAPTURE / DEPTH</span><h3>Review depth across sampled frames</h3><p>Compare your photo or video with its estimated depth. Inspect a frame, read a distance and look around the visible points. Video review uses up to 16 selected frames from a clip of up to 60 seconds.</p></header>
  <div class="depth-actions"><button type="button" data-depth-real-example>Open a real camera example</button><button type="button" data-depth-example>Try an authored example</button><button type="button" data-depth-connect>Connect processing</button></div>
  <div class="depth-inputs">
    <label>Photo or short video<input type="file" accept="image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/webm,.jpg,.jpeg,.png,.webp,.mp4,.mov,.webm" data-depth-source></label>
    <label>Depth engine<select data-depth-engine>${engines.map(([id,label])=>`<option value="${id}" disabled>${label}</option>`).join('')}</select></label>
  </div>
  <p class="depth-note" data-depth-availability>Connect processing to see the engines available to you.</p>
  <label class="depth-check"><input type="checkbox" data-depth-consent><span>Process this selected file using my connected processing service.</span></label>
  <div class="depth-actions"><button type="button" class="primary" data-depth-run disabled>Estimate depth</button><button type="button" data-depth-cancel hidden>Cancel processing</button></div>
  <details class="depth-open"><summary>Open a saved depth result</summary><label>Depth-sequence JSON · up to 16 MiB<input type="file" accept=".json,application/json" data-depth-file></label><label>Results in this workspace<select data-depth-results><option value="">Choose a result</option></select></label><button type="button" data-depth-open-result>Open selected result</button></details>
  <div class="depth-inputs" aria-label="ZED sensor depth">
    <label>Import ZED sensor depth<input type="file" accept=".json,application/json" data-depth-zed-file></label>
    <button type="button" data-depth-zed-example>Try a ZED confidence example</button>
  </div>
  <p class="depth-note">Use a BrainSNN depth JSON converted from a ZED SDK depth and confidence export. The file stays in this browser.</p>
  <p class="depth-status" data-depth-status role="status">Choose a source, open a saved result, or try the authored example.</p>
  <section data-depth-result hidden aria-label="Depth review">
    <div class="depth-result-head"><div><span class="depth-eyebrow" data-depth-origin></span><h4 data-depth-name></h4></div><span class="depth-badge" data-depth-badge>Estimated metres</span></div>
    <p class="depth-note" data-depth-basis></p>
    <p class="depth-note" data-depth-capture-credit hidden>Freiburg3 Kinect recording from the <a href="${TUM_CREDIT.source}">TUM RGB-D benchmark</a> by Sturm et al. (<a href="${TUM_CREDIT.licenseUrl}">CC BY 4.0</a>). BrainSNN estimated the displayed depth from RGB. The dataset’s separate depth-sensor readings are reserved for comparison.</p>
    <p class="depth-note" data-depth-sensor-check hidden>The RGB model’s depth differed from the Kinect sensor by <strong>0.35 m on average</strong> (mean absolute difference over 64,182 matched samples across six frames, with no fitted scale). <a href="./examples/depth/sensor-comparison.json">Download sensor comparison</a></p>
    <div class="depth-images"><figure><figcaption data-depth-source-caption>Source frame</figcaption><canvas data-depth-image role="img" aria-label="Source frame used for this depth preview"></canvas></figure><figure><figcaption data-depth-map-caption>Estimated depth</figcaption><div class="depth-map"><canvas data-depth-map tabindex="0" aria-label="Depth map. Use arrow keys to inspect a pixel." aria-describedby="depth-probe-help"></canvas><span data-depth-marker hidden></span></div></figure></div>
    <div class="depth-colour-key"><span data-depth-near></span><span class="depth-colour-ramp" aria-hidden="true"></span><span data-depth-far></span><span>Dark = unavailable</span></div>
    <p class="depth-note">The same colour range is used for every frame. Colours beyond the displayed range are clipped; the exported values retain their depth.</p>
    <div class="depth-timeline"><button type="button" data-depth-prev aria-label="Previous depth frame">Previous</button><label>Frame<input type="range" min="0" max="0" step="1" value="0" data-depth-seek></label><button type="button" data-depth-next aria-label="Next depth frame">Next</button></div>
    <p class="depth-frame-label" data-depth-frame-label></p>
    <details data-depth-lighting><summary>Preview lighting</summary>
      <label>Lighting preset<select data-depth-light-preset>${Object.entries(LIGHT_PRESETS).map(([key, preset]) => `<option value="${key}"${key === 'warm-left' ? ' selected' : ''}>${preset.label}</option>`).join('')}</select></label>
      <p class="depth-note">A camera-relative colour and shading edit uses estimated surface normals. Pixels near holes and depth breaks keep their original colour.</p>
      <canvas data-depth-light-preview role="img" aria-label="Lighting preview of the selected review frame" hidden></canvas>
      <p data-depth-light-status class="depth-note" role="status"></p>
      <div class="depth-actions"><button type="button" data-depth-save-light-png disabled>Save preview PNG</button><button type="button" data-depth-save-light disabled>Save preview with evidence (JSON)</button></div>
    </details>
    <section data-depth-zed-quality hidden aria-label="ZED confidence filter"><label>Highest ZED confidence score to keep<input type="range" min="0" max="100" step="1" value="100" data-depth-zed-threshold></label><p class="depth-note">Lower scores indicate higher confidence. A score is not a measured uncertainty.</p><p class="depth-note" data-depth-zed-stats role="status"></p></section>
    <div class="depth-facts"><div><span>Visible samples</span><strong data-depth-valid></strong></div><div><span data-depth-resolution-label>Model input</span><strong data-depth-resolution></strong></div><div><span>Review grid</span><strong data-depth-grid></strong></div></div>
    <p id="depth-probe-help" class="depth-note">Tap a point on the depth map, or focus it and use the arrow keys. Depth is distance along the camera’s forward axis.</p>
    <p class="depth-probe" data-depth-probe role="status">Pick a pixel to read its estimated depth.</p>
    <details><summary>Compare with a known forward distance</summary><p class="depth-note">Use an independently measured distance along the camera’s forward axis to this same point. This checks one sample and does not rescale the scene.</p><label>Measured forward distance · m<input type="number" inputmode="decimal" step="any" min="0.001" max="1000" data-depth-known></label><p data-depth-check-result class="depth-note"></p></details>
    <details data-depth-3d><summary>Look around this frame in 3D</summary><div class="depth-stage"><canvas data-depth-points tabindex="0" aria-label="Depth points. Drag or use the turn buttons to look around."></canvas></div><div class="depth-actions"><button type="button" data-depth-turn="left">Turn left</button><button type="button" data-depth-turn="right">Turn right</button><button type="button" data-depth-reset-view>Reset view</button></div><p class="depth-note">Each frame has its own camera origin. The points have not been aligned into a room or checked for robot collisions.</p></details>
    <details><summary>Check changes between frames</summary><p class="depth-note" data-depth-change></p><p class="depth-note">This compares the same image pixels. Camera movement and moving objects also change depth; this is not an accuracy or stability score.</p></details>
    <div class="depth-actions"><button type="button" data-depth-save-ply>Save this frame’s points</button><button type="button" data-depth-save-json>Save depth result</button><button type="button" data-depth-save-project>Save summary to a project</button><button type="button" data-depth-clear>Clear review</button></div>
    <details><summary>Source and model evidence</summary><dl class="depth-evidence" data-depth-evidence></dl></details>
  </section>
  <p class="depth-footnote">For a shared building or robot map, continue with overlapping-view reconstruction or registered LiDAR, check a known dimension, then review the geometry. Depth Pro 2 requires permission beyond Apple’s published research model licence for use in BrainSNN.</p>
</div>`;}

export function mountDepthWorkbench({root,getConnection,getCapabilities=()=>null,getResults=()=>[],getResult,rememberResult,connect,saveToProject,onChange=()=>{}}){
  const abort=new AbortController(),signal=abort.signal,$=selector=>root.querySelector(selector);
  const on=(selector,type,callback)=>$(selector).addEventListener(type,callback,{signal});
  let sequence=null,rawBytes=null,range=null,artifactSha=null,sourceMatched=false,index=0,pixel=null,epoch=0,paintEpoch=0,disposed=false,busy=false,preparing=null,viewer=null,shown=false,lastResults='',lastCaps='',lastCapabilities=null,sourceBindings=new WeakMap();
  let lightSource = null, lightResult = null, visibleFrame = null, maxConfidence = 100;
  const status=(message,error=false)=>{$('[data-depth-status]').textContent=message;$('[data-depth-status]').classList.toggle('error',error);};
  const attempt=fn=>Promise.resolve().then(fn).catch(error=>{if(!disposed&&error.name!=='AbortError')status(error.message,true);});
  const runner=createLayerJobRunner({getConnection,onComplete:rememberResult,onStatus:status,onBusy(value){busy=value;renderControls();onChange();}});
  function selectedFile(){return $('[data-depth-source]').files[0]||null;}
  function renderControls(){
    const working=busy||!!preparing;
    const selected=$('[data-depth-engine]').selectedOptions[0];
    $('[data-depth-run]').disabled=working||!selectedFile()||!$('[data-depth-consent]').checked||!selected||selected.disabled;
    $('[data-depth-cancel]').hidden=!working;
    for(const selector of ['[data-depth-source]','[data-depth-engine]','[data-depth-consent]'])$(selector).disabled=working;
  }
  function refresh(){
    if(disposed)return;
    const caps=getCapabilities(),signature=JSON.stringify(engines.map(([id])=>[id,!!caps?.engines?.find(e=>e.id===id&&e.available)]));
    if(signature!==lastCaps||caps!==lastCapabilities){
      lastCaps=signature;lastCapabilities=caps;$('[data-depth-consent]').checked=false;
      const select=$('[data-depth-engine]'),previous=select.value;
      for(const option of select.options)option.disabled=!caps?.engines?.some(e=>e.id===option.value&&e.available);
      select.value=[...select.options].find(o=>o.value===previous&&!o.disabled)?.value||[...select.options].find(o=>!o.disabled)?.value||engines[0][0];
      const available=[...select.options].filter(o=>!o.disabled);
      $('[data-depth-availability]').textContent=available.length?`${available.length} depth engine${available.length===1?' is':'s are'} available. MoGe-2 processes video frames independently.`:caps?'Depth processing is not enabled on this connection. Saved results and the example can still be reviewed.':'Connect processing to see the engines available to you.';
    }
    const results=getResults().filter(r=>r.artifacts?.some(a=>a.name==='depth-sequence.json')),resultsSignature=JSON.stringify(results.map(r=>[r.key,r.id]));
    if(resultsSignature!==lastResults){lastResults=resultsSignature;const select=$('[data-depth-results]'),previous=select.value;select.innerHTML='<option value="">Choose a result</option>'+results.map(r=>`<option value="${esc(r.key)}">${esc(r.sourceNames.join(', ')||r.engine)} · ${esc(r.id.slice(0,8))}</option>`).join('');select.value=previous;}
    renderControls();
  }
  function download(name,blob){const url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),4000);}
  function summary(){return depthReviewSummary(sequence,{artifactSha256:artifactSha,selectedFrame:index,sourceMatched,zedConfidenceMax:maxConfidence});}
  function updateProbe(){
    const frame=visibleFrame;if(!frame)return;
    const marker=$('[data-depth-marker]');marker.hidden=!pixel;
    if(!pixel){$('[data-depth-probe]').textContent=sequence.zed?'Pick a pixel to read its depth and confidence score.':'Pick a pixel to read its estimated depth.';$('[data-depth-check-result]').textContent='';return;}
    marker.style.left=`${(pixel.x+.5)/frame.width*100}%`;marker.style.top=`${(pixel.y+.5)/frame.height*100}%`;
    const sample=probeDepth(frame,pixel.x,pixel.y);
    let reading=sample?`forward depth ${metres(sample.depthMetres)} · distance along the ray ${metres(sample.rayDistanceMetres)}`:'no usable depth for this pixel';
    if(frame.zedConfidence){
      const at=pixel.y*frame.width+pixel.x,score=frame.zedConfidence[at];
      if(!sample&&sequence.frames[index].depth[at]!==null)reading='depth withheld by the confidence filter';
      reading+=score===null?' · confidence unavailable':` · ZED confidence ${Number(score.toFixed(2))} / 100`;
    }
    $('[data-depth-probe]').textContent=`Pixel ${pixel.x}, ${pixel.y} · ${reading}.`;
    const field=$('[data-depth-known]'),known=field.value===''?null:Number(field.value);
    $('[data-depth-check-result]').textContent=known===null?'':!sample?'Pick a pixel with a depth estimate first.':!Number.isFinite(known)||known<=0||known>1000?'Use a positive measured distance up to 1,000 m.':`Estimate minus measurement: ${(sample.depthMetres-known).toFixed(3)} m (${((sample.depthMetres/known-1)*100).toFixed(1)}%). Applies only to this pixel and frame.`;
  }
  function updatePoints(){
    if(!shown||!sequence||!$('[data-depth-3d]').open)return;
    try{
      viewer??=createVisualViewer($('[data-depth-points]'));
      const points=depthFramePoints(visibleFrame,range);
      if(points.length)viewer.setPoints(points,{photo:true,kind:'point-cloud'});else viewer.clear();
    }catch(error){status(error.message,true);}
  }
  function drawPlaceholder(frame,canvas){
    canvas.width=frame.width;canvas.height=frame.height;const ctx=canvas.getContext('2d'),image=ctx.createImageData(frame.width,frame.height);
    for(let y=0;y<frame.height;y++)for(let x=0;x<frame.width;x++){
      const at=y*frame.width+x,z=frame.depth[at],authored=sequence.engine==='authored-depth-example';
      const colour=authored?(z===null?[19,27,37,255]:z<4?[221,153,86,255]:[(x+y)%8<4?98:91,116,137,255]):[19,27,37,255];image.data.set(colour,at*4);
    }
    ctx.putImageData(image,0,0);
  }
  function updateLighting() {
    const frame = visibleFrame;
    const canvas = $('[data-depth-light-preview]');
    canvas.hidden = true;
    lightResult = null;
    $('[data-depth-save-light]').disabled = true;
    $('[data-depth-save-light-png]').disabled = true;
    if (!frame || !$('[data-depth-lighting]').open) return;
    if (!lightSource) {
      $('[data-depth-light-status]').textContent = frame.imageDataUrl ? 'Waiting for the aligned source preview.' : 'This result has no aligned RGB preview.';
      return;
    }
    const preset = $('[data-depth-light-preset]').value;
    const edit = relightDepthFrame(frame, lightSource, preset);
    canvas.width = frame.width;
    canvas.height = frame.height;
    canvas.getContext('2d').putImageData(new ImageData(edit.rgba, frame.width, frame.height), 0, 0);
    canvas.hidden = false;
    lightResult = {preset, ...edit};
    $('[data-depth-light-status]').textContent = `Frame ${index + 1} · ${edit.normalPixels.toLocaleString()} usable surface normals · ${edit.changedPixels.toLocaleString()} pixels changed.`;
    $('[data-depth-save-light]').disabled = false;
    $('[data-depth-save-light-png]').disabled = false;
  }

  async function saveLighting() {
    const edit = lightResult;
    if (!edit || !lightSource) return;
    const frame = visibleFrame;
    const basis = summary();
    const png = $('[data-depth-light-preview]').toDataURL('image/png');
    const [geometrySha256, originalRgbaSha256, editedRgbaSha256, depthSequenceSha256] = await Promise.all([
      sha256(geometryBytes(frame)), sha256(lightSource), sha256(edit.rgba),
      artifactSha || sha256(new TextEncoder().encode(JSON.stringify(sequence))),
    ]);
    if (disposed || lightResult !== edit) return;
    const receipt = {
      schema: 'brainsnn.depth-appearance.v1', kind: 'appearance-preview', algorithm: 'camera-normal-srgb-v1',
      preset: edit.preset, source: basis.source, sourceIdentity: basis.sourceIdentity, depthSequenceSha256,
      frameIndex: frame.index, timeSeconds: frame.timeSeconds, timestampBasis: frame.timestampBasis,
      width: frame.width, height: frame.height, geometrySha256, originalRgbaSha256, editedRgbaSha256,
      normalPixels: edit.normalPixels, changedPixels: edit.changedPixels, imageDataUrl: png,
      ...(sequence.source.sha256 === TUM_SOURCE_SHA ? {attribution: TUM_CREDIT} : {}),
      scale: basis.scale, registration: basis.registration, ...(basis.zed?{zed:basis.zed}:{}),measured: false, collisionReady: false,
    };
    download(`appearance-frame-${frame.index}-${edit.preset}.json`, new Blob([JSON.stringify(receipt)], {type:'application/json'}));
  }
  async function paintSource(frame,token){
    const canvas=$('[data-depth-image]');drawPlaceholder(frame,canvas);
    if (!frame.imageDataUrl) {
      if (sequence.engine === 'authored-depth-example') {
        lightSource = canvas.getContext('2d').getImageData(0, 0, frame.width, frame.height).data;
        updateLighting();
      }
      return;
    }
    const [header,base64]=frame.imageDataUrl.split(','),binary=atob(base64),bytes=Uint8Array.from(binary,c=>c.charCodeAt(0)),blob=new Blob([bytes],{type:header.slice(5,header.indexOf(';'))});
    const size=await inspectStereoPhoto(blob);
    if(size.width!==frame.width||size.height!==frame.height)throw Error('The source preview dimensions do not match its depth grid.');
    let bitmap;try{bitmap=await createImageBitmap(blob);if(token!==paintEpoch||disposed)return;
      if(bitmap.width!==frame.width||bitmap.height!==frame.height)throw Error('The browser rotated or resized a source preview.');
      const context = canvas.getContext('2d');
      context.drawImage(bitmap,0,0);
      lightSource = context.getImageData(0, 0, frame.width, frame.height).data;
      updateLighting();
    }finally{bitmap?.close();}
  }
  function showFrame(next){
    if(!sequence||disposed)return;
    index=Math.max(0,Math.min(sequence.frames.length-1,Math.trunc(Number(next)||0)));
    const original=sequence.frames[index];
    const confidenceReview=sequence.zed?reviewZedDepthFrame(original,maxConfidence):null;
    const frame=visibleFrame=confidenceReview?.frame||original;
    if(confidenceReview){
      const {unavailableDepth,unavailableConfidence,aboveThreshold}=confidenceReview.stats;
      $('[data-depth-zed-stats]').textContent=`Keep scores ≤ ${maxConfidence} · ${unavailableDepth.toLocaleString()} with missing depth · ${unavailableConfidence.toLocaleString()} with missing scores · ${aboveThreshold.toLocaleString()} above the selected score.`;
    }
    if(pixel){pixel.x=Math.min(pixel.x,frame.width-1);pixel.y=Math.min(pixel.y,frame.height-1);}
    $('[data-depth-known]').value='';$('[data-depth-seek]').value=String(index);$('[data-depth-seek]').max=String(sequence.frames.length-1);
    $('[data-depth-prev]').disabled=index===0;$('[data-depth-next]').disabled=index===sequence.frames.length-1;
    const timing=sequence.engine===ZED_DEPTH_ENGINE?'single rectified sensor frame':frame.timestampBasis==='still-image'?'still photo':frame.timeSeconds===null?'source time unavailable':sequence.engine==='authored-depth-example'?`authored time ${frame.timeSeconds.toFixed(2)} s`:`${sequence.source.sha256 === TUM_SOURCE_SHA ? 'prepared clip time' : 'source time'} ${frame.timeSeconds.toFixed(3)} s`;
    $('[data-depth-frame-label]').textContent=`Frame ${index+1} of ${sequence.frames.length} · ${timing}`;
    $('[data-depth-valid]').textContent=`${frame.depth.filter(z=>z!==null).length.toLocaleString()} / ${frame.depth.length.toLocaleString()}`;
    $('[data-depth-resolution]').textContent=`${frame.inputWidth} × ${frame.inputHeight}`;$('[data-depth-grid]').textContent=`${frame.width} × ${frame.height}`;
    $('[data-depth-source-caption]').textContent=sequence.engine==='authored-depth-example'?'Authored illustration':frame.imageDataUrl?'Source frame · review sample':'Source preview unavailable';
    const canvas=$('[data-depth-map]');canvas.width=frame.width;canvas.height=frame.height;const ctx=canvas.getContext('2d'),image=ctx.createImageData(frame.width,frame.height);frame.depth.forEach((z,i)=>image.data.set(depthColour(z,range),i*4));ctx.putImageData(image,0,0);
    lightSource = null;
    updateLighting();
    const token=++paintEpoch;void paintSource(frame,token).catch(error=>{if(token===paintEpoch&&!disposed)status(error.message,true);});
    const change=samePixelChange(sequence.frames[index-1],frame);
    $('[data-depth-change]').textContent=change?`Against the preceding review frame: median absolute same-pixel change ${metres(change.medianAbsoluteMetres)} across ${change.pairs.toLocaleString()} pairs. No camera-motion compensation.`:'Choose a later frame with matching dimensions to compare pixels.';
    $('[data-depth-save-ply]').disabled=!frame.depth.some(z=>z!==null);updateProbe();updatePoints();
  }
  function adopt(value,hash=null,bytes=null,matched=false){
    sequence=value;rawBytes=bytes;range=depthRange(value);artifactSha=hash;sourceMatched=matched;pixel=null;index=0;
    maxConfidence=100;$('[data-depth-zed-threshold]').value='100';$('[data-depth-zed-quality]').hidden=!value.zed;
    $('[data-depth-result]').hidden=false;$('[data-depth-name]').textContent=value.source.name;
    const authored=value.engine==='authored-depth-example';
    const zed=value.engine===ZED_DEPTH_ENGINE;
    const tum = value.source.sha256 === TUM_SOURCE_SHA;
    $('[data-depth-capture-credit]').hidden = !tum;
    $('[data-depth-sensor-check]').hidden = !(tum && hash === TUM_RESULT_SHA);
    $('[data-depth-save-light-png]').textContent = tum ? 'Save preview PNG and credits (ZIP)' : 'Save preview PNG';
    $('[data-depth-origin]').textContent=authored?'AUTHORED EXAMPLE · NO INFERENCE':zed?'ZED SDK EXPORT · DECLARED SOURCE':matched?'SOURCE FILE MATCHED · DEPTH REVIEW':'IMPORTED DEPTH · DECLARED SOURCE';
    $('[data-depth-badge]').textContent=authored?'Authored geometry':zed?'Sensor-reported metres':'Estimated metres';
    $('[data-depth-map-caption]').textContent=zed?'ZED depth after confidence filtering':'Estimated depth';
    $('[data-depth-resolution-label]').textContent=zed?'Original sensor raster':'Model input';
    $('[data-depth-basis]').textContent=authored?'These test frames demonstrate the controls. They are authored geometry, not a camera recording or a model result.':`${value.model.repo} · ${value.temporal.mode==='joint-video'?'Frames processed jointly by the declared video model.':'Frames estimated independently; temporal consistency has not been established.'} Scale is model-estimated and has not been verified.`;
    if(zed)$('[data-depth-basis]').textContent=`Rectified left depth · producer-declared capture origin: ${value.zed.captureOrigin}. Values use the supplied SDK calibration and remain in the camera frame. Physical dimensions have not been verified.`;
    $('[data-depth-near]').textContent=metres(range.near);$('[data-depth-far]').textContent=metres(range.far);
    const evidence=[['Source SHA-256',value.source.sha256||'Authored example; no source file'],['Source identity',matched?'Checked against the exact file submitted from this tab':authored?'Authored example':'Declared by the producer; original source not independently matched'],['Result SHA-256',hash||'Generated locally for the example'],['Model',value.model.repo],['Model revision',value.model.revision||'Not supplied'],['Model licence',value.model.license],['Depth convention','Camera Z, in estimated metres'],['Registration','No camera trajectory or shared world alignment'],['Inference',authored?'None':value.provenance.inferenceExecuted?'Declared by the producer; not independently attested':'Not declared as executed']];
    if(zed){
      evidence[3]=['Producer',value.model.repo];evidence[4]=['SDK version',value.model.revision||'Not supplied'];evidence[5]=['SDK terms',value.model.license];
      evidence[6]=['Depth convention',`Camera Z, in metres · original export: ${value.zed.originalUnits}`];
      evidence[8]=['Processing','An external SDK export. BrainSNN did not run a depth model.'];
      evidence.push(['Declared SDK depth mode',value.model.variant||'Not supplied'],['Calibration','Rectified-left intrinsics declared by the producer'],['Sampling stride',`Every ${value.zed.samplingStride} pixel(s) on each original axis`]);
    }
    $('[data-depth-evidence]').innerHTML=evidence.map(([name,value])=>`<dt>${esc(name)}</dt><dd>${esc(value)}</dd>`).join('');showFrame(0);
  }
  async function openResult(context){
    const token=++epoch,artifactIndex=context.job.artifacts.findIndex(a=>a.name==='depth-sequence.json'&&a.kind==='evidence');
    if(artifactIndex<0)throw Error('This result has no depth-sequence.json evidence.');
    if(context.job.artifacts[artifactIndex].size>MAX_DEPTH_SEQUENCE_BYTES)throw Error('Depth review files are limited to 16 MiB.');
    const bytes=await context.sourceClient.previewArtifact(context.job,artifactIndex),value=parseDepthSequence(bytes),hash=await sha256(bytes);
    if(token!==epoch||disposed)return;
    if(value.engine!==context.job.engine)throw Error('The depth sequence belongs to a different processing engine.');
    const expected=sourceBindings.get(context);if(expected)verifyDepthSource(value,expected);
    adopt(value,hash,bytes,!!expected);status('Depth result opened. Inspect frames and estimated distances.');
  }
  async function run(){
    const file=selectedFile();if(!file||!$('[data-depth-consent]').checked)throw Error('Choose a source and approve processing it first.');
    const image=/\.(jpe?g|png|webp)$/i.test(file.name),video=/\.(mp4|mov|webm)$/i.test(file.name);
    if(!image&&!video)throw Error('Choose a JPEG, PNG, WebP, MP4, MOV or WebM source.');
    if(file.size<1||file.size>256*1024*1024)throw Error('Use a source no larger than 256 MiB.');
    if(busy||preparing)throw Error('Wait for the current depth task or cancel it first.');
    const engine=$('[data-depth-engine]').value,kind=image?'image':'video',token=++epoch,controller=new AbortController();preparing=controller;renderControls();onChange();
    let expected,connection;
    try{
      connection=await getConnection();
      status('Checking the selected source file…');
      expected={kind,sha256:await hashSourceFile(file,{signal:controller.signal})};
      if(token!==epoch||disposed||controller.signal.aborted)throw new DOMException('Cancelled','AbortError');
    }catch(error){if(controller.signal.aborted)throw new DOMException('Cancelled','AbortError');throw error;}
    finally{if(preparing===controller)preparing=null;renderControls();onChange();}
    const context=await runner.run({engine,inputs:[{file,kind}],expectedClient:connection.client,sourceNames:[file.name]});
    sourceBindings.set(context,expected);
    refresh();if(token!==epoch||disposed){status('Depth processing finished. The result is in your workspace files.');return;}await openResult(context);
  }
  function clearReview(){lightSource=null;lightResult=null;visibleFrame=null;epoch++;paintEpoch++;sequence=null;rawBytes=null;range=null;artifactSha=null;sourceMatched=false;pixel=null;viewer?.clear();$('[data-depth-result]').hidden=true;$('[data-depth-file]').value='';$('[data-depth-zed-file]').value='';$('[data-depth-known]').value='';status('Depth review cleared.');}
  async function openLocalFile(file,zedOnly){
    if(!file)return;
    const token=++epoch;
    try{
      if(file.size<1||file.size>MAX_DEPTH_SEQUENCE_BYTES)throw Error('Choose a depth-sequence JSON file up to 16 MiB.');
      const bytes=await file.arrayBuffer();
      if(token!==epoch||disposed)return;
      const value=parseDepthSequence(bytes);
      if(zedOnly&&value.engine!==ZED_DEPTH_ENGINE)throw Error('Choose a BrainSNN ZED SDK depth export.');
      const hash=await sha256(bytes);
      if(token!==epoch||disposed)return;
      adopt(value,hash,bytes);
      status(value.engine===ZED_DEPTH_ENGINE?'ZED depth opened locally. Adjust the confidence filter to review visible points.':'Saved depth opened locally. Model provenance comes from the file.');
    }catch(error){if(token===epoch&&!disposed)throw error;}
  }
  async function cancelWork(){preparing?.abort();await runner.cancel();status('Depth processing cancelled.');}
  on('[data-depth-connect]','click',()=>connect?.());
  on('[data-depth-source]','change',()=>{epoch++;$('[data-depth-consent]').checked=false;renderControls();});
  on('[data-depth-consent]','change',renderControls);on('[data-depth-engine]','change',()=>{$('[data-depth-consent]').checked=false;renderControls();});
  on('[data-depth-run]','click',()=>void attempt(run));on('[data-depth-cancel]','click',()=>void attempt(cancelWork));
  on('[data-depth-real-example]', 'click', () => void attempt(async () => {
    const token = ++epoch;
    status('Opening the Freiburg3 camera example…');
    const response = await fetch(new URL('./examples/depth/tum-fr3-depth.json', import.meta.url));
    if (disposed || token !== epoch) return;
    if (!response.ok) throw Error('The Freiburg3 camera example could not be opened.');
    const bytes = await response.arrayBuffer();
    const value = parseDepthSequence(bytes), hash = await sha256(bytes);
    if (disposed || token !== epoch) return;
    if (hash !== TUM_RESULT_SHA || value.source.sha256 !== TUM_SOURCE_SHA || value.engine !== 'metric-depth-sequence' || !value.provenance.inferenceExecuted) {
      throw Error('The example does not identify the expected Freiburg3 RGB clip and executed depth engine.');
    }
    adopt(value, hash, bytes);
    $('[data-depth-origin]').textContent = 'FREIBURG3 KINECT RGB · MODEL-ESTIMATED DEPTH';
    $('[data-depth-light-preset]').value = 'warm-left';
    $('[data-depth-lighting]').open = true;
    updateLighting();
    status('Freiburg3 recording opened. Scrub the frames to compare source RGB, estimated depth and preview lighting.');
  }));
  on('[data-depth-example]','click',()=>{epoch++;adopt(authoredDepthSequence());status('Authored example ready. No source was uploaded and no model ran.');});
  on('[data-depth-zed-example]','click',()=>{epoch++;adopt(authoredZedDepthSequence());status('Authored confidence example ready. Adjust the filter to see which pixels it keeps.');});
  on('[data-depth-file]','change',event=>{const file=event.currentTarget.files[0];void attempt(()=>openLocalFile(file,false));});
  on('[data-depth-zed-file]','change',event=>{const file=event.currentTarget.files[0];void attempt(()=>openLocalFile(file,true));});
  on('[data-depth-zed-threshold]','input',event=>{if(sequence?.zed){maxConfidence=Number(event.currentTarget.value);showFrame(index);}});
  on('[data-depth-open-result]','click',()=>void attempt(async()=>{const key=$('[data-depth-results]').value;if(!key)throw Error('Choose a saved workspace result.');await openResult(getResult(key));}));
  on('[data-depth-prev]','click',()=>showFrame(index-1));on('[data-depth-next]','click',()=>showFrame(index+1));on('[data-depth-seek]','input',()=>showFrame(Number($('[data-depth-seek]').value)));
  on('[data-depth-map]','click',event=>{if(!sequence)return;const frame=sequence.frames[index],rect=event.currentTarget.getBoundingClientRect();pixel={x:Math.max(0,Math.min(frame.width-1,Math.floor((event.clientX-rect.left)/rect.width*frame.width))),y:Math.max(0,Math.min(frame.height-1,Math.floor((event.clientY-rect.top)/rect.height*frame.height)))};$('[data-depth-known]').value='';updateProbe();});
  on('[data-depth-map]','keydown',event=>{if(!sequence||!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key))return;event.preventDefault();const frame=sequence.frames[index];pixel??={x:Math.floor(frame.width/2),y:Math.floor(frame.height/2)};pixel.x=Math.max(0,Math.min(frame.width-1,pixel.x+(event.key==='ArrowRight'?1:event.key==='ArrowLeft'?-1:0)));pixel.y=Math.max(0,Math.min(frame.height-1,pixel.y+(event.key==='ArrowDown'?1:event.key==='ArrowUp'?-1:0)));$('[data-depth-known]').value='';updateProbe();});
  on('[data-depth-lighting]', 'toggle', updateLighting);
  on('[data-depth-light-preset]', 'change', updateLighting);
  on('[data-depth-save-light-png]', 'click', () => void attempt(async () => {
    const edit = lightResult;
    if (!edit) return;
    const frame = sequence.frames[index];
    const blob = await new Promise(resolve => $('[data-depth-light-preview]').toBlob(resolve, 'image/png'));
    if (disposed || edit !== lightResult) return;
    if (!blob) throw Error('The browser could not export this preview.');
    const name = `appearance-frame-${frame.index}-${edit.preset}`;
    if (sequence.source.sha256 === TUM_SOURCE_SHA) {
      const data = await blob.arrayBuffer();
      if (disposed || edit !== lightResult) return;
      const entries = [{name: name + '.png', data}, {name: 'CREDITS.txt', data: Object.values(TUM_CREDIT).join('\n') + '\n'}];
      download(name + '.zip', new Blob(zipParts(entries), {type: 'application/zip'}));
    } else {
      download(name + '.png', blob);
    }
  }));
  on('[data-depth-save-light]', 'click', () => void attempt(saveLighting));
  on('[data-depth-known]','input',updateProbe);on('[data-depth-3d]','toggle',updatePoints);
  for(const button of root.querySelectorAll('[data-depth-turn]'))button.addEventListener('click',()=>viewer?.rotateYaw(button.dataset.depthTurn==='left'?.2:-.2),{signal});
  on('[data-depth-reset-view]','click',()=>viewer?.reset());
  on('[data-depth-save-ply]','click',()=>{if(sequence)download(`depth-frame-${visibleFrame.index}.ply`,new Blob([exportDepthFramePLY(visibleFrame,range,{sourceSha256:sequence.source.sha256,zedConfidenceMax:sequence.zed?maxConfidence:null})],{type:'text/plain'}));});
  on('[data-depth-save-json]','click',()=>{if(sequence)download('depth-sequence.json',new Blob([rawBytes??JSON.stringify(sequence)],{type:'application/json'}));});
  on('[data-depth-save-project]','click',()=>void attempt(()=>{if(!sequence)throw Error('Open a depth review first.');if(!saveToProject)throw Error('Project saving is unavailable in this view.');return saveToProject({name:'brainsnn-depth-review.json',content_text:JSON.stringify(summary(),null,2)});}));
  on('[data-depth-clear]','click',clearReview);refresh();
  return {refresh,open(){shown=true;refresh();updatePoints();},suspend(){shown=false;epoch++;preparing?.abort();},openResult,
    isActive:()=>!!preparing||runner.isActive(),getReport:()=>sequence?summary():null,
    async clear(){await cancelWork();clearReview();sourceBindings=new WeakMap();$('[data-depth-source]').value='';$('[data-depth-consent]').checked=false;renderControls();},
    dispose(){disposed=true;epoch++;paintEpoch++;preparing?.abort();runner.dispose();abort.abort();viewer?.destroy();}};
}
