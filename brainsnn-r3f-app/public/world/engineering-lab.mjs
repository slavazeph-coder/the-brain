import {readSpace, onSpace, USE_SPACE_EVENT} from './space.mjs';

const $=id=>document.getElementById(id);
const SCHEMA='brainsnn.engineering-job.v1', RECEIPT='brainsnn.engineering-receipt.v1';
const MAX_INPUT=2*1024*1024, MAX_BUNDLE=32*1024*1024;
const authored={schema:'brainsnn.world.v1',name:'Authored engineering room',provenance:'authored',scaleReviewed:true,mapReviewed:true,width:10,depth:8,objects:[{id:'cabinet',name:'Cabinet',kind:'obstacle',x:1,z:1,w:2,d:1,h:2}]};
const dbc='VERSION ""\nNS_ :\nBS_:\nBU_: Sender Receiver\nBO_ 123 Status: 2 Sender\n SG_ Temperature : 0|8@1+ (0.5,-40) [-40|87.5] "degC" Receiver\n SG_ State : 8|8@1+ (1,0) [0|255] "" Receiver\n';
const ops={
  'world-quantities':['CAD / map quantities','python',{world:authored}],
  'cad-box-step':['CAD / parametric STEP','cadquery',{width:20,depth:30,height:40},'part.step'],
  'world-floor-dxf':['CAD / map DXF','ezdxf',{world:authored},'floor.dxf'],
  'beam-study':['Structural / elastic beam study','python',{spanM:4,youngsPa:200e9,secondMomentM4:.00001,sectionModulusM3:.0001,uniformLoadNm:1000}],
  'beam-section-search':['Structural / compare beam sections','python',{spanM:1,youngsPa:200e9,densityKgM3:7850,uniformLoadNm:700,includeSelfWeight:true,allowableStressPa:1e7,maxDeflectionM:.002,materialSource:'Authored illustrative values; confirm against material and design evidence.',loadSource:'Authored uniform-load example; no measured assembly loads.',baselineId:'baseline',candidates:[{id:'baseline',widthM:.04,heightM:.06},{id:'lighter',widthM:.03,heightM:.05},{id:'too-small',widthM:.03,heightM:.04}]}],
  'box-volume-mesh':['FEM / tetrahedral mesh','gmsh',{widthM:.3,depthM:.2,heightM:.1,targetSizeM:.05},'volume.msh'],
  'rc-step':['Electronics / ideal RC response','python',{resistanceOhm:1000,capacitanceF:.001,voltageV:5,durationS:1,samples:101}],
  'rf-reflection':['RF / one-port reflection','scikit-rf',{frequencyHz:1e9,referenceOhm:50,s11Real:.2,s11Imag:0}],
  'feedback-step':['Controls / first-order feedback','control',{plantGain:2,timeConstantS:1,proportionalGain:1,durationS:2,samples:101}],
  'can-decode':['Telemetry / offline CAN decode','cantools',{dbc,frameId:123,hexPayload:'6402'}],
  'requirements-trace':['Requirements / evidence links','python',{requirements:[{id:'R1',statement:'Review clearances',evidenceIds:[]}],evidence:[]}]
};
const worldOps=new Set(['world-quantities','world-floor-dxf']);
const encode=new TextEncoder(), decoder=new TextDecoder('utf-8',{fatal:true});
let generation=0;
const sha=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
function insist(ok,msg){if(!ok)throw Error(msg);}
function parse(bytes){return JSON.parse(decoder.decode(bytes));}
function resetReview(){
  generation++;$('result').hidden=true;$('result').textContent='';$('bundle').value='';
  $('comparison').hidden=true;$('comparison').replaceChildren();
  $('review-status').textContent='No receipt checked for this request.';
}
function showBeamComparison(result){
  const box=$('comparison');box.hidden=true;box.replaceChildren();
  if(result?.schema!=='brainsnn.beam-section-search.v1'||!Array.isArray(result.candidates)||result.candidates.length>128)return;
  const number=value=>typeof value==='number'&&Number.isFinite(value)?value.toPrecision(5):'unknown';
  const heading=document.createElement('h3');heading.textContent='Beam section comparison';box.append(heading);
  const note=document.createElement('p');
  note.textContent=result.selectedId==null?'No supplied candidate meets the declared limits and model screens.':'Lowest mass among passing supplied candidates: '+result.selectedId+'. Mass reduction versus '+result.baselineId+': '+number(result.massReductionVsBaselinePercent)+'%.';
  note.textContent+=' Baseline '+result.baselineId+(result.baselineFeasible===true?' passes':' does not pass')+' the declared limits and model screens.';
  box.append(note);
  const limits=document.createElement('p');limits.className='note';limits.textContent='Analytical comparison only. Passing declared constraints is not engineering approval. Fatigue, wear, joints and buckling are not analyzed. Imported results are integrity checked, not authenticated execution.';box.append(limits);
  const list=document.createElement('dl');
  for(const row of result.candidates){
    if(!row||typeof row.id!=='string')continue;
    const title=document.createElement('dt');title.textContent=row.id+(row.id===result.baselineId?' · baseline':'')+(row.id===result.selectedId?' · selected':'');
    const detail=document.createElement('dd');
    detail.textContent='Mass '+number(row.massKg)+' kg · stress '+number(row.maxElasticStressPa)+' Pa · deflection '+number(row.midspanDeflectionM)+' m · '+(row.feasible===true?'passes declared limits and model screens':(Array.isArray(row.constraintFailures)?row.constraintFailures.join(', '):'unclassified'));
    list.append(title,detail);
  }
  box.append(list);box.hidden=false;
}
function setRequest(op,params){
  $('operation').value=op;
  $('request').value=JSON.stringify({schema:SCHEMA,operation:op,params},null,2)+'\n';
  resetReview();
  $('request-status').textContent='Review the request before exporting.';
}
function readRequest(){
  const raw=encode.encode($('request').value);
  insist(raw.length>0&&raw.length<=MAX_INPUT,'Request exceeds 2 MiB.');
  const request=parse(raw);
  insist(request&&request.schema===SCHEMA&&Object.hasOwn(ops,request.operation)&&request.params&&typeof request.params==='object'&&!Array.isArray(request.params),'Unsupported request.');
  // The Python operator is authoritative for strict schema, duplicate keys and bounds.
  return {raw,request};
}
function describe(space){
  const world=space?.world;
  $('use-space').disabled=!worldOps.has($('operation').value);
  $('space-status').textContent=world?'Active space: '+world.name+' · '+(world.mapReviewed&&world.scaleReviewed?'review flags present':'review required')+'. Use active space to take a snapshot.':'No active space. Open one in World Builder or use the clearly labeled authored example.';
}
function useSpace(){
  try{
    let op=$('operation').value;
    if(!worldOps.has(op))op='world-quantities';
    const space=readSpace(), world=space?.world;
    insist(world,'No active map. Open World Builder first.');
    insist(world.provenance!=='generated'&&world.scaleReviewed===true&&world.mapReviewed===true,'Review scale and map before exporting an engineering request.');
    insist(!world.floor?.length,'Polygonal floors are not yet supported by this adapter.');
    setRequest(op, {world});
    describe(space);
    $('request-status').textContent='Snapshot: '+world.name+'. No geometry changed.';
  }catch(e){$('request-status').textContent=e.message;}
}
for(const [key,[label,runtime]] of Object.entries(ops)){
  const opt=document.createElement('option');opt.value=key;opt.textContent=label+' · '+runtime;$('operation').append(opt);
}
$('operation').onchange=()=>{const op=$('operation').value;setRequest(op,ops[op][2]);describe(readSpace());};
$('example').onclick=()=>{const op=$('operation').value;setRequest(op,ops[op][2]);$('request-status').textContent='Authored example loaded; not a captured or measured site.';};
$('use-space').onclick=useSpace;
document.addEventListener(USE_SPACE_EVENT,useSpace);
$('request').oninput=()=>{resetReview();$('request-status').textContent='Request edited; previous receipt cleared.';};
$('download').onclick=async()=>{
  try{
    const {raw}=readRequest(), ticket=generation;
    const hash=await sha(raw);
    if(ticket!==generation)return;
    const url=URL.createObjectURL(new Blob([raw],{type:'application/json'}));
    const link=document.createElement('a');link.href=url;link.download='request.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),60000);
    $('request-status').textContent='Exported exact request · SHA-256 '+hash;
  }catch(e){$('request-status').textContent=e.message;}
};
$('bundle').onchange=async()=>{
  const ticket=++generation;
  $('result').hidden=true;$('result').textContent='';$('review-status').textContent='Checking file hashes…';
  $('comparison').hidden=true;$('comparison').replaceChildren();
  try{
    const {raw,request}=readRequest(), files=[...$('bundle').files];
    insist(files.length===3||files.length===4,'Select all files from a single job directory.');
    insist(files.reduce((s,f)=>s+f.size,0)<=MAX_BUNDLE+MAX_INPUT,'Bundle exceeds size budget.');
    const expected=['request.json','result.json',...(ops[request.operation][3]?[ops[request.operation][3]]:[])];
    const names=new Set(files.map(f=>f.name));
    insist(names.size===files.length&&names.size===expected.length+1&&names.has('receipt.json')&&expected.every(n=>names.has(n)),'Unexpected or missing artifact file.');
    const map=new Map(files.map(f=>[f.name,f]));
    const receiptBytes=await map.get('receipt.json').arrayBuffer();
    insist(receiptBytes.byteLength<=MAX_INPUT,'Receipt exceeds size budget.');
    const receipt=parse(receiptBytes);
    insist(receipt.schema===RECEIPT&&receipt.operation===request.operation&&receipt.runtime===ops[request.operation][1]&&receipt.reviewRequired===true&&receipt.hardwareCommandsIssued===false&&receipt.physicalValidated===false&&receipt.automaticApproval===false,'Receipt operation or safety contract mismatch.');
    const source=await sha(raw);
    insist(receipt.sourceSha256===source,'Receipt belongs to another request.');
    insist(Array.isArray(receipt.artifacts)&&receipt.artifacts.length===expected.length,'Artifact list mismatch.');
    const seen=new Set();
    let result;
    for(const row of receipt.artifacts){
      insist(row&&expected.includes(row.name)&&!seen.has(row.name),'Unexpected artifact.');
      seen.add(row.name);
      const file=map.get(row.name);
      insist(Number.isSafeInteger(row.bytes)&&row.bytes===file.size,'Artifact byte count mismatch: '+row.name);
      const bytes=await file.arrayBuffer();
      const hash=await sha(bytes);
      insist(hash===row.sha256,'Artifact checksum mismatch: '+row.name);
      if(row.name==='request.json')insist(hash===source,'Exact source mismatch.');
      if(row.name==='result.json'){insist(bytes.byteLength<=MAX_INPUT,'Result exceeds size budget.');result=parse(bytes);}
    }
    insist(seen.size===expected.length&&result&&typeof result==='object','Incomplete result.');
    const receiptHash=await sha(receiptBytes);
    if(ticket!==generation)return;
    $('result').textContent=JSON.stringify(result,null,2);$('result').hidden=false;
    if(request.operation==='beam-section-search')showBeamComparison(result);
    $('review-status').textContent='Integrity checked — human review required. Receipt SHA-256 '+receiptHash+'. Execution and physical validity are not authenticated.';
  }catch(e){if(ticket===generation)$('review-status').textContent='Receipt rejected: '+e.message;}
};
setRequest('world-quantities',ops['world-quantities'][2]);
describe(readSpace());
const stop=onSpace(describe);
window.addEventListener('pagehide',stop,{once:true});
