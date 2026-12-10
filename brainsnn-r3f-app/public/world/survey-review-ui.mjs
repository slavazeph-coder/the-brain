import {zipParts} from '../walk/walk-zip.mjs';
import {mountSemanticPanel} from './survey-semantic-panel.mjs';
import {mountSurveyControl} from './survey-control-panel.mjs';
import {createVisualViewer} from './visual-viewer.mjs';
import {STRIDE} from './visual-geometry.mjs';
import {mountSurveyDenoise} from './survey-denoise-panel.mjs';
import {mountDimensionalInspection} from './dimensional-inspection-panel.mjs';

const byId = id => document.getElementById(`survey-${id}`);
const say = message => { byId('status').textContent = message; };
const canvas = byId('canvas');
const controller = new AbortController();
const {signal} = controller;
let worker = null, generation = 0, sequence = 0;
const pending = new Map();
let raw = null, source = null, bounds = null, preparation = null, binding = null, offeredFile = null;
let inspectionExampleFiles = null;
let gridControl = null, sourceIndices = null, inspection = null;
let viewer = null, filtered = false, measures = [], section = null, support = null;
let sectionRevision = 0, supportRevision = 0, picksRevision = 0;

function download(name, bytes, type) {
  const url = URL.createObjectURL(new Blob([bytes],{type}));
  const link = document.createElement('a');
  link.href = url; link.download = name; document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url),30000);
}
function listen(id,type,callback) {
  byId(id).addEventListener(type,event => {
    const entry = generation;
    Promise.resolve().then(()=>callback(event)).catch(error => {
      if (generation === entry && error.name !== 'AbortError') say(error.message);
    });
  },{signal});
}
function forgetSection() {
  sectionRevision++; section = null; byId('section-figure').hidden = byId('exports').hidden = true; gridControl?.refresh?.();
}
function forgetSupport() {
  supportRevision++; support = null; byId('support-figure').hidden = byId('support-export').hidden = true;
}
function stopWorker() {
  worker?.terminate(); worker = null;
  for (const {reject} of pending.values()) reject(new DOMException('Source changed','AbortError'));
  pending.clear();
}
function reset() {
  generation++; stopWorker(); raw = source = sourceIndices = bounds = preparation = binding = null;
  inspectionExampleFiles=null;byId('inspection-download').hidden=true;
  filtered = false; measures = []; picksRevision++; byId('indices').value = '';
  byId('measurements').replaceChildren(); byId('review').hidden = true;
  byId('measure').disabled = byId('section').disabled = byId('support').disabled = false;
  forgetSection(); forgetSupport(); viewer?.clear(); denoise.clear(); semantic.clear(); inspection?.clear();
  byId('tap-action').value='object';byId('tap-action-label').hidden=true;
}
function request(action, payload = {}) {
  const id = ++sequence;
  return new Promise((resolve,reject) => {
    pending.set(id,{resolve,reject});
    try {worker.postMessage({id,action,...payload});}
    catch (error) {pending.delete(id); reject(error);}
  });
}
function startWorker() {
  worker = new Worker(new URL('./survey-review-worker.mjs',import.meta.url),{type:'module'});
  worker.onmessage = ({data}) => {
    const task = pending.get(data.id); if (!task) return;
    pending.delete(data.id);
    if (data.error) task.reject(Error(data.error)); else task.resolve(data);
  };
  worker.onerror = () => {reset(); say('The survey worker stopped. Reopen the file to retry.');};
}

