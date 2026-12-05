import {objectPalette,readSemanticMasks,maskPixels,readSemanticFile,semanticArchive,semanticReview} from './survey-semantic.mjs';
import {bimHash} from './bim-workbench.mjs';

export function mountSemanticPanel(root,{getContext,onPaint,download,signal}) {
  const el = id=>root.querySelector('#semantic-'+id);
  let data = null, selected = -1, revision = 0, frameRevision=0, filtered=false, imageUrl=null, sampleFrames=null, masks=null;
  function clearPhoto() {
    frameRevision++;
    if (imageUrl) URL.revokeObjectURL(imageUrl);
    imageUrl=null; el('photo').removeAttribute('src'); el('photo-wrap').hidden=true; el('mask').hidden=true; el('mask-toggle-wrap').hidden=true;
    el('photo-file').value=''; el('photo-note').textContent='';
  }
  function clear() {
    revision++; clearPhoto(); data=null; selected=-1; sampleFrames=null; masks=null; el('mask-file').value='';
    el('objects').replaceChildren(); el('credit').hidden=true; el('info').hidden=true; el('loaded').hidden=true; el('file').value='';
    el('state').textContent='Open instance labels for this cloud.'; el('display').value='all'; setFiltered(false);
  }
  function refreshSelection() {
    clearPhoto();
    root.querySelectorAll('[data-object-index]').forEach((b,i)=>b.setAttribute('aria-pressed',String(i===selected)));
    const object=data?.report.instances[selected];
    el('info').hidden=!object;
    if (!object) return;
    el('label').textContent=object.label;
    el('detail').textContent=`${object.pointIndices.length.toLocaleString()} assigned points · ${object.views.length} supporting camera views`;
    el('decision').value=data.statuses.get(object.id) || 'candidate';
    el('frame').replaceChildren(...object.views.map((view,i)=>new Option(`View ${i+1} · ${view.frameId.slice(0,12)}`,String(i))));
    showView();
  }
  function showView() {
    clearPhoto();
    const object=data.report.instances[selected], view=object.views[Number(el('frame').value)];
    el('evidence').textContent=JSON.stringify({instance:object.id,frame:view.frameId,mask:view.maskId,imageSha256:view.imageSha256,
      boundsM:object.bounds,sourceRows:object.pointIndices.slice(0,12)},null,2);
    el('sample-photo').hidden=!sampleFrames?.has(view.frameId);
  }
  async function showPhoto(file,version,view) {
    if (!file || file.size>24*1024**2) throw Error('Camera images must be at most 24 MiB.');
    const bytes=new Uint8Array(await file.arrayBuffer());
    if (await bimHash(bytes)!==view.imageSha256) throw Error('This image differs from the selected camera frame.');
    const jpg=bytes[0]===0xff && bytes[1]===0xd8 && bytes[2]===0xff;
    const png=[137,80,78,71,13,10,26,10].every((v,i)=>v===bytes[i]);
    if (!jpg && !png) throw Error('Use the original JPEG or PNG camera frame.');
    if (version!==frameRevision) return;
    imageUrl=URL.createObjectURL(new Blob([bytes],{type:jpg?'image/jpeg':'image/png'}));
    el('photo').src=imageUrl;
    await el('photo').decode();
    if (version!==frameRevision) return;
    el('photo-wrap').hidden=false;
    el('photo-note').textContent='Original camera frame verified by SHA-256.';
    drawMask();
  }
  function drawMask() {
    const photo=el('photo'), layer=el('mask'), object=data?.report.instances[selected];
    const view=object?.views[Number(el('frame').value)];
    if (!masks || !view || el('photo-wrap').hidden) return;
    const [width,height]=[photo.naturalWidth,photo.naturalHeight];
    const rgba=maskPixels(masks,view,[width,height],objectPalette[selected%objectPalette.length]);
    layer.width=width;layer.height=height;
    const ctx=layer.getContext('2d'), plane=ctx.createImageData(width,height);
    plane.data.set(rgba);ctx.putImageData(plane,0,0);
    layer.hidden=!el('mask-toggle').checked;el('mask-toggle-wrap').hidden=false;
    el('photo-note').textContent='Camera image and source mask verified by SHA-256.';
  }
  async function loadMasks(file) {
    if (!data || !file) return;
    const version=revision, current=data;
    try {
      const next=await readSemanticMasks(file,current.report);
      if (revision!==version || current!==data) return;
      masks=next;drawMask();
    } catch(error){if(revision===version) el('photo-note').textContent=error.message;}
  }
  async function viewPhoto(file,fromSample=false) {
    clearPhoto(); const version=frameRevision;
    const view=data?.report.instances[selected]?.views[Number(el('frame').value)];
    if (!view) return;
    try {
      if (fromSample) {
        const path=sampleFrames?.get(view.frameId);
        if (!path) return;
        const response=await fetch(path,{signal}); if (!response.ok) throw Error('The camera image could not be opened.');
        file=await response.blob();
      }
      await showPhoto(file,version,view);
    } catch(error) {if(version===frameRevision) el('photo-note').textContent=error.message;}
  }
  function choose(index) {
    if (!data || filtered || !Number.isInteger(index) || index<0 || index>=data.report.instances.length) return;
    selected=index; el('display').value='selected'; refreshSelection(); onPaint();
  }
  async function load(file,frames=null,expectedSha256=null) {
    const ctx=getContext(); if (!ctx) return;
    clear(); const version=revision;
    el('state').textContent='Checking source, camera references and original point assignments…'; onPaint();
    try {
      const result=await readSemanticFile(file,ctx.source,ctx.points);
      if(expectedSha256 && result.receiptSha256!==expectedSha256) throw Error('The label file changed after the worker published it.');
      if (revision!==version || getContext()?.source!==ctx.source) return;
      data=result; sampleFrames=frames; el('credit').hidden=!frames;
      const {instances,unassignedCount,maskInput}=data.report;
      selected=instances.length?0:-1;
      for (const [i,object] of instances.entries()) {
        const button=document.createElement('button'); button.type='button'; button.className='secondary';
        button.dataset.objectIndex=String(i); button.style.setProperty('--instance-color',`rgb(${objectPalette[i%objectPalette.length].join(' ')})`);
        button.textContent=object.label; button.title=`${object.label} · ${object.id}`;
        button.addEventListener('click',()=>choose(i),{signal}); el('objects').append(button);
      }
      el('state').textContent=`${instances.length} objects · ${(ctx.points.length-unassignedCount).toLocaleString()} assigned points · ${unassignedCount.toLocaleString()} unassigned`;
      el('producer').textContent='Mask source: '+maskInput.producer;
      el('loaded').hidden=false; refreshSelection(); onPaint();
    } catch(error) {if(version===revision) el('state').textContent=error.message;}
  }
  el('mask-toggle').addEventListener('change',()=>{el('mask').hidden=!el('mask-toggle').checked;},{signal});
  el('mask-file').addEventListener('change',()=>void loadMasks(el('mask-file').files[0]),{signal});
  el('file').addEventListener('change',()=>{const file=el('file').files[0];if(file) void load(file);},{signal});
  el('frame').addEventListener('change',showView,{signal});
  el('photo-file').addEventListener('change',()=>void viewPhoto(el('photo-file').files[0]),{signal});
  el('sample-photo').addEventListener('click',()=>void viewPhoto(null,true),{signal});
  el('display').addEventListener('change',onPaint,{signal});
  el('decision').addEventListener('change',()=>{
    if(!data || selected<0) return;
    data.statuses.set(data.report.instances[selected].id,el('decision').value);
    el('state').textContent=`${data.report.instances[selected].label} · ${el('decision').selectedOptions[0].text}. Export to keep this review.`;
  },{signal});
  el('export').addEventListener('click',()=>{
    if(data) download('semantic-review.zip',semanticArchive(data,getContext().source),'application/zip');
  },{signal});
  function setFiltered(value){if (value && !data) revision++;filtered=value;el('controls').disabled=value;el('filtered').hidden=!value;el('file').disabled=value;}
  clear();
  return {load,loadMasks,clear,choose,setFiltered,hasObjects:()=>Boolean(data?.report.instances.length),sourcePointObject:index=>data?.owners[index]??-1,
    // Keep the geometry and its row order intact. Measurements always read the original points.
    colors() {
      if (!data || filtered || el('display').value==='rgb') return null;
      const mode=el('display').value;
      return (row,index)=>{
        const owner=data.owners[index];
        if (owner>=0 && (mode==='all' || selected===owner)) return objectPalette[owner%objectPalette.length];
        const luminance=.2126*row[3]+.7152*row[4]+.0722*row[5];
        const grey=Math.round(28+.32*luminance);
        return [grey,grey+4,grey+9];
      };
    },
    summary(){return data?semanticReview(data.receiptSha256,getContext().source,data.statuses):null;}
  };
}
