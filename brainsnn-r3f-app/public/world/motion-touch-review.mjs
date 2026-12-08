import {verifyBundle} from './touch-evidence.mjs';
const $=id=>document.getElementById(id);
let generation=0;
function clear(){generation++;$('touch-details').textContent='';$('touch-status').textContent='';$('touch-bundle').value='';}
$('touch-clear').onclick=clear;
$('touch-bundle').onchange=async()=>{
 const file=$('touch-bundle').files?.[0],run=++generation;
 $('touch-details').textContent='';$('touch-status').textContent='';
 if(!file)return;
 try{
  if(file.size>8*1024*1024)throw Error('Bundle exceeds 8 MiB.');
  const data=JSON.parse(await file.text());if(run!==generation)return;
  const {review:r}=verifyBundle(data);if(run!==generation)return;
  $('touch-status').textContent=r.origin.toUpperCase()+' · evidence reproduced · '+r.observation.contacts.length+' contact group(s) · '+r.observation.unknown+' invalid taxels. Review only.';
  $('touch-details').textContent=JSON.stringify({robotId:r.robotId,bodyFrame:r.frameId,profileId:r.profileId,clockId:r.clockId,seq:r.observation.seq,tMs:r.observation.tMs,contactCentroidsM:r.motionLab.contactCentroidsM,observedForceEstimateN:r.observation.forceN,captureSha256:r.captureSha256,health:r.health,worldRegistrationVerified:false,dispatchAllowed:false,qualification:r.qualification},null,2);
 }catch(e){if(run===generation)$('touch-status').textContent='Rejected: '+(e?.message||String(e));}
};