function displayCloud(rows) {
  const buffer = new Float32Array(rows.length*STRIDE);
  // Local coordinates keep large survey offsets out of the float32 display. The worker measures original doubles.
  const origin = bounds.min.map((lo,i) => (bounds.max[i]+lo)/2);
  const extent = Math.max(...bounds.min.map((lo,i) => bounds.max[i]-lo),.01);
  const pointSize = Math.max(.0001,extent/450);
  const colorFor = filtered ? null : semantic.colors();
  for (let i=0;i<rows.length;i++) {
    const p = rows[i], offset=i*STRIDE;
    const [r,g,b]=colorFor ? colorFor(p,i) : [p[3],p[4],p[5]];
    buffer.set([p[0]-origin[0],p[1]-origin[1],p[2]-origin[2],pointSize,pointSize,pointSize,r/255,g/255,b/255,1,0,0,0,1],offset);
  }
  try {
    viewer ||= createVisualViewer(canvas);
    viewer.setPoints(buffer,{preserveView:viewer.getBounds()!==null});
    byId('view-hint').textContent = filtered ? 'Filtered preview. Return to the original cloud to pick points.' :
      semantic.hasObjects() && byId('tap-action').value==='object' ? 'Tap a colored point to inspect its object. Drag to orbit or pinch to zoom.' :
      'Tap original points or enter retained row numbers. Drag to orbit, scroll or pinch to zoom.';
  } catch {
    byId('view-hint').textContent = '3D graphics are unavailable on this device. Enter point row numbers or use the section and floor plan tools.';
  }
}
const semantic=mountSemanticPanel(byId('semantic'),{
  getContext:()=>raw && source ? {source,points:raw.points} : null,
  onPaint:()=>{
    byId('tap-action-label').hidden=!semantic.hasObjects();
    if(raw && !filtered) {displayCloud(raw.points);updateMarkers();}
  },
  download,signal
});
const denoise = mountSurveyDenoise(byId('denoise'),{onPreview(candidate) {
  filtered = Boolean(candidate); semantic.setFiltered(filtered); byId('pick-controls').disabled = filtered;
  if (raw) {displayCloud((candidate || raw).points); updateMarkers();}
  inspection?.refresh();
}});
function picking() {
  const text = byId('indices').value.trim();
  if (!text) return [];
  const tokens = text.split(/[\s,]+/);
  if (!tokens.every(token => /^\d+$/.test(token))) throw Error('Use whole nonnegative row numbers separated by commas.');
  return tokens.map(Number);
}
function updateMarkers() {
  let indices=[];
  try {indices=picking().filter(i=>i<raw.points.length);} catch { /* Keep invalid input editable. */ }
  viewer?.setMarkers(filtered ? [] : indices); gridControl?.refresh?.(); inspection?.refresh();
}
function clearPicks() { picksRevision++; byId('indices').value=''; updateMarkers(); }
function initialOffset() {
  if (!bounds) return;
  const axis = 'xyz'.indexOf(byId('axis').value);
  byId('offset').value = Number(((bounds.min[axis]+bounds.max[axis])/2).toFixed(6));
}
function canOpen() {
  const file = offeredFile?.file ?? byId('file').files[0], ply = /\.ply$/i.test(file?.name ?? '');
  byId('ply').hidden = !ply;
  byId('up').disabled = byId('units').disabled = Boolean(offeredFile);
  byId('open').disabled = !file || (ply && (!byId('units').value || !byId('up').value));
}
async function loadFile(file, record = null, semanticFile = null, sampleFrames = null, maskFile = null) {
  reset(); const entry = generation;
  say('Reading the source and binding its ordered points…');
  try {
    startWorker();
    const response = await request('load',{file,up:byId('up').value,metresPerUnit:Number(byId('units').value),binding:record});
    if (entry !== generation) return;
    raw=response.cloud;source=response.source;sourceIndices=response.sourceIndices;bounds=response.bounds;preparation=response.preparation;binding=record;
    byId('name').textContent=file.name;
    const scaleLabel = binding && binding.kind!=='semantic-room' ? (binding.depthBasis==='model-estimated' ? 'Model-estimated fusion in nominal metres' : 'Registered fusion in nominal metres') : {'authored-example':'Authored example','scan-file':'Declared file units','user-measured':'Operator-measured scale'}[source.scaleSource];
    const count=preparation.originalRows>raw.points.length ? `${raw.points.length.toLocaleString()} retained from ${preparation.originalRows.toLocaleString()} rows` : `${raw.points.length.toLocaleString()} retained rows`;
    byId('basis').textContent=`${scaleLabel} · ${count} · metres, Y up.${binding?.depthBasis ? ' Depth basis: '+binding.depthBasis+'.' : ''} Physical accuracy unverified.`;
    byId('source').textContent=JSON.stringify({source,preparation,workerResult:binding},null,2);
    byId('review').hidden=false; byId('pick-controls').disabled=false;
    byId('floor').value=Number(bounds.min[1].toFixed(5)); initialOffset();
    displayCloud(raw.points); denoise.setSource(raw,source.sourceSha256,sourceIndices); inspection?.refresh(); say('Cloud ready for survey review.');
    if(semanticFile) await semantic.load(semanticFile,sampleFrames,record?.semanticSha256);
    if(entry===generation && maskFile) await semantic.loadMasks(maskFile);
  } catch (error) {if (entry === generation) {stopWorker();say(error.message);}}
}
listen('file','change',() => {offeredFile=null;reset();canOpen();say('Confirm this file and its units, then open the cloud.');});
for(const id of ['up','units']) listen(id,'change',()=>{reset();canOpen();say('Open the cloud to apply the updated settings.');});
listen('open','click',()=> loadFile(offeredFile?.file ?? byId('file').files[0],offeredFile?.binding,offeredFile?.semanticFile,null,offeredFile?.maskFile));
listen('example','click',async()=>{
  offeredFile=null;byId('file').value='';reset();canOpen();const entry=generation;say('Opening the authored room…');
  try {
    const res=await fetch('./fixtures/asbuilt-source.cloud.json'); if(!res.ok)throw Error('The authored example could not be read.');
    const blob=await res.blob();if (generation===entry) await loadFile(new File([blob],'authored-room.json',{type:'application/json'}));
  } catch(error){if(entry===generation)say(error.message);}
});
listen('inspection-example','click',async()=>{
  offeredFile=null;byId('file').value='';reset();canOpen();let entry=generation;
  say('Opening authored geometry and its native inspection report…');
  try {
    const names=['cloud.json','reference.json','manifest.json','report.json'];
    const files=await Promise.all(names.map(async name=>{
      const response=await fetch(`./examples/dimensional-inspection/${name}`,{signal});
      if(!response.ok)throw Error('The authored inspection could not be opened.');
      return {name,data:new Uint8Array(await response.arrayBuffer())};
    }));
    if(generation!==entry)return;
    entry++;
    await loadFile(new File([files[0].data],'cloud.json',{type:'application/json'}));
    if(generation!==entry || !source || !raw)return;
    const imported=await inspection.importReport(new File([files[3].data],'report.json',{type:'application/json'}));
    if(generation!==entry || !imported)return;
    inspectionExampleFiles=files;byId('inspection-download').hidden=false;
    say('Authored inspection: two passing dimensions, one deliberate angle failure, and one result without declared uncertainty. These are software examples, not physical measurements.');
  } catch(error) {if(generation===entry && error.name!=='AbortError')say(error.message);}
});
listen('inspection-download','click',()=>{
  if(!inspectionExampleFiles)return;
  const instructions='Authored BrainSNN inspection example; no physical scan or calibrated uncertainty.\nRun from the BrainSNN checkout with dependencies in scripts/requirements-dimensional-inspection.txt:\npython robotics/world_worker/dimensional_inspection.py --manifest /path/to/manifest.json --out /path/to/new-report.json\npython robotics/world_worker/dimensional_inspection.py --replay /path/to/report.json --out /path/to/new-replay.json\nExact replay requires the producer runtime recorded in the report.\n';
  download('brainsnn-authored-inspection.zip',new Blob(zipParts([...inspectionExampleFiles,{name:'README.txt',data:instructions}])),'application/zip');
});
listen('semantic-example','click',async()=>{
  offeredFile=null;byId('file').value='';reset();canOpen();const entry=generation;
  say('Opening the labeled RGB-D capture…');
  const base='./examples/semantic-room/';
  try {
    const [cloud,labels,views,masks]=await Promise.all(['cloud.json','instances.json','views.json','frame-masks.json'].map(async name=>{
      const result=await fetch(base+name,{signal});
      if(!result.ok) throw Error('The RGB-D example could not be opened.');
      return result;
    }));
    const [cloudBlob,labelBlob,index,maskBlob]=await Promise.all([cloud.blob(),labels.blob(),views.json(),masks.blob()]);
    const frames=new Map(index.frames.filter(v=>/^view-[0-9]+\.jpg$/.test(v.file)).map(v=>[v.frameId,base+v.file]));
    if(entry!==generation)return;
    await loadFile(new File([cloudBlob],'TUM-desk.cloud.json'),null,new File([labelBlob],'instances.json'),frames,new File([maskBlob],'frame-masks.json'));
  } catch(error) {if(entry===generation) say(error.message);}
});
listen('tap-action','change',()=>{if(raw && !filtered) {displayCloud(raw.points);updateMarkers();}});
listen('kind','change',()=>{clearPicks();byId('tol-label').hidden=byId('kind').value!=='area';});
listen('indices','input',()=>{picksRevision++;updateMarkers();});listen('tolerance','input',()=>{picksRevision++;});
listen('reset-picks','click',clearPicks);
let down=null;
canvas.addEventListener('pointerdown',e=>{down=e.isPrimary?[e.clientX,e.clientY]:null;},{signal});
canvas.addEventListener('pointercancel',()=>{down=null;},{signal});
canvas.addEventListener('pointerup',e=>{
  const at=down;down=null;if(!at||!viewer||!raw||filtered||Math.hypot(at[0]-e.clientX,at[1]-e.clientY)>5)return;
  const index=viewer.pick(e.clientX,e.clientY);if(index<0){say('No point at this location. Zoom in or enter retained row numbers.');return;}
  if(semantic.hasObjects() && byId('tap-action').value==='object'){
    const objectIndex=semantic.sourcePointObject(index);
    if(objectIndex<0) say(`Row ${index} has no cross-view object assignment.`);
    else {semantic.choose(objectIndex);say(`Inspecting the object supported by original row ${index}.`);}
    return;
  }
  let indices;try{indices=picking();}catch{indices=[];}
  if(indices.includes(index)){say('This point is already selected.');return;}
  const limit=byId('kind').value==='distance'?2:64;
  if(indices.length>=limit){say('Save the measurement or clear the picks first.');return;}
  indices.push(index);byId('indices').value=indices.join(', ');picksRevision++;updateMarkers();say(`Selected row ${index}.`);
},{signal});
listen('measure','click',async()=>{
  if(!raw||filtered)return;if(measures.length>=64)throw Error('Export the review before starting another set of up to 64 measurements.');
  const entry=generation,revision=picksRevision,parameters={kind:byId('kind').value,indices:picking(),planarityToleranceM:byId('tolerance').valueAsNumber};
  byId('measure').disabled=true;
  try {
    const {measurement}=await request('measure',{parameters});
    if(entry!==generation||revision!==picksRevision||filtered)return;
    measures.push(measurement);
    const row=document.createElement('li');row.textContent=measurement.kind==='area'?`${measurement.areaM2.toFixed(4)} m² · perimeter ${measurement.perimeterM.toFixed(3)} m`:`${measurement.distanceM.toFixed(4)} m · 3D distance`;
    row.append(document.createTextNode(` · rows ${measurement.indices.join(', ')}`));byId('measurements').append(row);clearPicks();say('Measurement saved with its source points.');
  } finally {if(entry===generation)byId('measure').disabled=false;}
});

