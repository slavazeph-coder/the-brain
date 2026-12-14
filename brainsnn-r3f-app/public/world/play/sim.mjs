import {conditions,handling} from './field.mjs'
import {createEpisode,requestCrate,stepEpisode,episodeResult} from '../autonomy.mjs'
import {dist,robots,plan,collectRadius} from './model.mjs'

// Stars already on the displayed path become explicit game checkpoints, in order.
// A robot export only contains operator-selected goals, never incidental game tokens.
export function checkpoints(b,p){
 let s=0,seen=new Set(),out=[],k=0
 for(let i=0;i<p.route.length;i++){
   let pt=p.route[i]
   if(i)s+=dist(pt,p.route[i-1])
   for(const [j,a] of b.stars.entries()){
     if(!seen.has(j)&&!b.stops.some(t=>dist(a,t)<collectRadius)&&dist(pt,a)<collectRadius){
       seen.add(j);out.push(pt)
     }
   }
   while(k<b.stops.length&&s>=p.milestones[k]-.00001)out.push(b.stops[k++])
 }
 out.push(b.goal)
 return out.filter((pt,i)=>i===out.length-1||dist(out[i+1],pt)>.15)
}
export class Pilot {
 constructor(b,l={},preview=plan(b),settings={}){
   if(!preview.ok)throw Error(preview.error)
   this.settings=conditions(settings);this.limits=handling(b,this.settings)
   this.telemetry=[];this.minGap=Infinity
   this.b=b;this.l=l;this.path=preview;this.goals=checkpoints(b,preview)
   this.leg=-1;this.time=0;this.distance=0;this.stars=new Set();this.trace=[b.world.start];this.reports=[]
   this.pendingDrops=l.twice?2:l.surprise?1:0
   this.events=[];this.status='running'
   this.begin()
 }
 begin(){
  const last=this.ep;this.leg++
  const b=this.b
  const options={robot:b.bot,start:last?.truePose,heading:last?.truePose.th,margin:(b.custom||robots[b.bot]).margin,
    goal:this.goals[this.leg],seed:34+this.leg,record:true,samples:48,density:'trial',resolution:.065,
    perturbations:{drift:this.settings.drift,blackout:this.settings.blackout&&!last},
    map:last?.map,referenceMap:last?.reference,extraObstacles:last?.extras}
  const body={...robots[b.bot],height:b.bot==='pip'?.32:1.1,maxYawRate:({pip:2.1,rover:1.8,atlas:1.25})[b.bot],...b.custom}
  this.ep=createEpisode(b.world,options,body);this.eventIndex=0;this.attempted=false
  const e=this.ep
  e.controller.accel=this.limits.maxAccel
  e.controller.alpha=this.limits.maxYawAccel
  if(last){
    if(last.drift){e.bias={...last.bias}; e.estPose={...last.estPose}}
    if(last.blackout&&!last.blackout.ended){
      const q=last.blackout
      e.blackout={...q,from:q.from-last.t,to:q.to-last.t}
    }
  }
 }
 drop(){if(this.status!=='running'||this.ep.extras.length>=12)return false;return requestCrate(this.ep)}
 get pose(){const p=this.ep.truePose;return {x:p.x,z:p.z,dir:(Math.round(p.th*4/Math.PI)%8+8)%8}}
 tick(){
  if(this.status!=='running')return
  const e=this.ep
  if(this.pendingDrops>0&&!this.attempted&&e.referenceDistance>4.65&&e.t>=.8){
    this.attempted=true;this.drop()
  }
  const before=e.distance;stepEpisode(e);this.time+=.1;this.distance+=e.distance-before;this.trace.push(this.pose)
  const m=e.motion
  if(m){
    this.minGap=Math.min(this.minGap,m.clearance)
    this.telemetry.push({t:Math.round(this.time*10)/10,leg:this.leg+1,x:e.truePose.x,z:e.truePose.z,
      heading_rad:e.truePose.th,speed_mps:m.v,yaw_rad_s:m.w,clearance_m:m.clearance,
      braking_m:m.v*m.v/(2*this.limits.maxAccel),pose_error_m:Math.hypot(e.bias.x,e.bias.z),
      front_depth:!(e.blackout?.started&&!e.blackout.ended)})
  }
  for(let i=this.eventIndex;i<e.events.length;i++){
   const ev=e.events[i];this.events.push({...ev,leg:this.leg+1,elapsed:Math.round(this.time*10)/10})
   if(ev.type==='crate-drop')this.pendingDrops=Math.max(0,this.pendingDrops-1)
  }
  this.eventIndex=e.events.length
  this.b.stars.forEach((a,i)=>{if(dist(e.truePose,a)<=collectRadius+.05)this.stars.add(i)})
  if(e.outcome){
    this.reports.push(episodeResult(e))
    if(e.outcome==='reached'&&this.leg<this.goals.length-1){
      try{this.begin()}catch{this.status='no-route'}
    }else this.status=e.outcome
  }
 }
}
