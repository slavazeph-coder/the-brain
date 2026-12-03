import {worldToSpatialSource} from './spatial-review-map.mjs';

const MAX_BYTES=16*1024*1024,DEADLINE=90000;
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const field=(key,label,value,min,max,step='1')=>`<label>${label}<input data-spatial-${key} type="number" value="${value}" min="${min}" max="${max}" step="${step}"></label>`;

export const spatialReviewPanel=`<section id="layer-panel-spatial" role="tabpanel" aria-labelledby="layer-tab-spatial" hidden>
  <header class="spatial-heading"><p class="eyebrow">SITE GEOMETRY REVIEW</p><h3>See what fits. See what is hidden.</h3><p>Review site features, create a buffer, clip or merge polygons, and compare sight lines against supplied building heights.</p></header>
  <div class="layer-toolbar"><button type="button" class="primary" data-spatial-example>Try the intersection example</button><button type="button" data-spatial-world>Use workspace map</button><button type="button" data-spatial-clear>Clear review</button></div>
  <details data-spatial-intake><summary>Open a spatial layer</summary><div class="layer-input-row"><label>Feature collection · GeoJSON / JSON<input data-spatial-file type="file" accept=".geojson,.json,application/geo+json,application/json"></label><label>Coordinates in this file<select data-spatial-coordinates><option value="wgs84">Longitude / latitude · WGS84</option><option value="local-metres">Local X / Y · declared metres</option></select></label></div><button type="button" data-spatial-open>Open layer</button><p class="layer-note">Use unique feature IDs and at most 16 MiB. Heights use <code>baseM</code> and <code>heightM</code> in feature properties. Geographic coordinates need an explicit local projection before metre-based operations. Files stay on this device.</p></details>
  <p data-spatial-status role="status" aria-live="polite">Choose the example, a workspace map, or your own feature collection.</p>
  <button type="button" data-spatial-cancel hidden>Cancel operation</button>
  <section data-spatial-review hidden>
    <p class="layer-note spatial-wrap" data-spatial-source></p><p class="spatial-stale" data-spatial-stale hidden>The workspace map changed. Use workspace map again before continuing this review.</p>
    <div data-spatial-projection hidden><p>This layer uses longitude and latitude. Create a local metre frame for this bounded site before analysis.</p><div class="spatial-number-grid">${field('origin-lon','Origin longitude · optional','',-180,180,'any')}${field('origin-lat','Origin latitude · optional','',-90,90,'any')}</div><button type="button" data-spatial-project>Project this site to local metres</button><p class="layer-note">Leave both origin fields empty to use the site centre. For a dateline crossing, supply an origin near ±180°. Every source coordinate must lie within 5 km of the origin. The original file and chosen projection are retained.</p></div>
    <div class="spatial-layout"><div class="spatial-view"><canvas data-spatial-canvas tabindex="0" aria-label="Top-down spatial review. X increases right; Y increases upward. Use numeric sensor controls for keyboard access."></canvas><div class="spatial-legend"><span class="spatial-original">Original features</span><span class="spatial-result">Operation result</span><span class="spatial-blocked">Modelled obstruction</span><span class="spatial-unknown">Unknown height</span><span class="spatial-unobserved">No modelled hit</span></div><div class="layer-toolbar"><label class="layer-check"><input data-spatial-show-original type="checkbox" checked><span>Show original features</span></label><button type="button" data-spatial-fit>Fit view</button></div><p data-spatial-view-note class="layer-note">A top-down review of the supplied geometry.</p></div>
    <div class="spatial-controls"><h4>Features to review</h4><div class="layer-toolbar"><button type="button" data-spatial-select-all>Select all</button><button type="button" data-spatial-select-none>Clear selection</button></div><div data-spatial-features class="spatial-features" role="group" aria-label="Selected spatial features"></div>
      <label>Operation<select data-spatial-operation><option value="buffer">Buffer selected features</option><option value="select">Select features touching a mask</option><option value="clip">Clip polygons to a mask</option><option value="union">Merge selected polygons</option><option value="visibility">Review visibility</option></select></label>
      <label data-spatial-mask-field hidden>Mask polygon<select data-spatial-mask></select></label>
      <div data-spatial-buffer-fields>${field('distance','Buffer distance · m',2,-1000,1000,'.1')}<p class="layer-note">Positive values expand features; negative values erode polygons. Zero produces no buffer.</p></div>
      <div data-spatial-sensor-fields hidden><h4>Sensor and sight-line settings</h4><div class="spatial-number-grid">${field('east','Sensor X / East · m',0,-10000000,10000000,'any')}${field('north','Sensor Y / North · m',-8,-10000000,10000000,'any')}${field('height','Sensor height · m',1.5,-1000,2000,'.1')}${field('heading','Heading · ° from +Y',0,-360,360,'1')}${field('fov','Horizontal field of view · °',90,1,360,'1')}${field('range','Range · m',30,.1,5000,'any')}${field('target-height','Ray endpoint height · m',1.5,-1000,2000,'.1')}${field('rays','Sampled rays',91,2,256,'1')}</div><p class="layer-note">Heading turns clockwise from +Y. Range and reported distances are horizontal plan distances. Rays interpolate from sensor height to endpoint height in the same local datum. You can also click the plan to place the sensor.</p></div>
      <button type="button" class="primary" data-spatial-run>Run spatial review</button><p class="layer-note" data-spatial-dirty hidden>Settings changed. Run the review again before saving.</p>
    </div></div>
    <div class="spatial-stats" data-spatial-stats aria-label="Spatial review results"></div><p class="layer-note" data-spatial-result-note></p>
    <div class="layer-toolbar"><button type="button" class="primary" data-spatial-download disabled>Save source, result and review</button></div>
    <details><summary>Source, operation and visibility evidence</summary><p data-spatial-hashes class="layer-note spatial-wrap"></p><pre data-spatial-receipt class="spatial-receipt"></pre><div data-spatial-ray-table class="spatial-ray-table"></div></details>
  </section>
  <p class="layer-note">Local CPU geometry review. Visibility uses selected footprint prisms and supplied heights; terrain, missing objects and sparse LiDAR gaps remain unobserved. It does not establish a safe route or physical clearance. <a href="https://github.com/slavazeph-coder/the-brain/blob/main/docs/world-spatial-review.md" target="_blank" rel="noopener">Input format and cuGeo qualification</a></p>
</section>`;