function renderRaster(id,width,height,rgba) {
  const element=byId(id);
  element.width=width; element.height=height;
  const context=element.getContext('2d'), pixels=context.createImageData(width,height);
  pixels.data.set(rgba); context.putImageData(pixels,0,0);
}
function number(id) {return byId(id).valueAsNumber;}
listen('axis','change',()=>{initialOffset();forgetSection();});
for (const id of ['offset','thickness','resolution']) listen(id,'input',forgetSection);
for (const id of ['floor','band','cell']) listen(id,'input',forgetSupport);
listen('section','click',async()=>{
  forgetSection();
  const revision=sectionRevision,entry=generation;
  const parameters={axis:byId('axis').value,offsetM:number('offset'),thicknessM:number('thickness'),resolutionM:number('resolution')};
  byId('section').disabled=true;
  try {
    const {id,width,height,rgba,pointCount,placement,worldFile,wallCandidates,wallCriteria}=await request('section',{parameters});
    if(entry!==generation || revision!==sectionRevision)return;
    renderRaster('section-canvas',width,height,rgba);
    section={id,...parameters,width,height,pointCount,placement,worldFile,wallCandidates,wallCriteria};
    byId('exports').hidden=byId('section-figure').hidden=false;
    const walls=parameters.axis==='y' ? ` · ${wallCandidates.length} wall candidates` : '';
    byId('section-summary').textContent=`${pointCount} retained points · ${width} × ${height} pixels · U ${placement.uAxis}, V ${placement.vAxis}${walls}. DXF coordinates use this local section plane.`;
    gridControl?.refresh?.();
    say(pointCount?'Section ready for CAD export.':'This slice contains no retained points. Adjust its coordinate or thickness.');
  } finally {if(entry===generation)byId('section').disabled=false;}
});

