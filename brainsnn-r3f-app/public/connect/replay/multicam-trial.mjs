import { fitFloorCalibration, trackMulticam, scoreMulticam } from './multicam-tracking.mjs';
import { spatialEngineHash } from '../../world/spatial-engine.mjs';

const round=(n,digits=6)=>Math.round(n*10**digits)/10**digits;
const dist=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);
const image=(span,p)=>{
  const x=p.x-span.start,z=p.z,denominator=1+.004*z;
  return [(18+55*x+1.8*z)/denominator,(16+31*z+.8*x)/denominator];
};
const count=61;
const spans=[{id:'camera-west',start:0,end:9,offset:45},{id:'camera-mid',start:6.5,end:15,offset:-35},{id:'camera-east',start:12.5,end:21,offset:70}];

function calibration(span){
  const corners=[[span.start+.1,.1],[span.end-.1,.1],[span.start+.1,13.9],[span.end-.1,13.9]];
  const checks=[[span.start+1,7],[span.end-1,5],[(span.start+span.end)/2,9]];
  const pairs=points=>points.map(([x,z])=>({uv:image(span,{x,z}),floor:{x,z}}));
  return fitFloorCalibration(pairs(corners),pairs(checks));
}
function pathInterpolator(route){
  if(!Array.isArray(route)||route.length<2||route.some(p=>!Number.isFinite(p.x)||!Number.isFinite(p.z)))throw Error('The hotel route has no measured geometry.');
  const lengths=[0];for(let i=1;i<route.length;i++)lengths.push(lengths.at(-1)+dist(route[i],route[i-1]));
  return fraction=>{
    const d=Math.max(0,Math.min(1,fraction))*lengths.at(-1);let i=1;
    while(i<lengths.length-1&&lengths[i]<d)i++;
    const f=(d-lengths[i-1])/Math.max(1e-12,lengths[i]-lengths[i-1]);
    return {x:route[i-1].x+(route[i].x-route[i-1].x)*f,z:route[i-1].z+(route[i].z-route[i-1].z)*f};
  };
}

function trialInputs(plan,scenario){
  if(!plan?.site||plan.site.world.name!=='Hotel service level / Linen run'||plan.site.world.width!==21||plan.site.world.depth!==14||plan.blocked||!plan.selected?.possible)throw Error('Use a reviewed, unblocked fictional hotel route for the camera exercise.');
  const route=plan.selected.clearanceRequired?plan.baseline:plan.current;
  const at=pathInterpolator(route.route);
  const periodMs=Math.max(500,Math.round(route.travelSeconds*1000/(count-1)));
  const cameras=spans.map(span=>({id:span.id,clockOffsetMs:span.offset,calibration:calibration(span)}));
  const frames=[],truth=[];
  for(let tick=0;tick<count;tick++){
    const tMs=tick*periodMs,fraction=tick/(count-1);
    // Two same-class simulated asset trajectories cross along the selected
    // planned route. The fixture's truth labels and positions are never given
    // to the association process. Contacts have small deterministic pixel noise.
    const other=at(1-fraction);
    const targets=[{id:'linen-robot',kind:'robot',...at(fraction),feature:[.18,.82]},
      {id:'other-robot',kind:'robot',x:other.x,z:Math.min(13.8,other.z+.4),feature:[.82,.18]}];
    truth.push({tMs,samples:targets.map(({id,kind,x,z})=>({id,kind,x,z}))});
    for(let k=0;k<spans.length;k++){
      const span=spans[k];
      if(scenario==='dropout'&&tick>=27&&tick<=31)continue;
      const detections=[];
      for(let j=0;j<targets.length;j++){
        const p=targets[j];
        if(p.x<span.start||p.x>span.end)continue;
        // A temporary single-view occlusion in a camera overlap makes the
        // other camera carry the track. The whole-rig dropout is separate.
        if(k===1&&j===0&&tick>=13&&tick<=15&&p.x>=6.5&&p.x<=8.8)continue;
        const uv=image(span,p).map((v,axis)=>v+.35*Math.sin((tick+1)*1.13+k*2.1+j*.8+axis*2.4));
        detections.push({kind:p.kind,uv,confidence:.9-.03*k,appearance:p.feature.map((v,axis)=>v+.008*Math.cos(tick*.7+j+k+axis))});
      }
      const jitter=((tick+2*k)%5)-2;
      const invalidClock=scenario==='dropout'&&tick===32&&k===1;
      frames.push({camera:span.id,timestampMs:tMs+span.offset+jitter+(invalidClock?180:0),arrivedAtMs:tMs+18+k*8,detections});
    }
  }
  const raw=trackMulticam({cameras,frames,tickCount:count,periodMs,windowMs:80,maxGapMs:periodMs*2.1,maxSpeedMps:Math.max(.8,plan.config.speed*2),fusionGateM:.45,ambiguityM:.06,featureGate:.35});
  return {cameras,truth,raw};
}

