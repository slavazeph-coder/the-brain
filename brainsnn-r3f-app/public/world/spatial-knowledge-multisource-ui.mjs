import {buildGraph,answer,verifyAnswer,compileQuestion,querySchema,MAX_BYTES} from './spatial-knowledge-multisource.mjs';
import {readSpace,USE_SPACE_EVENT} from './space.mjs';
const $=id=>document.getElementById('multi-'+id),encoder=new TextEncoder();
const schema=querySchema();
let inputs=[],graph=null,last=null,epoch=0,verifyEpoch=0,loading=false;
const examples={
 'massing-form':['How many forms are taller than 20 m?','Coverage of roof type','Coverage of accessible entrance','Coverage of height','Inventory'],
 'room':['Inventory'],
 'map-object':['List unknown regions','List no-go regions','Coverage of accessible entrance','Inventory'],
 'building':['How many buildings are taller than 20 m?','Coverage of building function','Coverage of roof type','Coverage of year built','Inventory'],
 'building-part':['How many building parts are taller than 20 m?','Coverage of height','Inventory']
};
function option(select,value,label){const o=document.createElement('option');o.value=value;o.textContent=label;select.append(o);}
function scope(){return graph?.sources.find(s=>s.id===$('scope').value);}
function clearAnswer(){
  epoch++;verifyEpoch++;last=null;$('receipt').disabled=true;$('summary').textContent='No answer for this selection.';$('rows').replaceChildren();$('detail').hidden=true;$('detail').textContent='';$('map').setAttribute('hidden','');$('map-note').textContent='';$('verify-status').textContent='';$('query-status').textContent='';
}
function setBusy(v){
  loading=v;
  for(const id of ['toronto','world','citygml'])$(id).disabled=v;
  for(const id of ['scope','kind','preset','question','ask','run','query','verify'])$(id).disabled=v||!graph;
  $('graph').disabled=v||!graph;
}
function chooseKind(){
  clearAnswer();
  const kind=$('kind').value;$('preset').replaceChildren();
  for(const q of examples[kind]??['Inventory'])option($('preset'),q,q);
  $('question').value=$('preset').value;
  try{$('query').value=JSON.stringify(compileQuestion(scope().id,kind,$('question').value),null,2);}catch{$('query').value='';}
}
function chooseScope(){
  const src=scope();if(!src)return;
  $('source-details').textContent=src.label+' · '+src.trust+' · '+src.coordinateFrame+' · SHA-256 '+src.sourceSha256+(src.attribution?' · '+src.attribution:'');
  $('limitations').textContent=src.limitations.join(' ');
  $('kind').replaceChildren();
  for(const k of schema.kindsByFormat[src.format])option($('kind'),k,k);
  chooseKind();
}
async function replaceSource(input){
  const next=inputs.filter(i=>i.format!==input.format).concat(input);
  const built=await buildGraph(next);
  inputs=next;graph=built;
  $('scope').replaceChildren();
  for(const s of graph.sources)option($('scope'),s.id,s.label);
  $('scope').value=graph.sources.find(s=>s.format===input.format).id;
  chooseScope();
  $('source-status').textContent=graph.nodes.length+' source-scoped records across '+graph.sources.length+' source(s). No implicit cross-source joins.';
}
async function readFixed(path){
  const response=await fetch(path,{credentials:'same-origin'});
  if(!response.ok)throw Error('Bundled source unavailable: '+response.status);
  const bytes=new Uint8Array(await response.arrayBuffer());
  if(bytes.length>MAX_BYTES)throw Error('Source exceeds byte budget.');
  return bytes;
}
async function withSource(fn){
  if(loading)return;setBusy(true);clearAnswer();$('source-status').textContent='Building source-scoped graph…';
  try{await fn();}catch(e){$('source-status').textContent='Source refused: '+e.message;}
  finally{setBusy(false);}
}
const toronto=()=>withSource(async()=>{
  const [bytes,provenanceBytes]=await Promise.all([readFixed('./street/assets/reference/municipal-massing-2025.geojson'),readFixed('./street/assets/reference/municipal-source-provenance.json')]);
  await replaceSource({format:'toronto-massing',bytes,provenanceBytes});
});
function embedded(){try{return parent!==window&&parent.document.getElementById('studio-workbench-frame')?.contentWindow===window;}catch{return false;}}
const useWorld=()=>withSource(async()=>{
  const space=readSpace();
  if(!space?.world||(embedded()&&!space.live))throw Error('The active Workspace map is not ready. Open a map and retry.');
  await replaceSource({format:'world-map',bytes:encoder.encode(JSON.stringify(space.world))});
});
$('toronto').onclick=toronto;$('world').onclick=useWorld;
document.addEventListener(USE_SPACE_EVENT,useWorld);
$('citygml').onchange=()=>{
  const f=$('citygml').files[0];if(!f)return;
  void withSource(async()=>{if(f.size>MAX_BYTES)throw Error('CityGML exceeds 16 MiB.');await replaceSource({format:'citygml-metadata',bytes:new Uint8Array(await f.arrayBuffer())});});
};
$('scope').onchange=chooseScope;$('kind').onchange=chooseKind;
$('preset').onchange=()=>{$('question').value=$('preset').value;clearAnswer();};
$('question').oninput=clearAnswer;$('query').oninput=clearAnswer;
function download(name,value){
  const url=URL.createObjectURL(new Blob([JSON.stringify(value,null,2)+'\n'],{type:'application/json'}));
  const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),60000);
}
$('schema').onclick=()=>download('spatial-query-schema.json',schema);
$('graph').onclick=()=>{if(graph)download('spatial-graph.json',graph);};
$('receipt').onclick=()=>{if(last)download('spatial-answer.json',last);};
function draw(result){
  const svg=$('map');svg.replaceChildren();svg.setAttribute('hidden','');$('map-note').textContent='';
  const src=result.source,all=graph.nodes.filter(n=>n.scope===src.id);
  let shapes=[];
  if(src.format==='toronto-massing'){
    shapes=all.filter(n=>n.bbox).map(n=>({n,b:[n.bbox[0],-n.bbox[3],n.bbox[2],-n.bbox[1]]}));
    $('map-note').textContent='Reference footprint envelopes (longitude/latitude), not a survey or exact polygons. Highlighted: returned rows only.';
  }else if(src.format==='world-map'){
    const room=all.find(n=>n.kind==='room');
    if(room)shapes.push({n:room,b:[0,0,room.facts.envelopeWidthM.value,room.facts.envelopeDepthM.value]});
    for(const n of all.filter(n=>n.kind==='map-object')){
      const f=n.facts,x=f.xM.value,z=f.zM.value;
      shapes.push({n,b:[x,z,x+f.envelopeWidthM.value,z+f.envelopeDepthM.value]});
    }
    $('map-note').textContent='Local map envelopes in metres; no geographic registration or physical clearance claim.';
  }
  if(!shapes.length)return;
  const bounds=shapes.reduce((a,s)=>[Math.min(a[0],s.b[0]),Math.min(a[1],s.b[1]),Math.max(a[2],s.b[2]),Math.max(a[3],s.b[3])],[Infinity,Infinity,-Infinity,-Infinity]);
  const scale=Math.min(560/Math.max(bounds[2]-bounds[0],1e-9),320/Math.max(bounds[3]-bounds[1],1e-9));
  const hits=new Set(result.rows.map(n=>n.id)),unknown=new Set((result.unknownRows??[]).map(n=>n.id));
  for(const {n,b} of shapes){
    const rect=document.createElementNS('http://www.w3.org/2000/svg','rect');
    const attrs={x:20+(b[0]-bounds[0])*scale,y:20+(b[1]-bounds[1])*scale,width:Math.max(.6,(b[2]-b[0])*scale),height:Math.max(.6,(b[3]-b[1])*scale),
      fill:n.kind==='room'?'none':hits.has(n.id)?'#50aeb5':unknown.has(n.id)?'#8b633d':'#344553',stroke:n.kind==='room'?'#9baeba':'#8ba2ae','stroke-width':.7};
    for(const [k,v] of Object.entries(attrs))rect.setAttribute(k,String(v));
    if(['unknown','no-go'].includes(n.facts.mapKind?.value))rect.setAttribute('stroke-dasharray','4 3');
    const title=document.createElementNS('http://www.w3.org/2000/svg','title');title.textContent=n.name;rect.append(title);svg.append(rect);
  }
  svg.removeAttribute('hidden');
}
function render(receipt){
  last=receipt;const r=receipt.result;
  $('summary').textContent=r.matched!==undefined? r.matched+' matched / provided · '+r.nonMatched+' nonmatching · '+r.unknown+' unknown · '+r.total+' total '+r.kind+' records. '+r.interpretation : r.total!==undefined?r.total+' records. '+JSON.stringify(r.counts):r.relationshipCount+' source-scoped relationships.';
  if(r.truncated)$('summary').textContent+=' Showing bounded result rows; counts cover the full selected scope.';
  $('rows').replaceChildren();
  for(const [group,list] of [['Result',r.rows],['Unknown',r.unknownRows??[]]]){
    for(const n of list){
      const row=document.createElement('div');row.className='record';
      const span=document.createElement('span');const f=r.field?n.facts[r.field]:null;
      span.textContent=group+' · '+n.name+(f?' · '+(f.status==='provided'?String(f.value)+(f.unit?' '+f.unit:''):'unknown')+' · '+f.basis:'');
      if(group==='Unknown')span.className='unknown';
      const button=document.createElement('button');button.type='button';button.textContent='Evidence';
      button.onclick=()=>{$('detail').textContent=JSON.stringify({record:n,source:r.source,relationships:graph.edges.filter(e=>e.from===n.id||e.to===n.id)},null,2);$('detail').hidden=false;};
      row.append(span,button);$('rows').append(row);
    }
  }
  draw(r);$('receipt').disabled=false;
  $('query-status').textContent='Answer bound to graph SHA-256 '+receipt.graphSha256;
}
async function run(q){
  clearAnswer();const ticket=epoch;
  try{
    if(!graph||q.scope!==scope()?.id)throw Error('Query scope must match the selected source.');
    const receipt=await answer(graph,q);
    if(ticket===epoch)render(receipt);
  }catch(e){if(ticket===epoch)$('query-status').textContent='Query refused: '+e.message;}
}
$('ask').onclick=()=>{
  try{const q=compileQuestion(scope()?.id,$('kind').value,$('question').value);$('query').value=JSON.stringify(q,null,2);void run(q);}
  catch(e){clearAnswer();$('query-status').textContent='Query refused: '+e.message;}
};
$('run').onclick=()=>{try{void run(JSON.parse($('query').value));}catch(e){clearAnswer();$('query-status').textContent='Query refused: '+e.message;}};
$('verify').onchange=async()=>{
  const f=$('verify').files[0],ticket=epoch,verification=++verifyEpoch;
  $('verify-status').textContent='';
  if(!f)return;
  try{
    if(f.size>MAX_BYTES)throw Error('Receipt exceeds size budget.');
    const result=await verifyAnswer(inputs,JSON.parse(await f.text()));
    if(ticket===epoch&&verification===verifyEpoch)$('verify-status').textContent='Replay verified: '+result.resultSha256+'. No physical validation.';
  }catch(e){if(ticket===epoch&&verification===verifyEpoch)$('verify-status').textContent='Receipt rejected: '+e.message;}
};
setBusy(false);