const floorColors=[[41,52,66,255],[243,179,74,255],[58,210,170,255],[170,141,216,255]];
const floorClasses=['unseen','limited','supported','outsideBand'];
listen('support','click',async()=>{
  forgetSupport();
  const revision=supportRevision,entry=generation;
  const parameters={floorYM:number('floor'),bandM:number('band'),resolutionM:number('cell')};
  byId('support').disabled=true;
  try {
    const {width,height,cells,summary,criteria,originUV}=await request('support',{parameters});
    if(entry!==generation || revision!==supportRevision)return;
    const rgba=new Uint8ClampedArray(cells.length*4);
    cells.forEach((code,i)=>rgba.set(floorColors[code],4*i));
    renderRaster('support-canvas',width,height,rgba);
    const r=parameters.resolutionM,[left,bottom]=originUV;
    support={...parameters,width,height,originUV,summary,criteria,classes:floorClasses,colorsRGBA:floorColors,
      worldFile:[r,0,0,-r,left+r/2,bottom+(height-.5)*r].join('\n')+'\n',
      placement:{axis:'y',offsetM:parameters.floorYM,insertionUV:originUV,uAxis:'+X',vAxis:'-Z',widthM:r*width,heightM:r*height,units:'m'}};
    byId('support-summary').textContent=`${summary.totalCells} cells · green: ${summary.supported} with spread floor samples · amber: ${summary.limited} with limited samples · purple: ${summary.outsideBand} with only off-floor samples · slate: ${summary.unseen} unseen. This measures point coverage.`;
    byId('support-export').hidden=byId('support-figure').hidden=false;
    say('Floor support map ready.');
  } finally {if(entry===generation)byId('support').disabled=false;}
});