function traversal(ticks,start,goal){
  // Only measured positions inside the pickup zone seed the expected asset.
  // Reaching the goal with some other track is not delivery evidence.
  const first=ticks[0].samples.filter(p=>p.kind==='robot'&&dist(p,start)<=.35);
  const target=first.length===1?first[0].id:null;
  const pickupConfirmed=target!==null;
  const trackEvidence=[];let last=null,missingTicks=0,ambiguousTicks=0,maxGapSeconds=0,gapStart=null,crossCameraHandoffs=0;
  let handoffConfirmed=false,elapsedSeconds=null;
  for(const tick of ticks){
    if(tick.ambiguous)ambiguousTicks++;
    const p=tick.samples.find(p=>p.id===target);
    if(!p){
      if(gapStart===null)gapStart=tick.tMs;
      missingTicks++;
      trackEvidence.push({tMs:tick.tMs,trackId:null,x:null,z:null,cameras:[]});
      continue;
    }
    if(gapStart!==null){maxGapSeconds=Math.max(maxGapSeconds,(tick.tMs-gapStart)/1000);gapStart=null;}
    if(last&&p.cameras.some(c=>!last.cameras.includes(c)))crossCameraHandoffs++;
    last=p;
    trackEvidence.push({tMs:tick.tMs,trackId:p.id,x:round(p.x),z:round(p.z),cameras:p.cameras});
    if(!handoffConfirmed&&dist(p,goal)<=.35){handoffConfirmed=true;elapsedSeconds=tick.tMs/1000;}
  }
  if(gapStart!==null)maxGapSeconds=Math.max(maxGapSeconds,(ticks.at(-1).tMs+ticks[1].tMs-ticks[0].tMs-gapStart)/1000);
  const traversed=pickupConfirmed&&handoffConfirmed&&crossCameraHandoffs>=1&&!missingTicks&&!ambiguousTicks;
  return {continuity:{crossCameraHandoffs,ambiguousTicks,missingTicks,maxGapSeconds:round(maxGapSeconds)},trackEvidence,
    delivery:{pickupConfirmed,handoffConfirmed,elapsedSeconds:traversed?round(elapsedSeconds):null,confirmedTraversals:traversed?1:0}};
}

export function runHotelMulticamTrial(plan,{scenario='handoff'}={}){
  if(!['handoff','dropout'].includes(scenario))throw Error('Unknown hotel camera trial.');
  const {raw,cameras,truth}=trialInputs(plan,scenario);
  // Reference data is isolated from tracking and used for evaluation only.
  const score=scoreMulticam(raw.ticks,truth,{gateM:.6});
  const metrics=Object.fromEntries(Object.entries(score).map(([k,v])=>[k,v===null?null:round(v)]));
  const {continuity,trackEvidence,delivery}=traversal(raw.ticks,plan.site.world.start,plan.site.goal);
  const calibration={maxErrorM:round(Math.max(...cameras.map(c=>c.calibration.maxErrorM))),cameras:cameras.map(c=>({id:c.id,rmseM:round(c.calibration.rmseM)}))};
  const synchronization=raw.synchronization;
  const findings=[];
  if(continuity.missingTicks>0)findings.push('tracking-gap');
  if(continuity.ambiguousTicks>0)findings.push('ambiguous-association');
  if(!delivery.confirmedTraversals)findings.push('handoff-unconfirmed');
  if(synchronization.droppedFrames>0)findings.push('clock-mismatch');
  if(metrics.idf1<.8||metrics.idSwitches>0||metrics.positionRmseM===null||metrics.positionRmseM>.5||calibration.maxErrorM>.1)findings.push('metric-below-threshold');
  const payload={schema:'brainsnn.grace.hotel-multicam.v1',principal:'Grace',source:'simulation',planId:plan.id,receiptId:plan.receipt.receiptId,
    config:{...plan.config},floorSha256:spatialEngineHash(plan.site.world),simulationOnly:true,physicalValidated:false,hardwareCommands:false,
    scenario,cameraCount:cameras.length,calibration,synchronization,metrics,continuity,outcome:{status:findings.length?'hold':'complete',findings,delivery},trackEvidence};
  return {...payload,reportId:'multicam_'+spatialEngineHash(payload)};
}

/** A digest verifies content integrity, not authorship. The current plan
 * supplies the independent deterministic reconstruction for local review. */
export function verifyHotelMulticamReport(report,plan){
  try{
    if(!report||report.schema!=='brainsnn.grace.hotel-multicam.v1'||report.source!=='simulation'||report.principal!=='Grace'||
        report.simulationOnly!==true||report.physicalValidated!==false||report.hardwareCommands!==false||
        !/^multicam_[0-9a-f]{64}$/.test(report.reportId)||!Array.isArray(report.trackEvidence)||report.trackEvidence.length!==count||
        JSON.stringify(report).length>100000)return false;
    const {reportId,...payload}=report;
    if(reportId!=='multicam_'+spatialEngineHash(payload))return false;
    return !plan||runHotelMulticamTrial(plan,{scenario:report.scenario}).reportId===reportId;
  }catch{return false;}
}
