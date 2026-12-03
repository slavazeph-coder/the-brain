import {loadTemplateSurface,createAuthoredTemplateExample,evaluateSurface,makeReviewReceipt,exportOBJ} from './clothed-template-data.mjs';
import {templateSurfaceGLB} from './clothed-template-glb.mjs';
import {zipParts} from '../walk/walk-zip.mjs';

let asset=null, sources=null, settings={}, generation=0;
const encode=value=>new TextEncoder().encode(JSON.stringify(value,null,2)+'\n');
const sha=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
const mathSettings=()=>({amount:settings.amount??1,colorMode:settings.colorMode??'correspondence',pose:settings.pose??{}});

function display() {
  const value=evaluateSurface(asset,mathSettings()), glb=templateSurfaceGLB(value,{base:settings.showBase===true});
  return {glb,receipt:{...makeReviewReceipt(asset,mathSettings()),displayedBaseTemplate:settings.showBase===true},stats:value.stats,settings:value.settings,
    info:{template:asset.template.template,vertexCount:asset.vertexCount,faceCount:asset.faceCount,
      templateSha256:asset.templateSha256,surfaceSha256:asset.surfaceSha256,topologySha256:asset.topologySha256,
      bones:(asset.template.rig?.bones||[]).map(({id})=>id),hasLabels:Boolean(asset.surface.labels||asset.template.labels)}};
}

async function bundle() {
  const value=evaluateSurface(asset,mathSettings());
  const mesh=templateSurfaceGLB(value), obj=new TextEncoder().encode(exportOBJ(asset,mathSettings()));
  const outputs=[{name:'reviewed-surface.glb',data:new Uint8Array(mesh)},{name:'reviewed-surface.obj',data:obj}];
  const receipt={...makeReviewReceipt(asset,mathSettings()),displayedBaseTemplate:settings.showBase===true,
    exportsDescribe:'displaced surface in the reviewed pose',
    outputs:await Promise.all(outputs.map(async ({name,data})=>({name,bytes:data.byteLength,sha256:await sha(data)})))};
  const entries=[{name:'template.json',data:new Uint8Array(sources.templateBytes)},
    {name:'surface.json',data:new Uint8Array(sources.surfaceBytes)},...outputs,
    {name:'review.json',data:encode(receipt)},
    {name:'README.txt',data:'BrainSNN clothed-template review\n\nOpen template.json and surface.json together in /world/?open=clothed-template.\nThe original source bytes, vertex identities, UVs, labels and optional rig stay in those files.\nreviewed-surface.glb and reviewed-surface.obj are static meshes in the reviewed pose, not an animated rig or cloth simulation.\nReview.json records settings, file hashes and geometry checks. Hashes establish file consistency, not model authenticity, anatomical accuracy, garment fit or physical safety.\n'}];
  if(entries.reduce((n,e)=>n+(e.data.byteLength??e.data.length),0)>192*1024**2)throw Error('Review bundle exceeds 192 MiB.');
  return new Blob(zipParts(entries,{now:Date.UTC(2026,0,1)}),{type:'application/zip'});
}

self.onmessage=async ({data})=>{
  const {id,operation}=data;
  try {
    if(operation==='open'||operation==='example') {
      const token=++generation;asset=null;sources=null;settings={};
      const input=operation==='example'?await createAuthoredTemplateExample():data.sources;
      const next=await loadTemplateSurface(input.templateBytes,input.surfaceBytes);
      if(token!==generation)return;
      asset=next;sources=input;
    } else if(!asset)throw Error('Open a template and matching surface first.');
    if(operation==='review')settings=data.settings;
    if(operation==='bundle') {
      self.postMessage({id,ok:true,blob:await bundle()});return;
    }
    if(!['open','example','review'].includes(operation))throw Error('Unsupported template review operation.');
    const result=display();self.postMessage({id,ok:true,...result},[result.glb]);
  } catch(error) {self.postMessage({id,ok:false,error:error.message||'Template review failed.'});}
};
