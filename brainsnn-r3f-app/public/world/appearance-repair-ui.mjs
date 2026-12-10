import {MAX_APPEARANCE_INPUT_BYTES} from './appearance-repair.mjs';

const VIEWS=[['original','Original target','The supplied target image.'],['reprojected','Source reprojection','Observed source colours projected into the target camera. Use the coverage map to distinguish unsupported pixels from observed dark surfaces.'],['repaired','Repaired target','Supported, consistent source colours replace target pixels. Other pixels retain the original target.'],['coverage','Source coverage','Green: sufficient source views. Dark: insufficient or missing support. Conflicts are shown separately.'],['conflict','Colour conflicts','Coral: source colours disagree. These pixels keep their original target colour.']];
const abortError=()=>new DOMException('Appearance review cancelled.','AbortError');

export function mountAppearanceRepair({root,onExample}){
  root.innerHTML=`<h3>Repair a camera view</h3>
    <p>Compare a degraded target image with registered source RGB-D views from the same asset. Try the authored example, or open your original PLY, SPLAT or GLB above and its matching input below.</p>
    <div class="appearance-actions"><button type="button" class="primary" data-appearance-example>Try the appearance example</button><button type="button" data-appearance-clear disabled>Clear appearance review</button></div>
    <div class="appearance-input"><label>Matching appearance input or saved review JSON<input type="file" accept=".json,application/json" data-appearance-file disabled></label><p class="micro">Files stay on this device. The input includes camera poses, depth, source images and the target image. JSON up to 48 MiB. <a href="https://github.com/slavazeph-coder/the-brain/blob/main/docs/world-appearance-repair.md" target="_blank" rel="noopener">Input format and method</a></p></div>
    <p class="appearance-source" data-appearance-source>No source asset loaded.</p>
    <div class="appearance-actions"><button type="button" class="primary" data-appearance-run disabled>Run appearance repair</button><button type="button" data-appearance-cancel disabled>Cancel</button><button type="button" data-appearance-export disabled>Save source, input and review</button></div>
    <p data-appearance-status role="status" aria-live="polite">Choose the authored example or open an original asset to begin.</p>
    <div data-appearance-review hidden>
      <p class="appearance-provenance" data-appearance-provenance></p>
      <div class="appearance-metrics" data-appearance-metrics aria-label="Appearance repair evidence"></div>
      <p class="appearance-warning" data-appearance-warning></p>
      <div class="appearance-images">${VIEWS.map(([key,title,caption])=>`<figure data-appearance-figure="${key}"${key==='original'?'':' hidden'}><figcaption><strong>${title}</strong><span>${caption}</span></figcaption><canvas data-appearance-canvas="${key}" role="img" aria-label="${title}" width="1" height="1"></canvas></figure>`).join('')}</div>
      <details class="appearance-binding"><summary>Source, camera and result binding</summary><pre data-appearance-record></pre></details>
    </div>
    <p class="appearance-limit">This local method reprojects supplied observations and repairs supported image pixels. It does not run the GeoFix model or validate depth, camera calibration or physical accuracy. The 3D asset and its camera recordings keep their original appearance.</p>`;
  const $=name=>root.querySelector(`[data-appearance-${name}]`),controller=new AbortController(),signal=controller.signal;
  let source=null,worker=null,inputBytes=null,info=null,current=null,reader=null,epoch=0,requestId=0,busy=false,disposed=false;
  const pending=new Map();
  function status(message,error=false){$('status').textContent=message;$('status').classList.toggle('appearance-error',error);}
  function controls(){
    $('file').disabled=!source;
    $('example').disabled=disposed;
    $('run').disabled=busy||!source||!inputBytes;
    $('cancel').disabled=!busy;
    $('export').disabled=busy||!current||!worker;
    $('clear').disabled=!inputBytes&&!busy&&!current;
    root.setAttribute('aria-busy',String(busy));
  }
  function cancelRead(){const old=reader;reader=null;if(old)void old.cancel().catch(()=>{});}
  function terminate(){
    worker?.terminate();worker=null;
    for(const item of pending.values()){clearTimeout(item.timer);item.reject(abortError());}
    pending.clear();
  }
  function clearPictures(){
    $('review').hidden=true;$('metrics').replaceChildren();$('warning').textContent='';$('record').textContent='';$('provenance').textContent='';
    for(const [key] of VIEWS){const canvas=root.querySelector(`[data-appearance-canvas="${key}"]`);canvas.width=canvas.height=1;root.querySelector(`[data-appearance-figure="${key}"]`).hidden=key!=='original';}
  }
  function clear(message='Appearance review cleared. Open a matching input or saved review.',{keepSource=false}={}){
    epoch++;cancelRead();terminate();inputBytes=info=current=null;busy=false;
    if(!keepSource)source=null;
    $('file').value='';clearPictures();showSource();controls();status(message);
  }
  function showSource(){
    $('source').textContent=source?`${source.source.name} · exact original asset · SHA-256 ${source.source.sha256}`:'No original asset is available in this orientation. Open a file or restore the original asset.';
  }
  function startWorker(){
    if(typeof Worker!=='function')throw Error('This browser needs Web Worker support for local appearance review.');
    worker=new Worker(new URL('./appearance-repair-worker.mjs',import.meta.url),{type:'module'});
    worker.onmessage=({data})=>{const item=pending.get(data.id);if(!item)return;pending.delete(data.id);clearTimeout(item.timer);data.ok?item.resolve(data):item.reject(Error(data.error));};
    worker.onerror=()=>{
      const items=[...pending.values()];pending.clear();worker?.terminate();worker=null;
      for(const item of items){clearTimeout(item.timer);item.reject(Error('The appearance worker could not finish. Reopen a smaller matching input.'));}
    };
  }
  function request(operation,extra={},transfer=[]){
    const id=++requestId;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{pending.delete(id);reject(Error('Appearance review exceeded its time limit. Use a smaller input.'));terminate();},90000);
      pending.set(id,{resolve,reject,timer});
      try{worker.postMessage({id,operation,...extra},transfer);}catch(error){pending.delete(id);clearTimeout(timer);reject(error);}
    });
  }
  function paint(key,values,width,height,mask=false){
    const canvas=root.querySelector(`[data-appearance-canvas="${key}"]`);canvas.width=width;canvas.height=height;
    const pixels=new Uint8ClampedArray(width*height*4);
    for(let i=0;i<width*height;i++){
      if(mask){const color=values[i]?(key==='coverage'?[61,219,173]:[255,108,116]):[27,33,47];pixels.set(color,i*4);}
      else{pixels[i*4]=values[i*3];pixels[i*4+1]=values[i*3+1];pixels[i*4+2]=values[i*3+2];}
      pixels[i*4+3]=255;
    }
    canvas.getContext('2d').putImageData(new ImageData(pixels,width,height),0,0);
    root.querySelector(`[data-appearance-figure="${key}"]`).hidden=false;
  }
  function describe(value){
    info=value;
    const p=value.provenance;
    $('provenance').textContent=`${p.kind==='authored'?'Authored example':'Provided observations'} · ${p.description} Target ${value.targetId}: ${value.width} × ${value.height} pixels · ${value.views.length} source views. Poses: ${p.poseSource}. Scale: ${p.scaleBasis}.`;
    $('record').textContent=JSON.stringify(value,null,2);
    $('review').hidden=false;
  }
  function render(value){
    current=value;
    for(const key of ['original','reprojected','repaired'])paint(key,value[`${key}Rgb`],value.width,value.height);
    paint('coverage',value.coverageMask,value.width,value.height,true);paint('conflict',value.conflictMask,value.width,value.height,true);
    const summary=value.summary;
    const metrics=[['Target pixels',summary.pixelCount],['Observed pixels',summary.observedPixels],['With enough source views',summary.coveredPixels],['Repaired pixels',summary.repairedPixels],['Colour conflicts',summary.conflictPixels],['Unobserved pixels',summary.unobservedPixels]];
    $('metrics').replaceChildren(...metrics.map(([label,value])=>{const card=document.createElement('div'),name=document.createElement('span'),number=document.createElement('strong');name.textContent=label;number.textContent=Number(value).toLocaleString();card.append(name,number);return card;}));
    $('warning').textContent=`${summary.conflictPixels.toLocaleString()} conflicting, ${summary.unobservedPixels.toLocaleString()} unobserved and ${summary.insufficientSupportPixels.toLocaleString()} insufficiently supported pixels retain their original target colour. Coverage describes supplied observations; it does not establish their accuracy.`;
    $('record').textContent=JSON.stringify({input:info,summary,diagnostics:value.diagnostics,resultSha256:value.resultSha256,rasters:value.rasters},null,2);
    status(`Appearance review ready. ${summary.repairedPixels.toLocaleString()} of ${summary.pixelCount.toLocaleString()} target pixels repaired; ${summary.conflictPixels.toLocaleString()} colour conflicts.${info.replayVerified?' Saved review reproduced from the original inputs.':''}`);
  }
  async function openWorker(matched,bytes,token){
    startWorker();
    const sourceCopy=matched.buffer instanceof ArrayBuffer?matched.buffer.slice(0):matched.buffer.slice().buffer,inputCopy=bytes.slice().buffer;
    const opened=await request('open',{sourceBytes:sourceCopy,inputBytes:inputCopy,sourceName:matched.source.name},[sourceCopy,inputCopy]);
    if(token!==epoch||disposed||source!==matched)throw abortError();
    describe(opened.info);paint('original',opened.originalRgb,opened.info.width,opened.info.height);
    return opened;
  }
  async function readFile(file,token){
    if(!file.size||file.size>MAX_APPEARANCE_INPUT_BYTES)throw Error('Choose an appearance JSON file up to 48 MiB.');
    const stream=file.stream().getReader();reader=stream;const chunks=[];let length=0;
    try{
      while(true){const {done,value}=await stream.read();if(token!==epoch||disposed)throw abortError();if(done)break;length+=value.byteLength;if(length>file.size||length>MAX_APPEARANCE_INPUT_BYTES)throw Error('The input exceeded its declared size.');chunks.push(value);}
      if(length!==file.size)throw Error('The input was truncated while reading.');
      const bytes=new Uint8Array(length);let at=0;for(const chunk of chunks){bytes.set(chunk,at);at+=chunk.length;}return bytes;
    }finally{if(reader===stream)reader=null;void stream.cancel().catch(()=>{});stream.releaseLock();}
  }
  async function openBytes(bytes,expectedSource=source){
    if(!source||source!==expectedSource||disposed)return false;
    clear('Checking source bytes, cameras and image evidence…',{keepSource:true});
    const token=epoch,matched=source;busy=true;controls();
    try{
      if(!bytes.byteLength||bytes.byteLength>MAX_APPEARANCE_INPUT_BYTES)throw Error('Choose an appearance JSON file up to 48 MiB.');
      const copy=bytes instanceof Uint8Array?bytes.slice():new Uint8Array(bytes.slice(0));
      await openWorker(matched,copy,token);
      inputBytes=copy;
      status(info.replayVerified?'Saved review verified. Run appearance repair to display the reproduced images.':'Input matched to the original asset. Run appearance repair to compare the camera images.');
      return true;
    }catch(error){
      if(token===epoch&&!disposed){terminate();inputBytes=info=current=null;clearPictures();status(`Appearance input rejected: ${error.message}`,true);}
      return false;
    }finally{if(token===epoch&&!disposed){busy=false;controls();}}
  }
  async function openFile(file){
    if(!file||!source)return;
    clear('Reading the appearance input locally…',{keepSource:true});
    const token=epoch,matched=source;busy=true;controls();
    try{const bytes=await readFile(file,token);if(token===epoch&&!disposed&&source===matched)await openBytes(bytes,matched);}
    catch(error){if(token===epoch&&!disposed)status(`Appearance input rejected: ${error.message}`,true);}
    finally{if(token===epoch&&!disposed){busy=false;controls();}}
  }
  async function run(){
    if(!inputBytes||!source||busy||disposed)return false;
    const token=epoch,matched=source;busy=true;current=null;controls();
    for(const [key] of VIEWS)if(key!=='original')root.querySelector(`[data-appearance-figure="${key}"]`).hidden=true;
    $('metrics').replaceChildren();$('warning').textContent='';status('Reprojecting source observations and checking colour agreement…');
    try{
      if(!worker)await openWorker(matched,inputBytes,token);
      const next=await request('run');
      if(token!==epoch||disposed||source!==matched)return false;
      describe(next.info);render(next.result);return true;
    }catch(error){if(token===epoch&&!disposed){terminate();current=null;status(`Appearance repair stopped: ${error.message}`,true);}return false;}
    finally{if(token===epoch&&!disposed){busy=false;controls();}}
  }
  function cancel(){
    if(!busy)return;
    epoch++;cancelRead();terminate();busy=false;current=null;
    for(const [key] of VIEWS)if(key!=='original')root.querySelector(`[data-appearance-figure="${key}"]`).hidden=true;
    $('metrics').replaceChildren();$('warning').textContent='';$('record').textContent=info?JSON.stringify(info,null,2):'';
    controls();status(inputBytes?'Appearance repair cancelled. Run again to rebuild from the original inputs.':'Appearance input cancelled. Choose a matching file to continue.');
  }
  async function save(){
    if(!current||busy||!worker)return;
    const token=epoch;busy=true;controls();status('Preparing the exact source, input and reproducible review…');
    try{
      const output=await request('bundle');if(token!==epoch||disposed)return;
      const url=URL.createObjectURL(output.blob),link=document.createElement('a');link.href=url;link.download='appearance-repair-review.zip';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
      $('record').textContent=JSON.stringify({input:info,result:output.review.result},null,2);status('Appearance review saved. Reopen the original asset and appearance-review.json to verify the result.');
    }catch(error){if(token===epoch&&!disposed)status(`Appearance export failed: ${error.message}`,true);}
    finally{if(token===epoch&&!disposed){busy=false;controls();}}
  }
  const on=(name,event,callback)=>$(name).addEventListener(event,callback,{signal});
  on('file','change',()=>void openFile($('file').files[0]));on('run','click',()=>void run());on('cancel','click',cancel);
  on('clear','click',()=>clear(undefined,{keepSource:true}));on('export','click',()=>void save());
  on('example','click',()=>void onExample().catch(error=>status(`Appearance example could not open: ${error.message}`,true)));
  controls();
  return {
    setSource(value){clear('Open the matching appearance input or a saved review.');source=value;showSource();controls();},
    clear(message){clear(message);},openBytes,run,
    suspend(){if(busy)cancel();},
    dispose(){disposed=true;controller.abort();clear();},
  };
}