function reviewRecord() {
  return {schema:'brainsnn.survey-review.v1',source,preparation,workerResult:binding,coordinateFrame:'right-handed-y-up',
    units:'m',metricVerified:false,measurements:measures,section,floorSupport:support,semanticReview:semantic.summary(),dimensionalInspection:inspection?.getReview() ?? null};
}
listen('json','click',()=>download('survey-review.json',JSON.stringify(reviewRecord(),null,2),'application/json'));
listen('dxf','click',async()=>{
  if(!section)return;
  const current=section,rows=measures.slice();
  const {dxf}=await request('dxf',{sectionId:current.id,measurements:rows});
  if(current===section) download('survey-section.dxf',dxf,'application/dxf');
});
async function placedRaster(kind) {
  const floor=kind==='floor-support';
  const selected=floor?support:section;
  if(!selected)return;
  const drawing=byId(floor?'support-canvas':'section-canvas');
  const receipt={schema:'brainsnn.survey-raster.v1',source,preparation,workerResult:binding,metricVerified:false,
    kind,[floor?'floorSupport':'section']:selected,placement:selected.placement,units:'m'};
  const blob=await new Promise(resolve=>drawing.toBlob(resolve,'image/png'));
  if(!blob)throw Error('This browser could not encode the drawing.');
  const bytes=await blob.arrayBuffer();
  if(selected!==(floor?support:section))return;
  const zip=new Blob(zipParts([{name:`${kind}.png`,data:bytes},{name:`${kind}.pgw`,data:selected.worldFile},
    {name:`${kind}.json`,data:JSON.stringify(receipt,null,2)}]));
  download(`${kind}.zip`,zip,'application/zip');
}
listen('png','click',()=>placedRaster('survey-section'));
listen('support-export','click',()=>placedRaster('floor-support'));

gridControl=mountSurveyControl(byId('control'),{getContext(){
    if(!section || !source || !raw)return null;
    let selectedIndices=[];try{selectedIndices=picking();}catch{}
    return {section,source,preparation,workerResult:binding,points:raw.points,sourceIndices,selectedIndices,canvas:byId('section-canvas')};
  }});
inspection=mountDimensionalInspection(byId('dimensional-inspection'),{getContext(){
    if(!source || !raw)return null;
    let selectedIndices=[];try{selectedIndices=picking();}catch{}
    return {source,preparation,points:raw.points,sourceIndices,selectedIndices,filtered};
  },download,signal});
function receiveOffer(){
  if(window.parent===window || window.frameElement?.id!=='studio-workbench-frame')return;
  const offer=window.parent.brainsnnWorkspace?.takeSurveySource?.(window);
  if(!offer)return;
  reset(); offeredFile=offer; byId('file').value='';
  byId('up').value='y';byId('units').value='1';canOpen();
  say(offer.binding?.kind==='semantic-room'?'Registered object labels and their metric cloud are ready. Open the selected cloud to inspect them.':`${offer.file.name} is ready from the registered mesh result. Confirm its Y-up metre frame with Open selected cloud.`);
  byId('open').focus({preventScroll:true});
}
window.addEventListener('brainsnn-survey-offer',receiveOffer,{signal});
window.addEventListener('pagehide',event=>{
  if(event.persisted)return;
  generation++;controller.abort();stopWorker();semantic.clear();denoise.destroy();inspection?.clear();gridControl?.destroy?.();viewer?.destroy();
});
canOpen();receiveOffer();
