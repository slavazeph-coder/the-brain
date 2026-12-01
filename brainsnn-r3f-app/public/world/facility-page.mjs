import {sha256} from './operational-twin.mjs';
import {createFacilityReview} from './facility-review.mjs';
import {mountFacilityReview} from './facility-review-ui.mjs';

const params=new URLSearchParams(location.search);
const cameraMode=params.get('camera')==='1';
const scheduleMode=cameraMode||params.get('schedule')==='1';
const MAX_BYTES=16*1024*1024;
const $=id=>document.getElementById(id);
let generation=0,dispose=null,sceneFile=null,cloudFile=null,fixtureRequest=null,alive=true;

function status(message,error=false){
  $('facility-page-status').textContent=message;
  $('facility-page-status').classList.toggle('error',error);
}
function clearView(){
  dispose?.();dispose=null;
  $('facility-host').replaceChildren();$('facility-host').hidden=true;
  $('facility-entry-empty').hidden=false;
}
function begin(){
  generation++;fixtureRequest?.abort();fixtureRequest=null;clearView();
  $('facility-clear').disabled=false;
  return generation;
}
const current=epoch=>alive&&epoch===generation;
function json(bytes,label){
  if(bytes.byteLength>MAX_BYTES)throw Error(`${label} limit is 16 MiB.`);
  try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}
  catch{throw Error(`${label} must be valid UTF-8 JSON.`);}
}
function download(name,value,type='application/json'){
  const url=URL.createObjectURL(new Blob([typeof value==='string'?value:JSON.stringify(value,null,2)],{type}));
  const anchor=document.createElement('a');anchor.href=url;anchor.download=name;anchor.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
async function mount(sceneBytes,cloudBytes,epoch,example=false,exampleCsv=null){
  if(!current(epoch))return;
  const scene=json(sceneBytes,'Scene'),cloud=json(cloudBytes,'Source cloud'),sceneSha=await sha256(sceneBytes);
  if(!current(epoch))return;
  const review=await createFacilityReview(scene,cloud,sceneSha);
  if(!current(epoch))return;
  $('facility-host').hidden=false;$('facility-entry-empty').hidden=true;
  const label=example?'AUTHORED SOFTWARE FIXTURE · not a phone reconstruction or laser scan. ':'';
  const release=mountFacilityReview({host:$('facility-host'),context:{scene,cloud,dirty:false},sceneSha,
    isCurrent:()=>current(epoch),status:(message,error)=>{if(current(epoch))status(label+message,error);},download,open:true,scheduleMode,cameraMode,exampleCsv});
  if(!current(epoch)){release();return;}
  dispose=release;
  status(label+`${review.parts.length} compiled components and ${review.pointCount.toLocaleString()} retained points. Source binding checked; opening the local view.`);
}
async function loadFiles(){
  const epoch=begin();
  if(!sceneFile||!cloudFile){status(sceneFile?'Scene selected. Open its matching arena-cloud.json.':'Source cloud selected. Open its matching scene.json.');return;}
  try{
    if(sceneFile.size>MAX_BYTES)throw Error('Scene limit is 16 MiB.');
    if(cloudFile.size>MAX_BYTES)throw Error('Source cloud limit is 16 MiB.');
    status('Reading the selected files and checking their source binding…');
    const [sceneBytes,cloudBytes]=await Promise.all([sceneFile.arrayBuffer(),cloudFile.arrayBuffer()]);
    await mount(sceneBytes,cloudBytes,epoch);
  }catch(error){if(current(epoch)){clearView();status('Files refused: '+error.message,true);}}
}
async function fixtureBytes(response,label){
  if(!response.ok)throw Error(`${label} example unavailable (${response.status}).`);
  const length=Number(response.headers.get('content-length'));
  if(Number.isFinite(length)&&length>MAX_BYTES)throw Error(`${label} limit is 16 MiB.`);
  // Bound the streamed body as well as Content-Length, which may be absent or incorrect.
  const reader=response.body?.getReader();
  if(!reader){const bytes=await response.arrayBuffer();if(bytes.byteLength>MAX_BYTES)throw Error(`${label} limit is 16 MiB.`);return bytes;}
  const chunks=[];let size=0;
  for(;;){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;if(size>MAX_BYTES){await reader.cancel();throw Error(`${label} limit is 16 MiB.`);}chunks.push(value);}
  const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
  return bytes.buffer;
}
async function example(){
  const epoch=begin();sceneFile=null;cloudFile=null;
  $('facility-scene-file').value='';$('facility-cloud-file').value='';
  const controller=new AbortController();fixtureRequest=controller;
  status('Opening the authored software fixture. These points are not a reconstruction…');
  try{
    const files=scheduleMode?['work-schedule.scene.json','work-schedule.cloud.json','work-schedule.csv']:['asbuilt-current.scene.json','asbuilt-source.cloud.json'];
    const responses=await Promise.all(files.map(name=>fetch('./fixtures/'+name,{signal:controller.signal})));
    const [sceneBytes,cloudBytes,csvBytes]=await Promise.all(responses.map((response,index)=>fixtureBytes(response,files[index])));
    const csv=csvBytes?new TextDecoder('utf-8',{fatal:true}).decode(csvBytes):null;
    await mount(sceneBytes,cloudBytes,epoch,true,csv);
  }catch(error){if(current(epoch)){controller.abort();clearView();status('Example unavailable: '+error.message,true);}}
  finally{if(fixtureRequest===controller)fixtureRequest=null;}
}
if(cameraMode){
  document.title='BrainSNN | Delivery bay review';
  const page=document.querySelector('.facility-page');
  page.querySelector('.eyebrow').textContent='WORLD BUILDER / SITE CAMERAS';
  page.querySelector('h1').textContent='Check a delivery bay.';
  page.querySelector('.intro').textContent='Review a fixed camera view beside the delivery schedule. Mark the bay, inspect a possible obstruction and decide whether to rehearse a hold.';
  $('facility-example').textContent='Open delivery bay example';
  page.querySelector('.facility-secondary p').textContent='Try an illustrated truck arrival with three authored frames.';
  page.querySelector('.facility-entry').before(page.querySelector('.facility-secondary'));
  $('facility-entry-empty').querySelector('h2').textContent='Use your own site camera';
  $('facility-entry-empty').querySelector('p').textContent='Open your scene and point cloud, then import the planner CSV. Use the camera panel to open observations or process a fixed-camera recording.';
}else if(scheduleMode){
  document.title='BrainSNN | Work schedule';
  const page=document.querySelector('.facility-page');
  page.querySelector('.eyebrow').textContent='WORLD BUILDER / WORK SCHEDULE';
  page.querySelector('h1').textContent='See which work a closure affects.';
  page.querySelector('.intro').textContent='Link a planner’s schedule to the model. Select a work area to see the crew, its dependencies and the evidence for its status.';
  $('facility-example').textContent='Open doorway schedule example';
  page.querySelector('.facility-secondary p').textContent='Try a delivery, a pump installation and an electrical inspection in an authored room.';
  $('facility-entry-empty').querySelector('h2').textContent='Use a schedule from your site';
  $('facility-entry-empty').querySelector('p').textContent='Open your matching scene and point cloud above. Then import a planner CSV or resume a saved schedule replay.';
}
$('facility-scene-file').addEventListener('change',event=>{const file=event.target.files[0];if(!file)return;sceneFile=file;void loadFiles();});
$('facility-cloud-file').addEventListener('change',event=>{const file=event.target.files[0];if(!file)return;cloudFile=file;void loadFiles();});
$('facility-example').addEventListener('click',()=>void example());
$('facility-clear').addEventListener('click',()=>{begin();sceneFile=null;cloudFile=null;$('facility-scene-file').value='';$('facility-cloud-file').value='';$('facility-clear').disabled=true;status('Source files cleared. Choose both matching files to open your space.');});
window.addEventListener('pagehide',event=>{if(!event.persisted){alive=false;begin();}});
