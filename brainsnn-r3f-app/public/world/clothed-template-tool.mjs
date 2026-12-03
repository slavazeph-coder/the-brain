import {MAX_TEMPLATE_BYTES,MAX_SURFACE_BYTES} from './clothed-template-data.mjs';
import {createMeshViewer} from './mesh-viewer.mjs';

export const clothedTemplatePanel=`<section id="layer-panel-clothedtemplate" role="tabpanel" aria-labelledby="layer-tab-clothedtemplate" hidden>
  <p>Compare a body template with its clothing surface, follow the same points through a pose, and save the reviewed mesh. Start with the authored mannequin or open a template and its matching offsets.</p>
  <div class="layer-toolbar"><button type="button" class="primary" data-clothed-example>Try the clothed mannequin</button><button type="button" data-clothed-clear>Clear review</button></div>
  <details data-clothed-inputs><summary>Open your own template and surface</summary>
    <div class="layer-input-row"><label>Canonical template · JSON<input data-clothed-template type="file" accept=".json,application/json"></label><label>Matching clothing offsets · JSON<input data-clothed-surface type="file" accept=".json,application/json"></label></div>
    <button type="button" data-clothed-open>Open these files</button>
    <p class="layer-note">Files stay on this device. Use a template in declared metres with Y up, up to 200,000 vertices and 400,000 triangles. The offsets must name the exact template and point order. Template: up to 32 MiB; offsets: up to 64 MiB. <a href="https://github.com/slavazeph-coder/the-brain/blob/main/docs/world-clothed-template.md" target="_blank" rel="noopener">File format and example</a></p>
  </details>
  <p data-clothed-status role="status">Choose the example or your own files to begin.</p>
  <div data-clothed-review hidden>
    <p data-clothed-identity class="layer-note clothed-wrap"></p>
    <div class="layer-stage clothed-stage" data-clothed-stage role="img" aria-label="Reviewed clothed template. Drag to turn, scroll to zoom, or use the view buttons."></div>
    <p id="clothed-viewer-help" class="layer-note">Drag to turn the model. Use the left and right arrow keys in the viewer or the view buttons below. The mannequin is an authored geometry example.</p>
    <div class="layer-toolbar"><button type="button" data-clothed-turn="left">Turn left</button><button type="button" data-clothed-turn="right">Turn right</button><button type="button" data-clothed-reset-view>Reset view</button><label class="layer-check"><input data-clothed-base type="checkbox"><span>Show the base body in this pose</span></label></div>
    <div class="layer-input-row">
      <label>Clothing amount <output data-clothed-amount-value>100%</output><input data-clothed-amount type="range" min="0" max="2" step="0.05" value="1"></label>
      <label>Surface colours<select data-clothed-color><option value="correspondence">Corresponding points</option><option value="offset">Offset magnitude</option><option value="labels">Surface labels</option></select></label>
    </div>
    <p data-clothed-legend class="layer-note">Corresponding points keep their original colours as the clothing amount or pose changes.</p>
    <details data-clothed-pose><summary>Try a pose</summary>
      <p class="layer-note">The supplied rig moves the body and clothing together. Offsets are applied before skinning. This is a geometric pose preview.</p>
      <label>Joint<select data-clothed-bone></select></label>
      <div class="layer-input-row">${['x','y','z'].map(axis=>`<label>Rotate ${axis.toUpperCase()} · degrees<input type="number" min="-180" max="180" step="5" value="0" data-clothed-angle="${axis}"></label>`).join('')}</div>
      <button type="button" data-clothed-reset-pose>Return to rest pose</button>
    </details>
    <div data-clothed-metrics class="clothed-metrics" aria-label="Geometry review measurements"></div>
    <p data-clothed-warning class="layer-note"></p>
    <div class="layer-toolbar"><button type="button" class="primary" data-clothed-download>Save clothing surface and review</button></div>
    <p class="layer-note">The ZIP keeps your original files, the clothing surface as OBJ and GLB, and a report with the settings and file hashes. It always exports the clothing surface, including while you compare the base body. Exported meshes are static in the reviewed pose.</p>
    <details><summary>Source and geometry checks</summary><p data-clothed-hashes class="layer-note clothed-wrap"></p><pre data-clothed-receipt class="clothed-receipt"></pre></details>
  </div>
  <p class="layer-note">Research preview. File and geometry checks do not establish anatomical accuracy, garment fit or physical collision safety. Proteus inference and cloth dynamics are not included.</p>
</section>`;

