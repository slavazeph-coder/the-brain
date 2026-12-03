import {MAX_GAUSSIAN_MATERIAL_BYTES} from './gaussian-material-data.mjs';

const TINTS={white:[1,1,1],warm:[1,.7,.4],cool:[.45,.7,1]};
const DEFAULTS={azimuth:25,elevation:35,intensity:3,ambient:.03,tint:'white'};

export function mountGaussianMaterialReview({root,getViewer,onExample,onActiveChange=()=>{}}){
  root.innerHTML=`<h3>Review Gaussian materials</h3>
    <p>Compare supplied materials under a directional light. Try the authored room, or open an original Gaussian asset above and its matching material file below.</p>
    <div class="material-actions"><button type="button" class="primary" data-material-example>Try the material room</button><button type="button" data-material-clear disabled>Clear material review</button></div>
    <div class="material-input"><label>Matching material JSON<input type="file" accept=".json,application/json" data-material-file disabled></label><p class="micro">Source and material files stay on this device. Source: up to 200,000 Gaussians and 64 MiB; materials: up to 64 MiB. <a href="https://github.com/slavazeph-coder/the-brain/blob/main/docs/world-gaussian-materials.md" target="_blank" rel="noopener">Format and example</a></p></div>
    <p data-material-status role="status">Choose the authored example or open a Gaussian asset to begin.</p>
    <div data-material-review hidden>
      <p class="micro material-source" data-material-source></p>
      <div class="material-controls"><label>Appearance<select data-material-mode><option value="original">Original capture colour</option><option value="lit">Direct-light material preview</option><option value="albedo">Supplied linear albedo</option><option value="roughness">Roughness</option><option value="metallic">Metallicity</option><option value="normals">Supplied normals</option><option value="parts">Material parts</option><option value="coverage">Material coverage</option></select></label>
      <div class="material-actions"><button type="button" data-material-turn="left">Turn left</button><button type="button" data-material-turn="right">Turn right</button><button type="button" data-material-reset-view>Reset view</button><button type="button" data-material-original>Show original</button></div></div>
      <p class="micro" data-material-legend>Original Gaussian colour retains the capture’s lighting. Supplied albedo is separate material data.</p>
      <fieldset class="material-light"><legend>Directional light</legend>
        <div class="material-grid"><label>Direction around the scene <output data-material-value="azimuth"></output><input type="range" min="-180" max="180" step="5" value="25" data-material-light="azimuth"></label>
        <label>Height of the light <output data-material-value="elevation"></output><input type="range" min="-90" max="90" step="5" value="35" data-material-light="elevation"></label>
        <label>Brightness · relative <output data-material-value="intensity"></output><input type="range" min="0" max="10" step="0.1" value="3" data-material-light="intensity"></label>
        <label>Ambient fill <output data-material-value="ambient"></output><input type="range" min="0" max="0.5" step="0.01" value="0.03" data-material-light="ambient"></label>
        <label>Light colour<select data-material-tint><option value="white">White</option><option value="warm">Warm</option><option value="cool">Cool</option></select></label></div>
        <button type="button" data-material-reset-light>Reset light</button>
      </fieldset>
      <div class="material-metrics" data-material-metrics aria-label="Material coverage and review"></div>
      <p class="material-warning" data-material-warning></p>
      <details open><summary>Material parts</summary><div class="material-table-wrap"><table><thead><tr><th scope="col">Part</th><th scope="col">Displayed Gaussians</th></tr></thead><tbody data-material-parts></tbody></table></div></details>
      <details open><summary>Review supplied proposals</summary><p class="micro">Choose the proposals to use. Compatible observations are combined by their supplied confidence. Conflicting observations keep the baseline or remain unknown. A supplied view hash does not establish that its material estimate is correct.</p><div class="material-proposals" data-material-proposals></div></details>
      <div class="material-actions"><button type="button" class="primary" data-material-export>Save materials and review</button></div>
      <p class="micro">The ZIP keeps the exact original asset and material file, your reviewed material document, and a receipt. The original asset is unchanged. Return to original appearance to preview or record a source-bound camera path.</p>
      <details><summary>File binding and review record</summary><pre data-material-receipt></pre></details>
    </div>
    <p class="material-limit">This preview uses supplied normals and linear albedo with Lambert/GGX direct lighting. Ambient fill is a simple display setting. It does not recover the original lighting, run a material model, trace shadows or indirect light, or validate physical reflectance.</p>`;

  const $=name=>root.querySelector(`[data-material-${name}]`),abort=new AbortController(),signal=abort.signal;
  let source=null,worker=null,epoch=0,requestId=0,busy=false,current=null,disposed=false,active=false,reader=null,settingsRevision=0;
  const pending=new Map();
  function status(text,error=false){$('status').textContent=text;$('status').classList.toggle('material-error',error);}
  function lock(value){
    busy=value;
    for(const node of root.querySelectorAll('button,input,select'))node.disabled=value&&!node.matches('[data-material-clear],[data-material-example],[data-material-file]');
    $('file').disabled=!source;
    $('clear').disabled=!source&&!current&&!worker;
    $('export').disabled=value||!current;
  }
  function cancelReads(){const old=reader;reader=null;if(old)void old.cancel().catch(()=>{});}
  function terminate(){worker?.terminate();worker=null;for(const {reject,timer} of pending.values()){clearTimeout(timer);reject(new DOMException('Material review cancelled','AbortError'));}pending.clear();}
  function unshade(){
    getViewer()?.setGaussianMaterials(null);
    if(active){active=false;onActiveChange(false);}
  }
  function resetSettings(){for(const [key,value] of Object.entries(DEFAULTS)){const node=key==='tint'?$('tint'):root.querySelector(`[data-material-light="${key}"]`);node.value=String(value);}$('mode').value='original';settingsRevision++;}
  function clear(message='Material review cleared. Open a matching material file to continue.',{keepSource=false}={}){
    epoch++;cancelReads();terminate();unshade();current=null;if(!keepSource)source=null;
    $('file').value='';$('review').hidden=true;$('receipt').textContent='';$('parts').replaceChildren();$('proposals').replaceChildren();resetSettings();lock(false);status(message);
  }
  function startWorker(){
    if(typeof Worker!=='function')throw Error('This browser cannot run the local material worker. Open the review in a browser with Web Worker support.');
    worker=new Worker(new URL('./gaussian-material-worker.mjs',import.meta.url),{type:'module'});
    worker.onmessage=({data})=>{const item=pending.get(data.id);if(!item)return;pending.delete(data.id);clearTimeout(item.timer);data.ok?item.resolve(data):item.reject(Error(data.error));};
    worker.onerror=()=>{for(const item of pending.values()){clearTimeout(item.timer);item.reject(Error('The material worker could not finish. Try a smaller file.'));}pending.clear();};
  }
  function request(operation,extra={},transfer=[]){
    const id=++requestId;
    return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{pending.delete(id);reject(Error('Material review exceeded its time limit. Try a smaller file.'));terminate();},90000);pending.set(id,{resolve,reject,timer});worker.postMessage({id,operation,...extra},transfer);});
  }
  function previewSettings(){
    const value=Object.fromEntries(['azimuth','elevation','intensity','ambient'].map(key=>{const n=Number(root.querySelector(`[data-material-light="${key}"]`).value);root.querySelector(`[data-material-value="${key}"]`).textContent=String(n)+(key==='azimuth'||key==='elevation'?'°':'');return[key,n];}));
    const az=value.azimuth*Math.PI/180,el=value.elevation*Math.PI/180;
    return {mode:$('mode').value,lightDirection:[Math.sin(az)*Math.cos(el),Math.sin(el),Math.cos(az)*Math.cos(el)],lightColor:TINTS[$('tint').value],intensity:value.intensity,ambient:value.ambient};
  }
  function applyView(){
    if(!current)return;
    const settings=previewSettings(),next=settings.mode!=='original';
    try{
      if(next&&!active){active=true;onActiveChange(true);}
      getViewer().setGaussianMaterialView(settings);
      if(!next&&active){active=false;onActiveChange(false);}
      $('legend').textContent={original:'Original Gaussian colour retains the capture’s lighting. Supplied albedo is separate material data.',lit:'Direct-light preview from supplied materials. Magenta marks rows without usable material data. No shadows or indirect illumination are traced.',albedo:'Supplied linear albedo displayed as sRGB. Magenta marks missing values; captured Gaussian colour is not substituted.',roughness:'Perceptual roughness: black is smooth and white is rough. The lighting calculation uses a 0.045 numerical floor.',metallic:'Metallicity: black is dielectric and white is metallic. These values are supplied or explicitly accepted.',normals:'Supplied oriented normals: XYZ maps to RGB. No normal is inferred from the Gaussian shape.',parts:'Each supplied material part has a stable colour. Magenta marks material rows that remain unknown.',coverage:'Green: baseline material. Cyan: accepted proposal material. Magenta: unknown.'}[settings.mode];
      settingsRevision++;
      return true;
    }catch(error){clear(`Material preview failed: ${error.message}`,{keepSource:true});status(`Material preview failed: ${error.message}`,true);return false;}
  }
  function showOriginal(){if(!current)return;$('mode').value='original';applyView();}
  function renderReview(result){
    current=result;getViewer().setGaussianMaterials(result.review);
    $('review').hidden=false;
    const {source:identity,parts,proposals}=result.info,d=result.review.diagnostics;
    $('source').textContent=`${identity.name} · ${identity.totalRows.toLocaleString()} source Gaussians · SHA-256 ${identity.sha256}`;
    const cards=[['Source Gaussians',d.totalRows],['With material data',d.coveredRows],['Unknown rows',d.missingRows],['Conflicting rows',d.conflictRows],['Accepted proposal rows',d.acceptedRows],['Displayed Gaussians',d.renderedRows]].map(([label,value])=>{const box=document.createElement('div'),name=document.createElement('span'),number=document.createElement('strong');name.textContent=label;number.textContent=Number(value).toLocaleString();box.append(name,number);return box;});
    $('metrics').replaceChildren(...cards);
    $('warning').textContent=d.conflictRows?`${d.conflictRows.toLocaleString()} source rows have conflicting selected proposals. Their baseline materials are retained where supplied; other rows stay unknown.`:d.missingRows?`${d.missingRows.toLocaleString()} source rows have no accepted material data. They appear magenta in material views.`:'Every source row has material data. Material accuracy and supplied evidence remain unverified.';
    if(d.normalEstimatedRows)$('warning').textContent+=` ${d.normalEstimatedRows.toLocaleString()} normals are declared estimated.`;
    const counts=new Uint32Array(parts.length);for(let i=0;i<result.review.partIndex.length;i++)if(result.review.coverage[i]&&result.review.partIndex[i]>=0)counts[result.review.partIndex[i]]++;
    $('parts').replaceChildren(...parts.map((part,i)=>{const row=document.createElement('tr'),name=document.createElement('th'),count=document.createElement('td');name.scope='row';name.textContent=part.label;count.textContent=counts[i].toLocaleString();row.append(name,count);return row;}));
    const accepted=new Set(result.review.acceptedProposalIds);
    $('proposals').replaceChildren(...proposals.map(proposal=>{const label=document.createElement('label'),input=document.createElement('input'),body=document.createElement('span'),title=document.createElement('strong'),detail=document.createElement('small');input.type='checkbox';input.dataset.materialProposal=proposal.id;input.checked=accepted.has(proposal.id);title.textContent=`Use ${proposal.label}`;detail.textContent=`${proposal.rowCount.toLocaleString()} proposed rows · view ${proposal.viewId} · declared evidence ${proposal.evidenceSha256.slice(0,16)}…`;body.append(title,detail);label.append(input,body);input.addEventListener('change',()=>void reviewProposals(),{signal});return label;}));
    if(!proposals.length)$('proposals').textContent='This file has no pending material proposals.';
    $('receipt').textContent=JSON.stringify({source:identity,diagnostics:d,acceptedProposalIds:result.review.acceptedProposalIds,modelExecuted:false,physicalValidation:false},null,2);
    if(applyView())status(`Materials ready. ${d.coveredRows.toLocaleString()} of ${d.totalRows.toLocaleString()} source rows covered; ${d.conflictRows.toLocaleString()} conflicts.`);
  }
  async function readFile(file,token){
    if(!file.size||file.size>MAX_GAUSSIAN_MATERIAL_BYTES)throw Error('Choose a material JSON file up to 64 MiB.');
    const stream=file.stream().getReader();reader=stream;const chunks=[];let length=0;
    try{while(true){const {done,value}=await stream.read();if(token!==epoch||disposed)throw new DOMException('Material read cancelled','AbortError');if(done)break;length+=value.byteLength;if(length>file.size||length>MAX_GAUSSIAN_MATERIAL_BYTES)throw Error('Material file exceeded its declared size.');chunks.push(value);}if(length!==file.size)throw Error('Material file was truncated while reading.');const bytes=new Uint8Array(length);let at=0;for(const chunk of chunks){bytes.set(chunk,at);at+=chunk.length;}return bytes;}
    finally{if(reader===stream)reader=null;void stream.cancel().catch(()=>{});stream.releaseLock();}
  }
  async function openBytes(bytes,expectedSource=source){
    if(!source||source!==expectedSource||disposed)return;
    clear('Checking the exact source, materials and proposals…',{keepSource:true});
    const token=epoch,matched=source;lock(true);
    try{
      if(!bytes.byteLength||bytes.byteLength>MAX_GAUSSIAN_MATERIAL_BYTES)throw Error('Choose a material JSON file up to 64 MiB.');
      startWorker();
      const sourceBytes=matched.buffer.slice(0),parsed=structuredClone(matched.parsed),sidecarBytes=bytes instanceof Uint8Array?bytes.slice().buffer:bytes.slice(0);
      const result=await request('open',{sourceBytes,sourceName:matched.source.name,parsed,sidecarBytes},[sourceBytes,sidecarBytes,parsed.points.buffer,parsed.sourceIndices.buffer]);
      if(token!==epoch||disposed||source!==matched)return;
      renderReview(result);
    }catch(error){if(token===epoch&&!disposed){terminate();unshade();current=null;$('review').hidden=true;status(`Materials rejected: ${error.message}`,true);}}
    finally{if(token===epoch&&!disposed)lock(false);}
  }
  async function openFile(file){
    if(!file||!source)return;
    clear('Reading the material file locally…',{keepSource:true});const token=epoch,matched=source;lock(true);
    try{const bytes=await readFile(file,token);if(token===epoch&&!disposed&&source===matched)await openBytes(bytes,matched);}
    catch(error){if(token===epoch&&!disposed)status(`Materials rejected: ${error.message}`,true);}
    finally{if(token===epoch&&!disposed)lock(false);}
  }
  async function reviewProposals(){
    if(!current||busy)return;
    const acceptedProposalIds=Array.from(root.querySelectorAll('[data-material-proposal]:checked'),node=>node.dataset.materialProposal),token=epoch;
    lock(true);status('Checking selected material proposals…');
    try{const result=await request('review',{acceptedProposalIds});if(token===epoch&&!disposed)renderReview(result);}
    catch(error){if(token===epoch&&!disposed){clear(`Material review failed: ${error.message}`,{keepSource:true});status(`Material review failed: ${error.message}`,true);}}
    finally{if(token===epoch&&!disposed)lock(false);}
  }
  const on=(name,event,callback)=>$(name).addEventListener(event,callback,{signal});
  on('file','change',()=>void openFile($('file').files[0]));
  on('clear','click',()=>clear(undefined,{keepSource:true}));
  on('example','click',()=>{void onExample().catch(error=>status(`Example could not open: ${error.message}`,true));});
  on('mode','change',applyView);on('original','click',showOriginal);on('tint','change',applyView);
  for(const input of root.querySelectorAll('[data-material-light]'))input.addEventListener('input',applyView,{signal});
  for(const button of root.querySelectorAll('[data-material-turn]'))button.addEventListener('click',()=>getViewer()?.rotateYaw(button.dataset.materialTurn==='left'?-.3:.3),{signal});
  on('reset-view','click',()=>getViewer()?.reset());
  on('reset-light','click',()=>{const mode=$('mode').value;resetSettings();$('mode').value=mode;applyView();});
  on('export','click',async()=>{
    if(!current||busy)return;const token=epoch,revision=settingsRevision,settings=previewSettings();lock(true);status('Preparing the original files, reviewed materials and receipt…');
    try{
      const lighting={model:'lambert-ggx-direct-v1',mode:settings.mode,direction:settings.lightDirection,color:settings.lightColor,intensity:settings.intensity,ambient:settings.ambient,display:'linear-clamp-srgb',minimumRoughness:.045};
      const result=await request('bundle',{lighting});if(token!==epoch||revision!==settingsRevision||disposed)return;
      const url=URL.createObjectURL(result.blob),link=document.createElement('a');link.href=url;link.download='gaussian-material-review.zip';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
      $('receipt').textContent=JSON.stringify(result.receipt,null,2);status('Material review saved with the exact original files and accepted proposal record.');
    }catch(error){if(token===epoch&&!disposed){clear(`Material export failed: ${error.message}`,{keepSource:true});status(`Material export failed: ${error.message}`,true);}}
    finally{if(token===epoch&&!disposed)lock(false);}
  });
  resetSettings();lock(false);
  return {
    setSource(value){const gaussian=value?.parsed?.kind==='gaussian-splat';clear(gaussian?'Open the matching material JSON, or try the authored material room.':'Open an original Gaussian asset or try the authored material room.');source=gaussian?value:null;lock(false);},
    openBytes,showOriginal,
    suspend(){if(busy)clear('Material review stopped. Open the matching material file again.',{keepSource:true});},
    clear(message){clear(message);},
    dispose(){disposed=true;abort.abort();clear();},
  };
}
