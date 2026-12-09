import {readSpace,USE_SPACE_EVENT} from './space.mjs';
import {buildGraph,querySchema,queryGraph,reviewSemanticAdvice,sha256} from './spatial-knowledge.mjs';
const $=id=>document.getElementById(id), MAX=8*1024*1024;
let graph=null,source=null,answer=null,advisory=null,generation=0,queryGeneration=0,adviceGeneration=0;
const pretty=x=>JSON.stringify(x,null,2);
function download(name,value){const url=URL.createObjectURL(new Blob([pretty(value)+'\n'],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),60000);}
function clearQuery(){queryGeneration++;answer=null;$('query-download').disabled=true;$('metrics').replaceChildren();$('rows').replaceChildren();$('results').hidden=true;$('query-status').textContent='';}
function clearAdvice(){adviceGeneration++;advisory=null;$('advice-download').disabled=true;$('advice-result').hidden=true;$('advice-result').textContent='';$('advice-status').textContent='No model has been run.';}
function ready(state){for(const k of ['run','graph-download','advice-example','advice-run'])$(k).disabled=!state;}
function makePreset(){
  const q={schema:'brainsnn.spatial-query.v1',operation:'count'};
  const selection=$('preset').value;
  if(graph?.sourceKind==='toronto-massing-2025')q.type='BuildingReference';
  if(graph?.sourceKind==='citygml-2-building-subset')q.type='Building';
  if(selection==='height'){q.operation='list';q.filters=[{attribute:'heightM',operator:'gt',value:20}];}
  if(selection==='roof'){q.operation='list';q.filters=[{attribute:'roofTypeCode',operator:'eq',value:'flat'}];}
  if(selection==='unknown'){q.operation='list';q.filters=[{attribute:'heightM',operator:'unknown'}];}
  if(selection==='near'){
    q.operation='near';
    q.near=graph?.frame==='wgs84-lonlat'?{frame:'wgs84-lonlat',lon:-79.443862,lat:43.7234276,radiusM:100}:{frame:'local-xz-m',x:2,z:2,radiusM:3};
  }
  $('query').value=pretty(q);clearQuery();
}
async function load(kind,provider){
  const ticket=++generation;graph=null;source=null;ready(false);clearQuery();clearAdvice();$('frame').value='';$('advice').value='';$('source-status').textContent='Reading source…';$('limits').textContent='';
  try{
    const text=await provider();
    const built=await buildGraph(kind,text,{parser:new DOMParser()});
    if(ticket!==generation)return;
    graph=built;source=text;ready(true);makePreset();
    $('source-status').textContent=graph.scope+' · '+graph.nodes.length+' entities · '+graph.relationships.length+' relationships · SHA-256 '+graph.sourceSha256;
    $('limits').textContent=[graph.attribution,...graph.limitations].filter(Boolean).join(' ');
  }catch(e){if(ticket===generation)$('source-status').textContent='Source rejected: '+e.message;}
}
async function readFile(f){if(!f||f.size>MAX)throw Error('Select a source up to 8 MiB.');return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await f.arrayBuffer());}
async function boundedResponse(response){
  if(!response.ok)throw Error('Reference data unavailable.');
  const reader=response.body?.getReader();if(!reader)throw Error('Streaming response unavailable.');
  const chunks=[];let size=0;
  try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>MAX)throw Error('Reference exceeds size budget.');chunks.push(value);}}
  finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  const bytes=new Uint8Array(size);let offset=0;for(const part of chunks){bytes.set(part,offset);offset+=part.length;}
  return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
}
$('toronto').onclick=()=>load('toronto-massing-2025',async()=>boundedResponse(await fetch('./street/assets/reference/municipal-massing-2025.geojson')));
function useSpace(){return load('world-map',async()=>{const s=readSpace();if(!s?.world)throw Error('Open a space in World Builder first.');return JSON.stringify(s.world);});}
$('space').onclick=useSpace;document.addEventListener(USE_SPACE_EVENT,useSpace);
$('source-file').onchange=()=>{const file=$('source-file').files[0];if(file)void load($('kind').value,()=>readFile(file));};
$('graph-download').onclick=()=>{if(graph&&source!==null)download('spatial-graph-source.json',{schema:'brainsnn.spatial-source-bundle.v1',sourceText:source,graph});};
$('schema-download').onclick=()=>download('spatial-query-schema.json',querySchema());
$('preset').onchange=makePreset;$('query').oninput=clearQuery;
$('run').onclick=async()=>{
  if(!graph)return;clearQuery();const ticket=queryGeneration,current=graph;
  try{
    const text=$('query').value;if(text.length>16384)throw Error('Query exceeds 16 KiB.');
    const result=await queryGraph(current,JSON.parse(text));
    if(ticket!==queryGeneration||current!==graph)return;answer=result;
    for(const [name,value] of Object.entries(result.counts)){const el=document.createElement('div'),n=document.createElement('strong'),label=document.createElement('span');el.className='metric';n.textContent=String(value);label.textContent=name;el.append(n,label);$('metrics').append(el);}
    for(const {node,distanceM} of result.rows){const tr=document.createElement('tr');for(const val of [node.sourceId,node.type,node.attributes.heightM.value,node.attributes.heightM.basis,node.attributes.roofTypeCode.value,distanceM==null?null:distanceM.toFixed(2)]){const td=document.createElement('td');td.textContent=val==null?'Unknown':String(val);tr.append(td);}$('rows').append(tr);}
    $('results').hidden=result.rows.length===0;
    $('query-status').textContent='Verified against source snapshot. '+(result.truncated?'Rows truncated; full match IDs/count retained. ':'')+'Unknown is not false. Receipt SHA-256 '+result.receiptSha256;
    $('query-download').disabled=false;
  }catch(e){if(ticket===queryGeneration)$('query-status').textContent='Query rejected: '+e.message;}
};
$('query-download').onclick=()=>{if(answer)download('spatial-query-receipt.json',answer);};
for(const k of ['frame','advice'])$(k).oninput=clearAdvice;
$('advice-example').onclick=async()=>{
  if(!graph)return;clearAdvice();const current=graph,ticket=adviceGeneration;
  const h=await sha256('AUTHORED EXAMPLE: no camera frame or model executed');
  if(current!==graph||ticket!==adviceGeneration)return;
  const target=graph.nodes.find(n=>n.type!=='World');
  $('frame').value=pretty({schema:'brainsnn.perception-frame.v1',frameSha256:h,graphSha256:graph.graphSha256,capturedAtMs:Date.now(),visibleSourceIds:target?[target.sourceId]:[]});
  $('advice').value=pretty({schema:'brainsnn.semantic-advice.v1',frameSha256:h,graphSha256:graph.graphSha256,model:'authored contract example; no model executed',observations:[{sourceId:target?.sourceId??null,description:'Possible object or feature needing inspection.',suggestedReview:'Confirm from an authorized source view.'}]});
  $('advice-status').textContent='Authored contract example only; validate within 30 seconds.';
};
$('advice-run').onclick=async()=>{
  if(!graph)return;clearAdvice();const current=graph,ticket=adviceGeneration;
  try{
    if($('frame').value.length>32768||$('advice').value.length>32768)throw Error('Advisory input exceeds 32 KiB.');
    const receipt=await reviewSemanticAdvice(graph,JSON.parse($('frame').value),JSON.parse($('advice').value));
    if(ticket!==adviceGeneration||current!==graph)return;
    advisory=receipt;$('advice-result').textContent=pretty(receipt);$('advice-result').hidden=false;$('advice-download').disabled=false;
    $('advice-status').textContent='Bound to the declared frame and graph; review required. No model or sensor execution verified.';
  }catch(e){if(ticket===adviceGeneration)$('advice-status').textContent='Advisory rejected: '+e.message;}
};
$('advice-download').onclick=()=>{if(advisory)download('semantic-review-receipt.json',advisory);};
makePreset();ready(false);