function download(blob,name) {
  const url=URL.createObjectURL(blob),link=document.createElement('a');
  link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}

/** Local worker owns heavy parsing and math. Replacing inputs terminates old work and invalidates its export. */
export function mountClothedTemplateTool({root,signal}) {
  const panel=root.querySelector('#layer-panel-clothedtemplate'),$=s=>panel.querySelector(s);
  const on=(s,event,fn)=>$(s).addEventListener(event,fn,{signal});
  let worker=null,viewer=null,viewerEvents=null,epoch=0,requestId=0,busy=false,disposed=false,pose=Object.create(null),current=null;
  const pending=new Map();
  function message(text,error=false){$('[data-clothed-status]').textContent=text;$('[data-clothed-status]').classList.toggle('clothed-error',error);}
  function lock(value){busy=value;for(const node of panel.querySelectorAll('button,input,select'))node.disabled=value&&!node.matches('[data-clothed-clear]');if(!value)$('[data-clothed-download]').disabled=!current||Boolean(current.stats?.collapsedFaces||current.stats?.posedCollapsedFaces);}
  function terminate(){worker?.terminate();worker=null;for(const {reject,timer} of pending.values()){clearTimeout(timer);reject(new DOMException('Review cancelled','AbortError'));}pending.clear();}
  function clearView(){viewerEvents?.abort();viewerEvents=null;viewer?.destroy();viewer=null;current=null;$('[data-clothed-stage]').replaceChildren();$('[data-clothed-review]').hidden=true;$('[data-clothed-receipt]').textContent='';}
  function cancel(){epoch++;terminate();clearView();lock(false);}
  function controls(){pose=Object.create(null);$('[data-clothed-base]').checked=false;$('[data-clothed-amount]').value='1';$('[data-clothed-amount-value]').textContent='100%';$('[data-clothed-color]').value='correspondence';for(const input of panel.querySelectorAll('[data-clothed-angle]'))input.value='0';}
  function clear(){cancel();controls();$('[data-clothed-template]').value='';$('[data-clothed-surface]').value='';message('Review cleared. Choose an example or your own files.');}
  function startWorker(){
    if(typeof Worker!=='function')throw Error('This browser cannot run the local template worker. Open the review in a browser with Web Worker support.');
    worker=new Worker(new URL('./clothed-template-worker.mjs',import.meta.url),{type:'module'});
    worker.onmessage=({data})=>{const p=pending.get(data.id);if(!p)return;pending.delete(data.id);clearTimeout(p.timer);data.ok?p.resolve(data):p.reject(Error(data.error));};
    worker.onerror=()=>{for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error('The template worker could not finish. Try a smaller asset.'));}pending.clear();};
  }
  function request(operation,extra={},transfer=[]) {
    const id=++requestId;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{pending.delete(id);reject(Error('Template review exceeded its time limit. Try a smaller asset.'));terminate();},90000);
      pending.set(id,{resolve,reject,timer});
      worker.postMessage({id,operation,...extra},transfer);
    });
  }
  function settings(){return {amount:Number($('[data-clothed-amount]').value),colorMode:$('[data-clothed-color]').value,pose:structuredClone(pose),showBase:$('[data-clothed-base]').checked};}
  function turn(direction){
    if(!viewer)return;const view=viewer.getView(),angle=direction==='left'?-.3:.3;
    const dx=view.eye[0]-view.target[0],dz=view.eye[2]-view.target[2];
    viewer.setView({...view,eye:[view.target[0]+dx*Math.cos(angle)+dz*Math.sin(angle),view.eye[1],view.target[2]-dx*Math.sin(angle)+dz*Math.cos(angle)]});
  }
  function showMetrics(stats) {
    const definitions=[['Vertices',current.info.vertexCount],['Triangles',current.info.faceCount]];
    // Named geometry statistics are also retained verbatim in the downloadable review.
    for(const [label,key,unit] of [['Largest offset','maxOffsetMetres',' m'],['95th percentile offset','p95OffsetMetres',' m']]) {
      if(Number.isFinite(stats?.[key]))definitions.push([label,stats[key].toPrecision(4)+unit]);
    }
    const cards=definitions.map(([label,value])=>{const d=document.createElement('div'),name=document.createElement('span'),number=document.createElement('strong');name.textContent=label;number.textContent=String(value);d.append(name,number);return d;});
    $('[data-clothed-metrics]').replaceChildren(...cards);
  }
  async function present(result,token,{initial=false}={}) {
    if(token!==epoch||disposed)return;
    $('[data-clothed-review]').hidden=false;
    if(!viewer){
      const created=await createMeshViewer($('[data-clothed-stage]'),text=>message(text,true));
      if(token!==epoch||disposed){created.destroy();return;}
      viewer=created;const c=viewer.getCanvas();viewerEvents=new AbortController();
      c?.setAttribute('aria-describedby','clothed-viewer-help');c?.setAttribute('aria-label','Clothed template mesh. Left and right arrow keys turn the view; zero resets.');
      c?.addEventListener('keydown',event=>{if(event.key==='ArrowLeft'||event.key==='ArrowRight'){event.preventDefault();turn(event.key==='ArrowLeft'?'left':'right');}},{signal:viewerEvents.signal});
    }
    const activeViewer=viewer,previousView=initial?null:viewer.getView();
    await activeViewer.setFile(new File([result.glb],'template-review.glb',{type:'model/gltf-binary'}));
    if(token!==epoch||disposed||activeViewer!==viewer)return;
    if(previousView)viewer.setView(previousView);
    current=result;
    if(initial){
      const options=result.info.bones.map(id=>{const option=document.createElement('option');option.value=id;option.textContent=id;return option;});
      $('[data-clothed-bone]').replaceChildren(...options);$('[data-clothed-pose]').hidden=!options.length;
      if(result.info.bones.includes('upper-body'))$('[data-clothed-bone]').value='upper-body';
      $('[data-clothed-color] option[value=labels]').disabled=!result.info.hasLabels;
    }
    const t=result.info.template;
    $('[data-clothed-identity]').textContent=`${t.id} · revision ${t.revision} · ${result.info.vertexCount.toLocaleString()} points with preserved identities · offsets relative to the supplied ${t.restBasis} rest template.`;
    $('[data-clothed-hashes]').textContent=`Template SHA-256: ${result.info.templateSha256}\nSurface SHA-256: ${result.info.surfaceSha256}\nOrdered topology SHA-256: ${result.info.topologySha256}. File consistency checked; model origin and physical dimensions remain unverified.`;
    $('[data-clothed-receipt]').textContent=JSON.stringify(result.receipt,null,2);
    $('[data-clothed-amount-value]').textContent=Math.round(settings().amount*100)+'%';
    $('[data-clothed-legend]').textContent={correspondence:'Corresponding points keep their original colours as the clothing amount or pose changes.',offset:'Colour shows the magnitude of each clothing offset. Declared metres are not independently calibrated.',labels:'Colours identify the labels supplied with this surface. They are not automatic semantic recognition.'}[$('[data-clothed-color]').value];
    showMetrics(result.stats);
    const flagged=result.stats?.normalFlipFaces||result.stats?.collapsedFaces||result.stats?.posedCollapsedFaces||0;
    $('[data-clothed-warning]').textContent=result.stats?.collapsedFaces||result.stats?.posedCollapsedFaces?'This shape or pose collapses one or more triangles. Reduce the clothing amount or change the pose before exporting.':flagged?'Geometry changes reverse one or more face normals. Review the shape and the measurements below. These checks do not detect every self-intersection.':'Review both sides and try a pose. Geometry checks do not detect every self-intersection or validate a garment fit.';
    message(`${initial?'Template and clothing opened':'Review updated'} locally. Source hashes and point order match.`);
  }
  async function opening(operation) {
    if(busy)return;cancel();controls();const token=epoch;lock(true);message('Checking the template and surface on this device…');
    try {
      startWorker();
      let extra={},transfer=[];
      if(operation==='open') {
        const a=$('[data-clothed-template]').files[0],b=$('[data-clothed-surface]').files[0];
        if(!a||!b)throw Error('Choose both the canonical template and its matching clothing offsets.');
        if(!a.size||a.size>MAX_TEMPLATE_BYTES||!b.size||b.size>MAX_SURFACE_BYTES)throw Error('Use a template up to 32 MiB and offsets up to 64 MiB.');
        const [templateBytes,surfaceBytes]=await Promise.all([a.arrayBuffer(),b.arrayBuffer()]);
        if(token!==epoch||disposed)return;
        extra={sources:{templateBytes,surfaceBytes}};transfer=[templateBytes,surfaceBytes];
      }
      const result=await request(operation,extra,transfer);await present(result,token,{initial:true});
    } catch(error){if(token===epoch&&!disposed&&error.name!=='AbortError'){clearView();terminate();message(error.message,true);}}
    finally{if(token===epoch&&!disposed)lock(false);}
  }
  async function update() {
    if(busy||!current)return;const token=++epoch;lock(true);message('Updating the surface and geometry checks…');
    try {await present(await request('review',{settings:settings()}),token);}
    catch(error){if(token===epoch&&!disposed&&error.name!=='AbortError'){clearView();terminate();message(error.message,true);}}
    finally{if(token===epoch&&!disposed)lock(false);}
  }
  on('[data-clothed-example]','click',()=>void opening('example'));
  on('[data-clothed-open]','click',()=>void opening('open'));
  on('[data-clothed-clear]','click',clear);
  for(const selector of ['[data-clothed-template]','[data-clothed-surface]'])on(selector,'change',()=>{cancel();message('Files changed. Open the pair to check their identities and review the new surface.');});
  for(const selector of ['[data-clothed-amount]','[data-clothed-color]','[data-clothed-base]'])on(selector,'change',()=>void update());
  on('[data-clothed-amount]','input',()=>{$('[data-clothed-amount-value]').textContent=Math.round(Number($('[data-clothed-amount]').value)*100)+'%';});
  on('[data-clothed-bone]','change',()=>{const angles=pose[$('[data-clothed-bone]').value]||[0,0,0];['x','y','z'].forEach((axis,i)=>{$(`[data-clothed-angle=${axis}]`).value=angles[i];});});
  for(const [i,axis] of ['x','y','z'].entries())on(`[data-clothed-angle=${axis}]`,'change',e=>{
    const value=Number(e.target.value);if(!Number.isFinite(value)||Math.abs(value)>180){e.target.value=(pose[$('[data-clothed-bone]').value]||[0,0,0])[i];message('Use a rotation from −180 to 180 degrees.',true);return;}
    const id=$('[data-clothed-bone]').value;pose[id]??=[0,0,0];pose[id][i]=value;void update();
  });
  on('[data-clothed-reset-pose]','click',()=>{pose=Object.create(null);for(const input of panel.querySelectorAll('[data-clothed-angle]'))input.value='0';void update();});
  for(const direction of ['left','right'])on(`[data-clothed-turn=${direction}]`,'click',()=>turn(direction));
  on('[data-clothed-reset-view]','click',()=>viewer?.reset());
  on('[data-clothed-download]','click',async()=>{
    if(busy||!current)return;const token=epoch;lock(true);message('Preparing the original files, reviewed meshes and report…');
    try{const {blob}=await request('bundle');if(token!==epoch||disposed)return;download(blob,'clothed-template-review.zip');message('Review bundle saved. It includes the original template, offsets, reviewed meshes and file hashes.');}
    catch(error){if(token===epoch&&!disposed&&error.name!=='AbortError'){clearView();terminate();message(error.message,true);}}
    finally{if(token===epoch&&!disposed)lock(false);}
  });
  signal.addEventListener('abort',()=>{disposed=true;cancel();},{once:true});
  return {clear,suspend(){if(busy){cancel();message('Pending review cancelled. Open the files again to continue.');}},dispose(){disposed=true;cancel();}};
}
