// BrainSNN tactile processing. No control commands, external dependencies or network.
const core = (function touchCore() {
  const FRAME="brainsnn-tactile-frame/v1",PROFILE="brainsnn-tactile-profile/v1",CAPTURE="brainsnn-tactile-capture/v1",CONTEXT="brainsnn-sense-events/v1",MAX_FRAMES=10000,MAX_TAXELS=128;
  const id=x=>typeof x==="string"&&/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$/.test(x)&&!x.includes("..");
  const num=(x,a,b)=>Number.isFinite(x)&&x>=a&&x<=b;
  const integer=(x,a,b)=>Number.isSafeInteger(x)&&x>=a&&x<=b;
  const obj=x=>x!==null&&typeof x==="object"&&!Array.isArray(x);
  const check=(v,msg)=>{if(!v)throw Error(msg);};
  const origin=x=>x==="simulated"||x==="recorded";
  const median=a=>{const b=[...a].sort((x,y)=>x-y);return (b[(b.length-1)>>1]+b[b.length>>1])/2;};
  function normalizeProfile(p){
    check(obj(p)&&p.schema===PROFILE&&origin(p.origin)&&[p.id,p.robotId,p.deviceId,p.frameId].every(id),"Invalid tactile profile identity.");
    check(num(p.neighborM,.001,1)&&num(p.contactN,.001,1000)&&num(p.maxGapMs,1,10000),"Invalid tactile thresholds.");
    check(Array.isArray(p.taxels)&&p.taxels.length>=1&&p.taxels.length<=MAX_TAXELS,"Invalid taxel count.");
    const ids=new Set();
    const taxels=p.taxels.map(t=>{
      check(obj(t)&&id(t.id)&&!ids.has(t.id),"Duplicate or invalid taxel ID."); ids.add(t.id);
      check(Array.isArray(t.xyzM)&&t.xyzM.length===3&&t.xyzM.every(v=>num(v,-100,100)),"Invalid body-frame coordinates.");
      check(num(t.rawMin,-1e7,1e7)&&num(t.rawMax,-1e7,1e7)&&t.rawMax>t.rawMin&&num(t.baseline,t.rawMin,t.rawMax)&&num(t.loaded,t.rawMin,t.rawMax)&&t.baseline>t.rawMin&&t.baseline<t.rawMax&&t.loaded>t.rawMin&&t.loaded<t.rawMax,"Invalid calibration span.");
      const span=Math.abs(t.loaded-t.baseline);
      check(num(t.noiseRaw,0,1e6)&&span>Math.max(1,6*t.noiseRaw)&&num(t.referenceN,.001,10000)&&num(t.maxDriftRaw,0,span/2)&&t.maxDriftRaw>=3*t.noiseRaw,"Calibration does not resolve load from noise.");
      check(t.areaM2===null||num(t.areaM2,1e-8,1),"Invalid taxel area.");
      return {id:t.id,xyzM:[...t.xyzM],rawMin:t.rawMin,rawMax:t.rawMax,baseline:t.baseline,loaded:t.loaded,noiseRaw:t.noiseRaw,referenceN:t.referenceN,maxDriftRaw:t.maxDriftRaw,areaM2:t.areaM2};
    });
    check(new Set(taxels.map(t=>JSON.stringify(t.xyzM))).size===taxels.length,"Duplicate taxel position.");
    check(id(p.calibrationReference),"Missing calibration reference.");
    return {schema:PROFILE,origin:p.origin,id:p.id,robotId:p.robotId,deviceId:p.deviceId,frameId:p.frameId,calibrationReference:p.calibrationReference,neighborM:p.neighborM,contactN:p.contactN,maxGapMs:p.maxGapMs,taxels};
  }
  function calibrate(trials){
    check(obj(trials)&&trials.schema==="brainsnn-tactile-calibration/v1"&&Array.isArray(trials.taxels)&&trials.taxels.length<=MAX_TAXELS,"Invalid calibration trial file.");
    return normalizeProfile({...trials,schema:PROFILE,taxels:trials.taxels.map(t=>{
      for(const s of [t.unloaded,t.loadedSamples])check(Array.isArray(s)&&s.length>=5&&s.length<=2048&&s.every(v=>num(v,t.rawMin,t.rawMax)&&v>t.rawMin&&v<t.rawMax),"Calibration needs 5–2048 unsaturated samples per load.");
      const baseline=median(t.unloaded),loaded=median(t.loadedSamples);
      const mad=a=>median(a.map(x=>Math.abs(x-median(a))));
      const noiseRaw=Math.max(1,1.4826*mad(t.unloaded),1.4826*mad(t.loadedSamples));
      return {...t,baseline,loaded,noiseRaw};
    })});
  }
  function normalizeFrame(f,p){
    check(obj(f)&&f.schema===FRAME&&f.origin===p.origin&&f.deviceId===p.deviceId,"Frame source does not match profile.");
    check(integer(f.seq,0,Number.MAX_SAFE_INTEGER)&&integer(f.tMs,0,Number.MAX_SAFE_INTEGER),"Invalid frame sequence or clock.");
    check(Array.isArray(f.raw)&&f.raw.length===p.taxels.length,"Wrong taxel count.");
    const raw=f.raw.map((v,i)=>{const t=p.taxels[i];check(v===null||num(v,t.rawMin,t.rawMax),"Invalid ADC value.");return v;});
    check(f.tempC===undefined||f.tempC===null||num(f.tempC,-80,200),"Invalid temperature.");
    return {schema:FRAME,origin:f.origin,deviceId:f.deviceId,seq:f.seq,tMs:f.tMs,raw,tempC:f.tempC??null};
  }
  function appendFrame(frames,raw,p){
    check(frames.length<MAX_FRAMES,"Capture limit reached; save and begin a new capture.");
    const f=normalizeFrame(raw,p),last=frames[frames.length-1];
    check(!last||(f.seq>last.seq&&f.tMs>last.tMs),"Duplicate, reordered or reset frame clock.");
    frames.push(f);return f;
  }
  function normalizeContext(value,p,clockId){
    check(obj(value)&&value.schema===CONTEXT&&value.origin===p.origin&&value.robotId===p.robotId&&value.clockId===clockId,"Context must share robot, origin and clock.");
    check(Array.isArray(value.events)&&value.events.length<=10000,"Invalid context event count.");
    const seen=new Set();
    return {schema:CONTEXT,origin:p.origin,robotId:p.robotId,clockId,events:value.events.map(e=>{
      check(obj(e)&&id(e.id)&&!seen.has(e.id)&&["sight","hearing","smell","taste"].includes(e.sense)&&integer(e.tMs,0,Number.MAX_SAFE_INTEGER)&&id(e.referenceId)&&typeof e.label==="string"&&e.label.length<=200&&!/[\u0000-\u001f]/.test(e.label),"Invalid or duplicate context event.");
      seen.add(e.id);return {id:e.id,sense:e.sense,tMs:e.tMs,referenceId:e.referenceId,label:e.label};
    }).sort((a,b)=>a.tMs-b.tMs||a.id.localeCompare(b.id))};
  }
  function normalizeCapture(c){
    check(obj(c)&&c.schema===CAPTURE&&id(c.clockId)&&["authored","serial","ros2","mujoco","file"].includes(c.sourceKind),"Invalid tactile capture.");
    const profile=normalizeProfile(c.profile);
    check(c.origin===profile.origin&&(c.origin==="simulated"?["authored","mujoco","file"].includes(c.sourceKind):["serial","ros2","file"].includes(c.sourceKind)),"Mixed capture origin.");
    check(Array.isArray(c.frames)&&c.frames.length<=MAX_FRAMES,"Invalid capture frame count.");
    const frames=[];for(const f of c.frames)appendFrame(frames,f,profile);
    const unloaded=c.unloaded===undefined||c.unloaded===null?null:normalizeFrame(c.unloaded,profile);
    check(!unloaded||!frames.length||(unloaded.tMs<frames[0].tMs&&unloaded.seq<frames[0].seq),"Unloaded check must precede the capture.");
    const context=c.context==null?null:normalizeContext(c.context,profile,c.clockId);
    return {schema:CAPTURE,origin:c.origin,sourceKind:c.sourceKind,clockId:c.clockId,profile,unloaded,frames,context};
  }
  function driftCheck(p,unloaded){
    if(!unloaded)return p.taxels.map(()=>null);
    return p.taxels.map((t,i)=>{
      const v=unloaded.raw[i];return v!==null&&v>t.rawMin&&v<t.rawMax&&Math.abs(v-t.baseline)<=t.maxDriftRaw;
    });
  }
  function analyzeFrame(p,f,drift=p.taxels.map(()=>null)){
    const readings=p.taxels.map((t,i)=>{
      const v=f.raw[i], reason=v===null?"missing":v<=t.rawMin||v>=t.rawMax?"saturated":drift[i]===false?"drift":null;
      if(reason)return {id:t.id,xyzM:t.xyzM,forceN:null,pressurePa:null,active:false,quality:reason};
      const estimated=(v-t.baseline)/(t.loaded-t.baseline)*t.referenceN;
      // A one-point fit cannot qualify extrapolation beyond the known reference.
      if(estimated>t.referenceN*1.05)return {id:t.id,xyzM:t.xyzM,forceN:null,pressurePa:null,active:false,quality:"outside-calibration"};
      const forceN=Math.max(0,estimated), noiseN=t.noiseRaw/Math.abs(t.loaded-t.baseline)*t.referenceN;
      return {id:t.id,xyzM:t.xyzM,forceN,pressurePa:t.areaM2===null?null:forceN/t.areaM2,active:forceN>=Math.max(p.contactN,3*noiseN),quality:drift[i]===true?"baseline-checked":"provisional"};
    });
    const active=readings.filter(x=>x.active), remaining=new Set(active.map((_,i)=>i)),contacts=[];
    while(remaining.size){
      const first=remaining.values().next().value;remaining.delete(first);const queue=[first], members=[];
      for(let q=0;q<queue.length;q++){const i=queue[q];members.push(active[i]);for(const j of remaining){if(Math.hypot(...active[i].xyzM.map((v,k)=>v-active[j].xyzM[k]))<=p.neighborM){remaining.delete(j);queue.push(j);}}}
      const forceN=members.reduce((s,t)=>s+t.forceN,0);
      contacts.push({taxelIds:members.map(t=>t.id).sort(),forceN,centroidM:[0,1,2].map(k=>members.reduce((s,t)=>s+t.xyzM[k]*t.forceN,0)/forceN)});
    }
    const unknown=readings.filter(t=>t.forceN===null).length;
    return {seq:f.seq,tMs:f.tMs,readings,contacts,unknown,state:unknown?"incomplete":contacts.length?"contact":"no-contact-observed",forceN:readings.reduce((s,t)=>s+(t.forceN??0),0)};
  }
  function encodeSpikes(previous,current,p){
    if(!previous||current.tMs<=previous.tMs||current.tMs-previous.tMs>p.maxGapMs||current.seq!==previous.seq+1)return [];
    return current.readings.flatMap((x,i)=>{
      const y=previous.readings[i],t=p.taxels[i];
      if(x.forceN===null||y.forceN===null)return [];
      const threshold=Math.max(p.contactN/2,3*t.noiseRaw/Math.abs(t.loaded-t.baseline)*t.referenceN);
      const delta=x.forceN-y.forceN;return Math.abs(delta)>=threshold?[{taxelId:x.id,tMs:current.tMs,polarity:delta>0?"ON":"OFF",deltaN:delta}]:[];
    });
  }
  function fuseContext(c,f,windowMs=150){
    check(integer(windowMs,0,1000),"Invalid fusion window.");
    return (c.context?.events??[]).filter(e=>Math.abs(e.tMs-f.tMs)<=windowMs).map(e=>({...e,offsetMs:e.tMs-f.tMs}));
  }
  function summarizeWindow(c,start,end){
    check(integer(start,0,c.frames.length-1)&&integer(end,start,c.frames.length-1)&&end-start<=2000,"Choose a bounded capture window.");
    const rows=c.frames.slice(start,end+1),d=driftCheck(c.profile,c.unloaded),a=rows.map(f=>analyzeFrame(c.profile,f,d));
    check(rows.length>=3&&a.every(x=>!x.unknown)&&rows.every((r,i)=>!i||(r.seq===rows[i-1].seq+1&&r.tMs-rows[i-1].tMs<=c.profile.maxGapMs)),"Window has insufficient, missing, or discontinuous readings.");
    const durationMs=rows.at(-1).tMs-rows[0].tMs,meanN=a.reduce((s,r)=>s+r.forceN,0)/a.length,peakN=Math.max(...a.map(r=>r.forceN));
    const rmsRateNps=Math.sqrt(a.slice(1).reduce((s,r,i)=>s+((r.forceN-a[i].forceN)*1000/(r.tMs-a[i].tMs))**2,0)/(a.length-1));
    return {durationMs,meanN,peakN,rmsRateNps,rateHz:(a.length-1)*1000/durationMs,origin:c.origin,profileId:c.profile.id,baselineChecked:d.every(x=>x===true)};
  }
  function compareReference(features,bank,protocolId){
    check(obj(bank)&&bank.schema==="brainsnn-tactile-reference/v1"&&bank.origin===features.origin&&bank.profileId===features.profileId&&id(protocolId)&&bank.protocolId===protocolId&&id(bank.referenceId),"Reference set does not match acquisition protocol.");
    check(Array.isArray(bank.references)&&bank.references.length>=2&&bank.references.length<=128,"Need at least two independent labeled reference windows.");
    const keys=["meanN","peakN","rmsRateNps"];
    check(obj(bank.scales)&&keys.every(k=>num(bank.scales[k],1e-6,1e7)),"Invalid reference feature scales.");
    const distances=bank.references.map(r=>{
      check(obj(r)&&id(r.label)&&id(r.evidenceId)&&keys.every(k=>num(r[k],0,1e7))&&num(r.durationMs,1,1e7)&&num(r.rateHz,.01,10000),"Invalid labeled reference.");
      if(Math.abs(r.durationMs-features.durationMs)>features.durationMs*.1||Math.abs(r.rateHz-features.rateHz)>features.rateHz*.1)return null;
      return {label:r.label,evidenceId:r.evidenceId,distance:Math.hypot(...keys.map(k=>(r[k]-features[k])/bank.scales[k]))};
    }).filter(Boolean).sort((a,b)=>a.distance-b.distance);
    const best=distances[0],other=distances.find(d=>d.label!==best?.label);
    const accepted=Boolean(best&&other&&best.distance<=1&&other.distance-best.distance>=.5&&(features.origin==="simulated"||features.baselineChecked));
    return {label:accepted?best.label:null,status:accepted?"reference-similarity":"unknown",distances:distances.slice(0,5),qualification:"Not a material, slip, stiffness or safety classifier."};
  }
  function demo(){
    const profile=normalizeProfile({schema:PROFILE,origin:"simulated",id:"authored-24",robotId:"demo-robot",deviceId:"demo-skin",frameId:"demo-body",calibrationReference:"authored-linear-model",neighborM:.043,contactN:.5,maxGapMs:60,taxels:Array.from({length:24},(_,i)=>{const x=(i%6-2.5)*.04,y=(1.5-Math.floor(i/6))*.04;return {id:"T"+String(i+1).padStart(2,"0"),xyzM:[x,y,.075-.6*x*x],rawMin:0,rawMax:4095,baseline:1000,loaded:2000,noiseRaw:3,referenceN:10,maxDriftRaw:20,areaM2:null};})});
    const frame=(seq,tMs,raw)=>({schema:FRAME,origin:"simulated",deviceId:profile.deviceId,seq,tMs,raw});
    const unloaded=frame(0,0,profile.taxels.map(()=>1000));
    const frames=Array.from({length:180},(_,i)=>{const raw=profile.taxels.map(()=>1000);if(i>=25&&i<78){raw[7]=1500;raw[8]=1400;}if(i>=90&&i<155){raw[6]=1550;raw[7]=1350;raw[16]=1750;raw[17]=1350;}if(i>=155){raw[5]=4095;raw[20]=null;}return frame(i+1,(i+1)*20,raw);});
    const context={schema:CONTEXT,origin:"simulated",robotId:profile.robotId,clockId:"authored-clock",events:[{id:"demo-view",sense:"sight",tMs:600,referenceId:"authored-scene",label:"Authored hand near body"},{id:"demo-tap",sense:"hearing",tMs:600,referenceId:"authored-audio",label:"Authored tap cue"}]};
    return normalizeCapture({schema:CAPTURE,origin:"simulated",sourceKind:"authored",clockId:"authored-clock",profile,frames,unloaded,context});
  }
  function reviewAt(c,index){
    check(integer(index,0,c.frames.length-1),"No selected frame.");
    const d=driftCheck(c.profile,c.unloaded),f=c.frames[index],a=analyzeFrame(c.profile,f,d);
    const previous=index?analyzeFrame(c.profile,c.frames[index-1],d):null;
    return {schema:"brainsnn-touch-review/v1",origin:c.origin,robotId:c.profile.robotId,frameId:c.profile.frameId,profileId:c.profile.id,clockId:c.clockId,calibrationReference:c.profile.calibrationReference,unloadedCheck:c.unloaded?"declared-unloaded":"not-supplied",observation:a,spikes:encodeSpikes(previous,a,c.profile),correlatedEvents:fuseContext(c,f),mode:"review-only",recommendedAction:a.unknown?"Request fresh calibrated readings.":a.contacts.length?"Review contact and nearby evidence.":"No contact observed in this frame; not a clearance or safety decision.",qualification:c.origin==="simulated"?"Simulation only.":"Recorded source declaration; hardware identity, force accuracy and calibration not independently qualified."};
  }
  return {FRAME,PROFILE,CAPTURE,CONTEXT,MAX_FRAMES,normalizeProfile,calibrate,normalizeFrame,appendFrame,normalizeContext,normalizeCapture,driftCheck,analyzeFrame,encodeSpikes,fuseContext,summarizeWindow,compareReference,demo,reviewAt};
})();
export const {FRAME,PROFILE,CAPTURE,CONTEXT,MAX_FRAMES,normalizeProfile,calibrate,normalizeFrame,appendFrame,normalizeContext,normalizeCapture,driftCheck,analyzeFrame,encodeSpikes,fuseContext,summarizeWindow,compareReference,demo,reviewAt} = core;
