import {mountReconstructedViews} from './reconstructed-views-ui.mjs';

/** Surface tools for the exact checked GLB currently open in the scene dialog. */
export function createSurfaceReview(stage) {
  const root=document.createElement('section');root.className='scene-evidence-card';root.id='scene-surface-review';root.hidden=true;
  root.innerHTML='<h3>Surface inspection</h3><label>Mesh view<select aria-label="Scene surface mode"><option value="original">Original materials</option><option value="zebra">Zebra stripes</option><option value="normals">Face normals</option><option value="wireframe">Wireframe</option><option value="warm-clay">Warm clay (style preview)</option><option value="cool-clay">Cool clay (style preview)</option><option value="white-clay">White clay (style preview)</option></select></label><button type="button" data-surface-check>Check mesh topology</button><button type="button" data-surface-download disabled>Download surface report</button><p role="status">Visual inspection only. Sharp BIM corners may be intentional. Meshes cannot certify NURBS G2/G3 continuity or physical accuracy.</p>';
  const presentation=document.createElement('details');
  presentation.className='mesh-presentation';
  presentation.innerHTML='<summary>Lighting and section views</summary><label>Preview lighting<select aria-label="Preview lighting"><option value="original">Original lighting</option><option value="daylight">Daylight</option><option value="sunset">Sunset</option><option value="night">Night</option></select></label><label>Section axis<select aria-label="Section axis"><option value="y">Height (dollhouse)</option><option value="x">Left to right</option><option value="z">Front to back</option></select></label><label>Visible extent <input type="range" min="0" max="100" step="1" value="100" aria-label="Section visible extent"> <output>100%</output></label><button type="button" data-presentation-reset>Reset presentation</button><p class="micro">Display only. Baked photo shadows are not removed; unlit materials may not respond to lights. Clay styles replace the display material, not the geometry. Sections hide geometry without editing or capping the source.</p><p data-presentation-status aria-live="polite"></p>';
  root.append(presentation);
  stage.after(root);
  const sensorViews=mountReconstructedViews(root);
  const mode=root.querySelector('select'),check=root.querySelector('[data-surface-check]'),save=root.querySelector('[data-surface-download]'),status=root.querySelector('[role=status]');
  let viewer=null,source=null,report=null;
  const lighting=presentation.querySelector('[aria-label="Preview lighting"]'),axis=presentation.querySelector('[aria-label="Section axis"]'),extent=presentation.querySelector('[aria-label="Section visible extent"]'),value=presentation.querySelector('output'),presentationStatus=presentation.querySelector('[data-presentation-status]');
  const say=text=>{presentationStatus.textContent=text;};
  function resetPresentation(){
    mode.value='original';lighting.value='original';axis.value='y';extent.value='100';value.textContent='100%';
    if(viewer){viewer.section('y',100);viewer.surfaceMode('original');viewer.lighting('original');}
    say('Original presentation restored; source geometry unchanged.');
  }
  mode.onchange=()=>{try{
    if(mode.value==='zebra'&&Number(extent.value)<100){extent.value='100';value.textContent='100%';viewer?.section(axis.value,100);}
    viewer?.surfaceMode(mode.value);
  }catch(error){mode.value='original';viewer?.surfaceMode('original');status.textContent=error.message;}};
  lighting.onchange=()=>{try{viewer?.lighting(lighting.value);say('Lighting preview applied; source geometry unchanged.');}catch(error){say(error.message);}};
  const section=()=>{try{
    if(mode.value==='zebra'&&Number(extent.value)<100){mode.value='original';viewer?.surfaceMode('original');}
    viewer?.section(axis.value,Number(extent.value));value.textContent=extent.value+'%';
    say('Section preview updated; source geometry unchanged.');
  }catch(error){say(error.message);}};
  axis.onchange=section;extent.oninput=section;
  presentation.querySelector('[data-presentation-reset]').onclick=()=>{try{resetPresentation();}catch(error){say(error.message);}};
  check.onclick=()=>{
    report=null;save.disabled=true;
    if(!viewer||!source)return;
    try{
      report={...viewer.surfaceAudit(),source:{...source},sourceGeometryChanged:false};
      const t=report.totals;
      status.textContent=`${t.triangles} triangles; ${t.boundaryEdges} boundary, ${t.nonManifoldEdges} non-manifold and ${t.sharpEdges} sharp edges. Topology checks only. Sharp corners and open boundaries may be intentional; metric accuracy, analytic continuity and collision readiness remain unverified.`;
      save.disabled=false;
    }catch(error){status.textContent=error.message;}
  };
  save.onclick=()=>{
    if(!report)return;
    const url=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)+'\n'],{type:'application/json'})),link=document.createElement('a');
    link.href=url;link.download='surface-inspection.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
  function clear(){sensorViews.setSource(null);if(viewer){try{resetPresentation();}catch{ /* disposed viewer */ }}viewer=null;presentation.open=false;presentationStatus.textContent='';source=null;report=null;root.hidden=true;mode.value='original';save.disabled=true;status.textContent='Visual inspection only. Sharp BIM corners may be intentional. Meshes cannot certify NURBS G2/G3 continuity or physical accuracy.';}
  return {clear,loadSensors:payload=>sensorViews.loadPayload(payload),set(next,identity){clear();viewer=next;source={...identity};sensorViews.setSource(source);root.hidden=false;}};
}
