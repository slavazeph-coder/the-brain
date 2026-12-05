import {placeSurveyPlan} from './survey-control.mjs';
import {zipParts} from '../walk/walk-zip.mjs';

export function mountSurveyControl(element, {getContext}) {
  const rows = ['First', 'Second'].map((name,i) => `<fieldset><legend>${name} control</legend><div class="fields">
    <label>Retained row<input data-control-row="${i}" type="number" min="0" step="1"></label>
    <label>Easting (m)<input data-easting="${i}" type="number" step="any"></label>
    <label>Northing (m)<input data-northing="${i}" type="number" step="any"></label></div></fieldset>`).join('');
  element.innerHTML = `<details><summary>Place horizontal plan on a site grid</summary>
    <p>Use two identifiable control marks with known easting and northing in the same metre-based grid. The placement preserves scale and reports the fit at both marks.</p>
    <div class="fields"><label>Site grid or projected CRS name<input data-grid-name maxlength="100" autocomplete="off"></label>
    <label>Endpoint tolerance (m)<input data-tolerance type="number" step="any" min=".000001" max="1" value=".02"></label></div>
    ${rows}<div class="row"><button data-use-picks type="button" class="secondary">Use two picked rows</button>
    <button data-grid-export type="button" class="secondary">Download site-grid plan (.zip)</button></div>
    <p data-grid-status role="status"></p></details>`;
  const find=selector=>element.querySelector(selector);
  const status=find('[data-grid-status]'), fields=[...element.querySelectorAll('input')];
  const lifetime=new AbortController(), options={signal:lifetime.signal};
  let generation=0, lastSource=null, lastSection=null;
  function refresh() {
    const context=getContext();
    const active=context?.section.axis==='y';
    if (!active || context.source!==lastSource || context.section!==lastSection) {
      generation++;status.textContent='';
    }
    // Control marks belong to a cloud. A temporarily invalid section cannot retain active exports.
    if (context && context.source!==lastSource) {
      for(const input of fields) input.value=input.hasAttribute('data-tolerance') ? '.02' : '';
      lastSource=context.source;
    }
    lastSection=context?.section;
    element.hidden=!active;
    find('[data-use-picks]').disabled=!active || context.selectedIndices.length!==2;
  }
  element.addEventListener('input',()=>{generation++;status.textContent='';},options);
  find('[data-use-picks]').addEventListener('click',()=>{
    const context=getContext();
    if (context?.selectedIndices.length!==2) return;
    context.selectedIndices.forEach((row,i)=>{find(`[data-control-row="${i}"]`).value=row;});
    generation++;status.textContent='Selected rows copied. Enter the site coordinates for each control.';
  },options);
  find('[data-grid-export]').addEventListener('click',async()=>{
    const context=getContext(), revision=++generation;
    if(context?.section.axis!=='y') return;
    const {section,canvas,source}=context;
    function current() { return !lifetime.signal.aborted && generation===revision && getContext()?.section===section; }
    try {
      const controls=[0,1].map(i=>{
        const row=find(`[data-control-row="${i}"]`).valueAsNumber;
        return {row,xyz:context.points[row]?.slice(0,3),easting:find(`[data-easting="${i}"]`).valueAsNumber,
          northing:find(`[data-northing="${i}"]`).valueAsNumber};
      });
      const {record,worldFile}=placeSurveyPlan({...section,controls,gridName:find('[data-grid-name]').value,
        toleranceM:find('[data-tolerance]').valueAsNumber});
      const png=await new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(Error('The plan image could not be encoded.')),'image/png'));
      const bytes=new Uint8Array(await png.arrayBuffer());
      const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
      if(!current()) return;
      record.source=source;
      record.controls.forEach(control=>{control.sourceIndex=context.sourceIndices?.[control.retainedRow] ?? control.retainedRow;});
      record.raster={name:'site-plan.png',width:canvas.width,height:canvas.height,sha256:hash};
      record.workerResult=context.workerResult ?? null;
      const zip=new Blob(zipParts([{name:'site-plan.png',data:bytes},{name:'site-plan.pgw',data:worldFile},
        {name:'placement.json',data:JSON.stringify(record,null,2)}]),{type:'application/zip'});
      const url=URL.createObjectURL(zip),link=document.createElement('a');
      link.href=url;link.download='site-grid-plan.zip';element.append(link);link.click();link.remove();
      setTimeout(()=>URL.revokeObjectURL(url),30000);
      status.textContent=`Site-grid plan exported. Largest control residual ${Math.max(...record.residualsM).toFixed(3)} m. Assign the named grid when opening the PNG.`;
    } catch(error) {if(current()) status.textContent=error.message;}
  },options);
  refresh();
  return {refresh,destroy(){generation++;lifetime.abort();}};
}