export function mountSpatialReview({root,signal,getWorld=()=>null}){
  const panel=root.querySelector('#layer-panel-spatial'),$=s=>panel.querySelector(s),canvas=$('[data-spatial-canvas]'),ctx=canvas.getContext('2d');
  const on=(s,event,fn)=>$(s).addEventListener(event,fn,{signal});
  let worker=null,reader=null,epoch=0,requestId=0,busy=false,disposed=false,current=null,dirty=true,sourceWorld=null,stale=false,transform=null;
  const pending=new Map();
  const say=(value,error=false)=>{$('[data-spatial-status]').textContent=value;$('[data-spatial-status]').classList.toggle('spatial-error',error);};
  function lock(){
    for(const node of panel.querySelectorAll('button,input,select'))node.disabled=busy&&!node.matches('[data-spatial-cancel],[data-spatial-clear]');
    $('[data-spatial-cancel]').hidden=!busy;
    $('[data-spatial-download]').disabled=busy||dirty||stale||!current?.receipt;
    $('[data-spatial-run]').disabled=busy||stale||!current?.info?.metricReady;
    $('[data-spatial-project]').disabled=busy||stale||!current||current.info.metricReady;
  }
  function terminate(){worker?.terminate();worker=null;void reader?.cancel().catch(()=>{});reader=null;for(const p of pending.values()){clearTimeout(p.timer);p.reject(new DOMException('Spatial review cancelled','AbortError'));}pending.clear();}
  function resetResult(){dirty=true;if(current){current={...current,result:null,receipt:null,visibility:null};}$('[data-spatial-stats]').replaceChildren();$('[data-spatial-receipt]').textContent='';$('[data-spatial-ray-table]').replaceChildren();$('[data-spatial-result-note]').textContent='Run a review to produce a result.';$('[data-spatial-dirty]').hidden=!current;lock();draw();}
  function cancel({clear=true}={}){epoch++;terminate();busy=false;if(clear){current=null;sourceWorld=null;stale=false;dirty=true;$('[data-spatial-review]').hidden=true;$('[data-spatial-stale]').hidden=true;$('[data-spatial-receipt]').textContent='';}lock();draw();}
  function changed(){if(busy){cancel();say('Pending work cancelled after newer settings. Reopen the layer to continue.');return;}resetResult();updateFields();}
  function startWorker(){
    if(typeof Worker!=='function')throw Error('This browser cannot run the local spatial worker.');
    worker=new Worker(new URL('./spatial-review-worker.mjs',import.meta.url),{type:'module'});
    worker.onmessage=({data})=>{const p=pending.get(data.id);if(!p)return;pending.delete(data.id);clearTimeout(p.timer);data.ok?p.resolve(data):p.reject(Error(data.error||'The spatial review failed.'));};
    worker.onerror=()=>{for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error('The spatial worker could not finish. Try a smaller layer.'));}pending.clear();};
  }
  function request(operation,extra={},transfer=[]){
    const id=++requestId;
    return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{pending.delete(id);reject(Error('Spatial review exceeded 90 seconds. Use a smaller site layer.'));terminate();},DEADLINE);pending.set(id,{resolve,reject,timer});try{worker.postMessage({id,operation,...extra},transfer);}catch(error){clearTimeout(timer);pending.delete(id);reject(error);}});
  }
  async function readFile(file,token){
    if(!file||!file.size||file.size>MAX_BYTES)throw Error('Choose a non-empty spatial JSON file up to 16 MiB.');
    const stream=file.stream().getReader();reader=stream;const chunks=[];let total=0;
    try{while(true){const {value,done}=await stream.read();if(token!==epoch||disposed)throw new DOMException('Input changed','AbortError');if(done)break;total+=value.byteLength;if(total>MAX_BYTES||total>file.size)throw Error('The source exceeded its declared file size.');chunks.push(value);}if(total!==file.size)throw Error('The source file was incomplete.');const bytes=new Uint8Array(total);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}return bytes.buffer;}
    finally{if(reader===stream)reader=null;try{await stream.cancel();}catch{}}
  }
  async function opening(kind){
    cancel();$('[data-spatial-origin-lon]').value='';$('[data-spatial-origin-lat]').value='';const token=epoch;busy=true;lock();say('Opening the spatial layer on this device…');
    try{startWorker();let response,mapKey=null;
      if(kind==='example')response=await request('example');
      else{let bytes,name,coordinates;
        if(kind==='world'){const snapshot=await worldToSpatialSource(getWorld());({bytes,name}=snapshot);coordinates='local-metres';mapKey=snapshot.worldKey;}
        else{const file=$('[data-spatial-file]').files[0];bytes=await readFile(file,token);name=file.name;coordinates=$('[data-spatial-coordinates]').value;}
        if(token!==epoch||disposed)return;response=await request('open',{bytes,options:{name,coordinates}},[bytes]);
      }
      if(token!==epoch||disposed)return;sourceWorld=mapKey;present(response,{newLayer:true});refresh();if(stale)return;
      say(kind==='example'?'Authored intersection opened. Choose features and run a spatial review.':'Layer opened. Review the coordinate declaration before analysis.');
    }catch(error){if(token===epoch&&!disposed&&error.name!=='AbortError'){cancel();say(error.message,true);}}
    finally{if(token===epoch&&!disposed){busy=false;lock();}}
  }
  function selection(){return [...panel.querySelectorAll('[data-spatial-feature]:checked')].map(n=>n.value);}
  function number(key){const text=$(`[data-spatial-${key}]`).value;if(!text.trim())throw Error('Complete all numeric settings.');const value=Number(text);if(!Number.isFinite(value))throw Error('Use finite numeric settings.');if(!$(`[data-spatial-${key}]`).checkValidity())throw Error(`Use a value within the allowed range for ${key}.`);return value;}
  function settings(){const operation=$('[data-spatial-operation]').value,selected=selection();if(!selected.length)throw Error('Select at least one feature.');const value={operation,featureIds:selected};if(operation==='buffer'){value.distanceM=number('distance');if(value.distanceM===0)throw Error('Use a non-zero buffer distance.');}if(['select','clip'].includes(operation)){const mask=$('[data-spatial-mask]').value;if(!mask)throw Error('Choose a polygon mask.');value.maskIds=[mask];}if(operation==='visibility')value.sensor={position:[number('east'),number('north'),number('height')],headingDeg:number('heading'),horizontalFovDeg:number('fov'),rangeM:number('range'),targetHeightM:number('target-height'),rayCount:number('rays')};return value;}
  async function operate(operation){
    refresh();if(busy||!current||stale)return;let extra;try{extra=operation==='analyse'?{settings:settings()}:{};if(operation==='project'){const lon=$('[data-spatial-origin-lon]').value,lat=$('[data-spatial-origin-lat]').value;if(lon||lat){if(!lon||!lat)throw Error('Supply both origin coordinates, or leave both empty.');extra.options={origin:[number('origin-lon'),number('origin-lat')]};}}}catch(error){say(error.message,true);return;}const token=++epoch;
    try{resetResult();busy=true;lock();say(operation==='project'?'Projecting this bounded site into a local metre frame…':'Computing the selected geometry review…');const response=await request(operation,extra);if(token!==epoch||disposed)return;
      refresh();if(stale)return;present(response,{newLayer:operation==='project'});say(operation==='project'?'Projection ready. The original geographic source is retained.':'Spatial review complete. Inspect the result and save its source evidence.');}
    catch(error){if(token===epoch&&!disposed&&error.name!=='AbortError'){cancel();say(error.message,true);}}
    finally{if(token===epoch&&!disposed){busy=false;lock();}}
  }
  function updateFields(){const op=$('[data-spatial-operation]').value;$('[data-spatial-mask-field]').hidden=!['select','clip'].includes(op);$('[data-spatial-buffer-fields]').hidden=op!=='buffer';$('[data-spatial-sensor-fields]').hidden=op!=='visibility';draw();}
  function present(response,{newLayer=false}={}){
    current=response;dirty=!response.receipt?.result;stale=false;$('[data-spatial-stale]').hidden=true;$('[data-spatial-review]').hidden=false;$('[data-spatial-projection]').hidden=response.info.metricReady;
    const i=response.info;$('[data-spatial-source]').textContent=`${i.name} · ${i.featureCount.toLocaleString()} features · ${i.metricReady?'local metre frame; supplied scale':'longitude / latitude; metre operations need projection'} · source ${i.sourceSha256.slice(0,12)}`;
    $('[data-spatial-hashes]').textContent=`Exact source SHA-256: ${i.sourceSha256} · ${i.sourceBytes.toLocaleString()} bytes${i.projection?` · projection origin ${i.projection.origin.join(', ')}`:''}`;
    if(newLayer){
      $('[data-spatial-show-original]').checked=true;
      $('[data-spatial-features]').innerHTML=i.features.map(f=>`<label class="spatial-feature"><input type="checkbox" data-spatial-feature value="${esc(f.id)}" ${/Polygon$/.test(f.type)&&response.layer.features.find(v=>v.id===f.id)?.properties?.role!=='mask'?'checked':''}><span><strong>${esc(f.name)}</strong><small>${esc(f.type)} · ${f.heightM===null||f.baseM===null?'height unknown':`${Number(f.baseM).toFixed(1)}–${Number(f.baseM+f.heightM).toFixed(1)} m`}</small></span></label>`).join('');
      $('[data-spatial-mask]').innerHTML=i.features.filter(f=>/Polygon$/.test(f.type)).map(f=>`<option value="${esc(f.id)}">${esc(f.name)}</option>`).join('');const mask=response.layer.features.find(f=>f.properties?.role==='mask');if(mask)$('[data-spatial-mask]').value=mask.id;
      const [minX,minY,maxX,maxY]=i.bounds;$('[data-spatial-east]').value=Number(((minX+maxX)/2).toFixed(3));$('[data-spatial-north]').value=Number((minY+(maxY-minY)*.12).toFixed(3));
      if(response.receipt?.result&&response.settings?.operation){$('[data-spatial-operation]').value=response.settings.operation;const selected=new Set(response.settings.featureIds);for(const box of panel.querySelectorAll('[data-spatial-feature]'))box.checked=selected.has(box.value);}
      if(response.settings?.sensor){const s=response.settings.sensor;['east','north','height'].forEach((k,n)=>{$(`[data-spatial-${k}]`).value=s.position[n];});for(const [key,value] of [['heading',s.headingDeg],['fov',s.horizontalFovDeg],['range',s.rangeM],['target-height',s.targetHeightM],['rays',s.rayCount]])$(`[data-spatial-${key}]`).value=value;}
    }
    const stats=response.stats||{},cards=[['Features',i.featureCount],['Result features',stats.resultFeatureCount??0],['Known heights',stats.knownHeightCount??0],['Unknown heights',stats.unknownHeightCount??0]];
    if(Number.isFinite(stats.resultAreaM2))cards.push(['Result area',`${stats.resultAreaM2.toFixed(2)} m²`]);if(Number.isFinite(stats.resultLengthM))cards.push(['Plan length',`${stats.resultLengthM.toFixed(2)} m`]);
    if(stats.rayCounts)for(const [key,label] of [['blocked','Modelled hits'],['unknown','Unknown-height rays'],['unobserved','No modelled hit']])cards.push([label,stats.rayCounts[key]??0]);
    $('[data-spatial-stats]').innerHTML=cards.map(([label,value])=>`<span><strong>${esc(value)}</strong>${esc(label)}</span>`).join('');
    $('[data-spatial-receipt]').textContent=response.receipt?JSON.stringify(response.receipt,null,2):'';$('[data-spatial-dirty]').hidden=!dirty;
    $('[data-spatial-result-note]').textContent=response.visibility?'Sampled rays check only selected footprint prisms. A ray with no modelled hit remains unobserved; missing geometry, terrain and sparse scan gaps are not clearance evidence.':response.receipt?.result?'Areas sum the result features; overlaps are counted unless you choose Merge selected polygons. Review boundaries and supplied scale before using quantities.':'Choose features and run an operation to create a result.';
    $('[data-spatial-view-note]').textContent=response.info.metricReady?'Plan axes: X right, Y up. Heights share the supplied local vertical datum.':'Geographic preview: longitude right, latitude up. Project to a local metre frame before analysis.';
    const rays=response.visibility?.rays||[];$('[data-spatial-ray-table]').innerHTML=rays.length?`<table><caption>Sampled sight lines · first ${Math.min(rays.length,100)} of ${rays.length}</caption><thead><tr><th>Heading</th><th>Result</th><th>Plan distance</th><th>Feature</th></tr></thead><tbody>${rays.slice(0,100).map(r=>`<tr><td>${r.bearingDeg.toFixed(1)}°</td><td>${esc(r.status==='unobserved'?'No modelled hit':r.status)}</td><td>${r.distanceM.toFixed(2)} m</td><td>${esc(r.blockerId||r.unknownId||'—')}</td></tr>`).join('')}</tbody></table>`:'';
    lock();updateFields();draw();
  }
  function coordinates(geometry,callback){if(!geometry)return;const visit=x=>{if(Array.isArray(x)&&typeof x[0]==='number'){callback(x);return;}if(Array.isArray(x))x.forEach(visit);};visit(geometry.coordinates);}
  function draw(){
    if(!ctx||disposed)return;const size=canvas.getBoundingClientRect(),w=Math.max(240,size.width||600),h=Math.max(240,size.height||400),ratio=Math.min(devicePixelRatio||1,2);canvas.width=Math.round(w*ratio);canvas.height=Math.round(h*ratio);ctx.setTransform(ratio,0,0,ratio,0,0);ctx.fillStyle='#071019';ctx.fillRect(0,0,w,h);transform=null;if(!current)return;
    const values=[];for(const f of [...(current.layer?.features||[]),...(current.result?.features||[])])coordinates(f.geometry,p=>values.push(p));const sensor=current.visibility?.sensor;if(sensor){values.push(sensor.position,...current.visibility.rays.map(r=>r.end));}if(!values.length)return;
    let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity;for(const p of values){minX=Math.min(minX,p[0]);maxX=Math.max(maxX,p[0]);minY=Math.min(minY,p[1]);maxY=Math.max(maxY,p[1]);}const dx=Math.max(maxX-minX,1e-5),dy=Math.max(maxY-minY,1e-5),scale=Math.min((w-50)/dx,(h-50)/dy),cx=(minX+maxX)/2,cy=(minY+maxY)/2;
    transform={x:p=>w/2+(p[0]-cx)*scale,y:p=>h/2-(p[1]-cy)*scale,world:(x,y)=>[cx+(x-w/2)/scale,cy-(y-h/2)/scale]};
    const path=ring=>{ring.forEach((p,n)=>{const x=transform.x(p),y=transform.y(p);n?ctx.lineTo(x,y):ctx.moveTo(x,y);});};
    function geometry(g,color,fill,width=1.5){ctx.strokeStyle=color;ctx.fillStyle=fill;ctx.lineWidth=width;if(g.type==='Point'||g.type==='MultiPoint'){for(const p of g.type==='Point'?[g.coordinates]:g.coordinates){ctx.beginPath();ctx.arc(transform.x(p),transform.y(p),3,0,Math.PI*2);ctx.fillStyle=color;ctx.fill();}return;}const polygons=g.type==='Polygon'?[g.coordinates]:g.type==='MultiPolygon'?g.coordinates:null;if(polygons){for(const rings of polygons){ctx.beginPath();for(const ring of rings){path(ring);ctx.closePath();}ctx.fill('evenodd');ctx.stroke();}return;}const lines=g.type==='LineString'?[g.coordinates]:g.type==='MultiLineString'?g.coordinates:[];for(const line of lines){ctx.beginPath();path(line);ctx.stroke();}}
    const selected=new Set(selection());if($('[data-spatial-show-original]').checked)for(const f of current.layer.features){geometry(f.geometry,selected.has(f.id)?'#a4bfd4':'#53677b',selected.has(f.id)?'#334a6050':'#1c2c3b35');}
    for(const f of current.result?.features||[])geometry(f.geometry,'#68eaff','#68eaff25',2);
    if(sensor){for(const r of current.visibility.rays){ctx.strokeStyle=r.status==='blocked'?'#f39a85':r.status==='unknown'?'#f4c56a':'#73919a';ctx.globalAlpha=.6;ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(transform.x(sensor.position),transform.y(sensor.position));ctx.lineTo(transform.x(r.end),transform.y(r.end));ctx.stroke();}ctx.globalAlpha=1;ctx.fillStyle='#c4b2ff';ctx.beginPath();ctx.arc(transform.x(sensor.position),transform.y(sensor.position),5,0,Math.PI*2);ctx.fill();}
    ctx.fillStyle='#9ab0c1';ctx.font='12px system-ui';ctx.fillText(`X →  Y ↑  · ${current.info.metricReady?'metres':'degrees'}`,12,h-10);
  }
  function refresh(){if(sourceWorld&&current){const changedMap=JSON.stringify(getWorld())!==sourceWorld;if(changedMap&&!stale){stale=true;$('[data-spatial-stale]').hidden=false;epoch++;terminate();busy=false;dirty=true;lock();say('The source map changed. Reload it before continuing or saving this review.',true);}}}
  on('[data-spatial-example]','click',()=>void opening('example'));on('[data-spatial-world]','click',()=>void opening('world'));on('[data-spatial-open]','click',()=>void opening('file'));
  on('[data-spatial-clear]','click',()=>{cancel();$('[data-spatial-file]').value='';say('Review cleared. Choose a source to begin.');});on('[data-spatial-cancel]','click',()=>{cancel();say('Operation cancelled. Reopen the layer to continue.');});
  for(const selector of ['[data-spatial-file]','[data-spatial-coordinates]'])on(selector,'change',()=>{cancel();say('Input changed. Open the layer to bind the new source.');});
  on('[data-spatial-project]','click',()=>void operate('project'));on('[data-spatial-run]','click',()=>void operate('analyse'));
  on('[data-spatial-features]','change',changed);on('[data-spatial-operation]','change',changed);on('[data-spatial-mask]','change',changed);
  for(const input of panel.querySelectorAll('[data-spatial-sensor-fields] input,[data-spatial-buffer-fields] input'))input.addEventListener('input',changed,{signal});
  for(const [selector,value]of[['[data-spatial-select-all]',true],['[data-spatial-select-none]',false]])on(selector,'click',()=>{for(const box of panel.querySelectorAll('[data-spatial-feature]'))box.checked=value;changed();});
  on('[data-spatial-show-original]','change',draw);on('[data-spatial-fit]','click',draw);
  on('[data-spatial-canvas]','click',event=>{if(!transform||!current?.info.metricReady||busy||stale||$('[data-spatial-operation]').value!=='visibility')return;const rect=canvas.getBoundingClientRect(),p=transform.world(event.clientX-rect.left,event.clientY-rect.top);$('[data-spatial-east]').value=p[0].toFixed(3);$('[data-spatial-north]').value=p[1].toFixed(3);changed();});
  on('[data-spatial-download]','click',async()=>{
    refresh();if(busy||dirty||stale||!current?.receipt)return;
    const token=epoch;busy=true;lock();
    try{
      const {blob}=await request('bundle');if(token!==epoch||disposed)return;
      refresh();if(stale)return;
      const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='spatial-review.zip';a.click();setTimeout(()=>URL.revokeObjectURL(url),1500);
      say('Saved the original source, operation result and review evidence.');
    }catch(error){if(token===epoch&&!disposed&&error.name!=='AbortError'){cancel();say(error.message,true);}}
    finally{if(token===epoch&&!disposed){busy=false;lock();}}
  });
  const observer=new ResizeObserver(draw);observer.observe(canvas);signal.addEventListener('abort',()=>{disposed=true;observer.disconnect();cancel();},{once:true});lock();
  return {open(){refresh();draw();},refresh,clear(){cancel();say('Review cleared. Choose a source to begin.');},suspend(){if(busy){cancel();say('Pending work cancelled when you changed tools. Reopen the layer to continue.');}},dispose(){disposed=true;observer.disconnect();cancel();}};
}
