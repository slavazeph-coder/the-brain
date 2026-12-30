// A portable, unverified planning snapshot. Rebuild every estimate on open.
// Never serialize the selected video, thumbnails, site history or solver output.
import {pack,reopen} from './study.mjs';
import {physicsBounds} from './physics.mjs';

export const kinds=['forklift','pallet','load','rack','obstacle','object'];
export const dimensions={
  x:['Along route (m)',-3000,3000],z:['Across (m)',-3000,3000],y:['Elevation (m)',-100,100],
  width:['Length (m)',.01,100],depth:['Width (m)',.01,100],height:['Height (m)',.01,100],yaw:['Rotation (°)',-360,360],
};
const sources=['example','video-motion','video-region','video-sam','manual','inferred'];
function check(ok){if(!ok)throw Error('Check the object dimensions and scene format.');}
function number(n,min,max){check(Number.isFinite(n)&&n>=min&&n<=max);return n;}
function cleanObject(o){
  check(typeof o.id==='string' && /^[a-zA-Z0-9_-]{1,50}$/.test(o.id));
  check(typeof o.label==='string' && o.label.trim() && o.label.length<=100 && !/[\u0000-\u001f]/.test(o.label));
  check(kinds.includes(o.kind) && sources.includes(o.source) && typeof o.color==='string' && /^#[a-f\d]{6}$/i.test(o.color));
  const out={id:o.id,label:o.label.trim(),kind:o.kind,color:o.color,source:o.source,edited:o.edited===true};
  for(const [k,[,lo,hi]] of Object.entries(dimensions))out[k]=number(o[k],lo,hi);
  if(o.profile){
    check(Array.isArray(o.profile) && o.profile.length>=3 && o.profile.length<=128);
    if(o.template===true)out.template=true;
    out.profile=o.profile.map(([a,b])=>[number(a,0,1),number(b,0,1)]);
  }
  if(o.track){
    check(Array.isArray(o.track)&&o.track.length<=128&&!['obstacle','rack'].includes(o.kind));
    out.track=o.track.map(({t,x,y,z},i)=>{
      check(!i||o.track[i-1].t<t);
      return {t:number(t,0,1),x:number(x,-5000,5000),y:number(y,-200,200),z:number(z,-5000,5000)};
    });
  }
  return out;
}

export function editObject(o,patch){
  const next={...o,...patch,edited:true};
  if(o.track){
    if(['obstacle','rack'].includes(next.kind))delete next.track;
    else next.track=o.track.map(p=>({t:p.t,x:p.x+(next.x-o.x),y:p.y+(next.y-o.y),z:p.z+(next.z-o.z)}));
  }
  return {...cleanObject(next),rect:o.rect};
}
export function example(distanceM,aisleM){
  const cart=[0,.14,.49,.6,1].map((t,i)=>({t,x:i===2||i===3?distanceM:0,z:0,y:0}));
  const payload=cart.map(({t,x},i)=>({t,x:(i>2?distanceM:x)+1.43,z:0,y:i===1||i===2?.22:0}));
  const item=(id,label,kind,x,z,width,depth,height,color,track)=>({
    id,label,kind,x,z,y:0,width,depth,height,yaw:0,source:'example',color,track,
  });
  return {distanceM,aisleM,durationSec:12,objects:[
    item('truck','Lift truck','forklift',0,0,2.5,1.1,2.1,'#efad2c',cart),
    item('load','Pallet load','pallet',1.43,0,1.2,1,1.05,'#cb8e3d',payload),
    ...[0,.5,1].map((u,i)=>item('rack-'+i,'Storage '+(i+1),'rack',u*distanceM,-aisleM/2-.7,
      Math.min(4,distanceM*.45),1.15,2.8,'#357392')),
  ],warnings:['Example objects and motion. Replace the layout with video or edit the dimensions.']};
}
function cleanScene(scene){
  check(Array.isArray(scene.objects)&&scene.objects.length<=64&&new Set(scene.objects.map(o=>o.id)).size===scene.objects.length);
  return {distanceM:number(scene.distanceM,1,1000),aisleM:number(scene.aisleM,.1,100),
    durationSec:number(scene.durationSec,1,3600),objects:scene.objects.map(cleanObject)};
}
function cleanSettings(settings){
  return Object.fromEntries(Object.entries(physicsBounds).map(([k,bounds])=>[k,number(settings[k],...bounds)]));
}
export function snapshot(scene,settings,state,light){
  check(['day','warm','night'].includes(light)&&scene.aisleM===settings.aisleM);
  return {schema:'grace.pallet.scene.v1',simulationOnly:true,light,scene:cleanScene(scene),
    settings:cleanSettings(settings),study:pack(state)};
}
export function openScene(data){
  check(data?.schema==='grace.pallet.scene.v1'&&data.simulationOnly===true);
  const state=reopen(data.study);
  const {scene,settings,light}=snapshot(data.scene,data.settings,state,data.light);
  scene.warnings=['Imported geometry and source tags are unverified. Grace recalculates the screen with the active history.'];
  return {scene,settings,state,light};
}

// Small numeric contract for optional offline LitchiSim contact replay.
// The load/fork coefficient is independent of the floor coefficient.
export function forkTest(scene,settings,kg,speed,forkFriction){
  const loads=scene.objects.filter(o=>o.kind==='pallet'||o.kind==='load');
  if(loads.length!==1)throw Error('Identify one loaded pallet for the fork test.');
  const {loadCenterM,cgHeightM,offsetMm,yawDeg,depthM}=cleanSettings(settings);
  if(depthM<.05 || [loads[0].width,loads[0].depth].some(x=>x<.1||x>5))
    throw Error('For this experiment use at least 5 cm insertion and a pallet 0.1–5 m on each side.');
  return {schema:'grace.fork-test.v1',parameters:{loadKg:number(kg,1,10000),speedMps:number(speed,.1,2.5),
    depthM,loadCenterM,cgHeightM,offsetMm,yawDeg,forkFriction:number(forkFriction,.01,1.5),
    lengthM:loads[0].width,widthM:loads[0].depth}};
}
export function summarizeTrial(report,request){
  const same=Object.entries(request.parameters).every(([key,value])=>report?.parameters?.[key]===value);
  const a=report?.samples;
  if(!same||report.schema!=='grace.fork-result.v1'||report.solver!=='LitchiSim/Newton XPBD'||
    !Array.isArray(a)||!a.length||a.length>291)throw Error('Choose a matching LitchiSim report for the current load and settings.');
  for(const [i,row] of a.entries()){
    check(Array.isArray(row)&&row.length===5&&row.every(v=>Number.isFinite(v)&&Math.abs(v)<1000));
    check(Math.abs(row[0]-(i+1)/120)<.00001 && row[4]>=0 && row[4]<=180);
  }
  const dropped=a.at(-1)[3]<-.25;
  check(dropped||a.length===90+Math.ceil(request.parameters.speedMps/1.5/(1/120)));
  return {dropped,shift:Math.max(...a.map(([,x,y])=>Math.hypot(x,y))),tilt:Math.max(...a.map(r=>r[4]))};
}
