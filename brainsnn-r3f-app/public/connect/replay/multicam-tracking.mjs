/** Causal, model-agnostic association of calibrated floor contacts. No image
 * detector, simulator identities or ground truth is used by the tracker. */
const finite = Number.isFinite;
const distance = (a,b) => Math.hypot(a.x-b.x,a.z-b.z);
const validPoint = p => p && finite(p.x) && finite(p.z) && Math.abs(p.x)<=10000 && Math.abs(p.z)<=10000;
const validVector = p => Array.isArray(p) && p.length===2 && p.every(finite);
const reject = message => { throw Error(message); };

// Fit a projective pixel-to-floor transform from controls. Fix h33=1,
// solve the overdetermined system with normalized image coordinates, and
// evaluate independent held-out controls separately from the fit.
export function fitFloorCalibration(controls, heldOut) {
  if (!Array.isArray(controls) || controls.length<4 || controls.length>64 || !Array.isArray(heldOut) || !heldOut.length || heldOut.length>64 ||
      [...controls,...heldOut].some(p=>!validVector(p.uv) || !validPoint(p.floor))) reject('Supply four or more image/floor controls and separate held-out points.');
  const center=[0,0];
  for (const p of controls) for (let i=0;i<2;i++) center[i]+=p.uv[i]/controls.length;
  const scale=Math.max(...controls.map(({uv})=>Math.hypot(uv[0]-center[0],uv[1]-center[1])));
  if (!(scale>1e-3)) reject('Calibration controls do not span the image.');
  const normal=Array.from({length:8},()=>Array(9).fill(0));
  const add=(row,value)=>{for(let i=0;i<8;i++){for(let j=0;j<8;j++) normal[i][j]+=row[i]*row[j];normal[i][8]+=row[i]*value;}};
  for(const {uv,floor:{x,z}} of controls){
    const u=(uv[0]-center[0])/scale,v=(uv[1]-center[1])/scale;
    add([u,v,1,0,0,0,-x*u,-x*v],x);
    add([0,0,0,u,v,1,-z*u,-z*v],z);
  }
  for(let i=0;i<8;i++){
    let pivot=i;
    for(let j=i+1;j<8;j++) if(Math.abs(normal[j][i])>Math.abs(normal[pivot][i])) pivot=j;
    if(Math.abs(normal[pivot][i])<1e-9) reject('Degenerate floor calibration controls.');
    [normal[i],normal[pivot]]=[normal[pivot],normal[i]];
    const divisor=normal[i][i];for(let j=i;j<9;j++) normal[i][j]/=divisor;
    for(let row=0;row<8;row++) if(row!==i){const f=normal[row][i];for(let j=i;j<9;j++) normal[row][j]-=f*normal[i][j];}
  }
  const h=normal.map(row=>row[8]);
  const model={type:'homography',center,scale,h};
  const errors=heldOut.map(({uv,floor})=>distance(projectFloorContact(model,uv),floor));
  return {...model,rmseM:Math.sqrt(errors.reduce((sum,e)=>sum+e*e,0)/errors.length),maxErrorM:Math.max(...errors)};
}

/** Equidistant fisheye inversion and ray/ground intersection. Rotation maps
 * world XYZ to camera coordinates. A known metric similarity can map an
 * estimated reconstruction frame into the measurement frame. */
export function projectFloorContact(calibration,uv){
  if(!validVector(uv)) reject('Expected a finite pixel contact.');
  if(calibration.type==='homography'){
    const {center,scale,h}=calibration;
    if(!validVector(center)||!finite(scale)||scale<=0||!Array.isArray(h)||h.length!==8||!h.every(finite)) reject('Invalid floor calibration.');
    const u=(uv[0]-center[0])/scale,v=(uv[1]-center[1])/scale,d=h[6]*u+h[7]*v+1;
    if(Math.abs(d)<1e-9) return null;
    const point={x:(h[0]*u+h[1]*v+h[2])/d,z:(h[3]*u+h[4]*v+h[5])/d};
    return validPoint(point)?point:null;
  }
  if(calibration.type!=='equidistant') reject('Unknown floor calibration model.');
  const {fx,fy,cx,cy,rotation,center,similarity,radiusLimitPx}=calibration;
  if(![fx,fy,cx,cy,radiusLimitPx].every(finite)||fx<=0||fy<=0||radiusLimitPx<=0||
      !Array.isArray(rotation)||rotation.length!==3||rotation.some(row=>!Array.isArray(row)||row.length!==3||!row.every(finite))||
      !Array.isArray(center)||center.length!==3||!center.every(finite)||center[2]<=0) reject('Invalid fisheye calibration.');
  if(Math.hypot(uv[0]-cx,uv[1]-cy)>radiusLimitPx) return null;
  const u=(uv[0]-cx)/fx,v=(uv[1]-cy)/fy,theta=Math.hypot(u,v);
  if(theta>=Math.PI/2) return null;
  const k=theta===0?1:Math.sin(theta)/theta;
  const ray=[k*u,k*v,Math.cos(theta)];
  const world=rotation.map((_,i)=>rotation.reduce((sum,row,j)=>sum+row[i]*ray[j],0));
  if(world[2]>=-1e-8) return null;
  const t=-center[2]/world[2], x=center[0]+t*world[0], z=center[1]+t*world[1];
  let point={x,z};
  if(similarity){
    if(!Array.isArray(similarity)||similarity.length!==6||!similarity.every(finite)) reject('Invalid metric similarity.');
    const [a,b,c,d,e,f]=similarity;point={x:a*x+b*z+c,z:d*x+e*z+f};
  }
  return validPoint(point)?point:null;
}

// Rectangular minimum-cost one-to-one assignment, with finite costs.
// Transpose/pad by unmatched penalty at the caller to permit missing rows.
function assignment(cost){
  const n=cost.length;if(!n)return [];
  const m=cost[0].length;if(!m)return [];
  if(n>m) return assignment(Array.from({length:m},(_,j)=>cost.map(row=>row[j]))).map(([i,j])=>[j,i]);
  const u=Array(n+1).fill(0),v=Array(m+1).fill(0),p=Array(m+1).fill(0),way=Array(m+1).fill(0);
  for(let i=1;i<=n;i++){
    p[0]=i;let j0=0;const min=Array(m+1).fill(Infinity),used=Array(m+1).fill(false);
    do{
      used[j0]=true;const i0=p[j0];let delta=Infinity,j1=0;
      for(let j=1;j<=m;j++)if(!used[j]){
        const c=cost[i0-1][j-1]-u[i0]-v[j];if(c<min[j]){min[j]=c;way[j]=j0;}
        if(min[j]<delta){delta=min[j];j1=j;}
      }
      for(let j=0;j<=m;j++) if(used[j]){u[p[j]]+=delta;v[j]-=delta;}else min[j]-=delta;
      j0=j1;
    }while(p[j0]!==0);
    do{const j1=way[j0];p[j0]=p[j1];j0=j1;}while(j0);
  }
  return p.slice(1).flatMap((i,j)=>i?[[i-1,j]]:[]);
}
function matchCosts(cost,limit){
  const n=cost.length,m=cost[0]?.length??0;
  if(!n||!m)return [];
  const unmatched=(Math.max(1,limit)+1)*(n+1);
  return assignment(cost.map(row=>[...row.map(v=>Number.isFinite(v)&&v<=limit?v:unmatched*(n+1)),...Array(n).fill(unmatched)]))
    .filter(([i,j])=>j<m&&finite(cost[i][j])&&cost[i][j]<=limit);
}
const featureDistance=(a,b)=>Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.length>0?
  Math.sqrt(a.reduce((sum,x,i)=>sum+(x-b[i])**2,0)):null;
const uncertainty=(a,b)=>Math.hypot(a.uncertainty??0,b.uncertainty??0);
const compatible=(a,b,gate,featureGate)=>a.kind===b.kind&&distance(a,b)<=gate+Math.min(.55,uncertainty(a,b))&&(featureDistance(a.appearance,b.appearance)??0)<=featureGate;

/** Fuse mutually supported contacts, at most one detection per camera per
 * cluster. Ambiguous same-class nearest contacts are suppressed, not merged. */
function fuse(contacts,{fusionGateM,ambiguityM,featureGate,projectionTolerancePx}){
  const clusters=contacts.map((p,i)=>({members:[p],indices:[i]}));
  const edges=[],ambiguous=new Set();
  const best=contacts.map((a,i)=>{
    const groups=new Map();
    contacts.forEach((b,j)=>{if(i===j||a.camera===b.camera||!compatible(a,b,fusionGateM,featureGate))return;
      const cost=distance(a,b)+(featureDistance(a.appearance,b.appearance)??0)*.4;
      if(!groups.has(b.camera))groups.set(b.camera,[]);groups.get(b.camera).push({j,cost});});
    const choices=new Map();
    for(const [camera,rows] of groups){rows.sort((a,b)=>a.cost-b.cost||a.j-b.j);
      if(rows.length>1&&rows[1].cost-rows[0].cost<ambiguityM){ambiguous.add(i);for(const row of rows.filter(row=>row.cost-rows[0].cost<ambiguityM))ambiguous.add(row.j);}
      else choices.set(camera,rows[0]);}
    return choices;
  });
  contacts.forEach((a,i)=>{for(const {j,cost} of best[i].values())if(i<j&&best[j].get(a.camera)?.j===i)edges.push({i,j,cost});});
  edges.sort((a,b)=>a.cost-b.cost||a.i-b.i||a.j-b.j);
  for(const {i,j} of edges){
    if(ambiguous.has(i)||ambiguous.has(j))continue;
    const a=clusters.find(c=>c.indices.includes(i)),b=clusters.find(c=>c.indices.includes(j));
    if(a===b||!a.members.every(x=>b.members.every(y=>x.camera!==y.camera&&compatible(x,y,fusionGateM,featureGate))))continue;
    a.members.push(...b.members);a.indices.push(...b.indices);clusters.splice(clusters.indexOf(b),1);
  }
  const fused=clusters.filter(c=>c.indices.every(i=>!ambiguous.has(i))).map(({members})=>{
    const weight=p=>projectionTolerancePx?p.confidence/(.1**2+(p.uncertainty??.1)**2):p.confidence;
    const mass=members.reduce((sum,p)=>sum+weight(p),0);
    const mean=key=>members.reduce((sum,p)=>sum+p[key]*weight(p),0)/mass;
    const known=members.filter(p=>p.appearance);const features=known.filter(p=>p.appearance.length===known[0]?.appearance.length);
    const featureMass=features.reduce((sum,p)=>sum+p.confidence,0);
    const meanFeature=features.length?features[0].appearance.map((_,i)=>features.reduce((sum,p)=>sum+p.appearance[i]*p.confidence,0)/featureMass):null;
    const norm=meanFeature&&meanFeature.length>2?Math.hypot(...meanFeature):1;
    const appearance=norm>0&&meanFeature?meanFeature.map(v=>Math.min(1,v/norm)):null;
    return {kind:members[0].kind,x:mean('x'),z:mean('z'),appearance,cameras:members.map(p=>p.camera).sort(),confidence:Math.max(...members.map(p=>p.confidence))};
  });
  return {contacts:fused,ambiguous:ambiguous.size};
}

/** Process only frames arriving by the tick's bounded deadline. Correct
 * known clock offsets before grouping. Source frames are never reused. */
export function trackMulticam({cameras,frames,tickCount,periodMs,windowMs=80,fusionGateM=.65,ambiguityM=.08,featureGate=.35,maxGapMs=2500,maxSpeedMps=2.4,minConfidence=.4,projectionTolerancePx=0}){
  if(!Array.isArray(cameras)||cameras.length<2||cameras.length>8||new Set(cameras.map(c=>c.id)).size!==cameras.length||
      cameras.some(c=>typeof c.id!=='string'||!/^[-\w]{1,24}$/.test(c.id)||!finite(c.clockOffsetMs)||Math.abs(c.clockOffsetMs)>60000)||
      !Number.isSafeInteger(tickCount)||tickCount<2||tickCount>3600||!finite(periodMs)||periodMs<100||periodMs>600000||
      !finite(windowMs)||windowMs<=0||windowMs>=periodMs/2||!Array.isArray(frames)||frames.length>tickCount*cameras.length*2||
      ![fusionGateM,ambiguityM,featureGate,maxGapMs,maxSpeedMps,minConfidence,projectionTolerancePx].every(finite)||fusionGateM<=0||ambiguityM<0||featureGate<0||maxGapMs<periodMs||maxSpeedMps<=0||minConfidence<=0||minConfidence>1||projectionTolerancePx<0||projectionTolerancePx>20) reject('Invalid bounded multi-camera trial settings.');
  const mapping=new Map(cameras.map(c=>[c.id,c]));const bins=Array.from({length:tickCount},()=>new Map());
  let droppedFrames=0,maxSkewMs=0,acceptedFrames=0;
  for(const frame of [...frames].sort((a,b)=>a.arrivedAtMs-b.arrivedAtMs)){
    const camera=mapping.get(frame.camera);
    if(!camera||!finite(frame.timestampMs)||!finite(frame.arrivedAtMs)||!Array.isArray(frame.detections)||frame.detections.length>128||frame.detections.some(d=>
      typeof d.kind!=='string'||!/^[-\w]{1,24}$/.test(d.kind)||!validVector(d.uv)||!finite(d.confidence)||d.confidence<0||d.confidence>1||
      (d.appearance!==undefined&&(!Array.isArray(d.appearance)||d.appearance.length<2||d.appearance.length>512||d.appearance.some(v=>!finite(v)||v<0||v>1))))) reject('Invalid bounded camera frame.');
    const corrected=frame.timestampMs-camera.clockOffsetMs,tick=Math.round(corrected/periodMs),skew=Math.abs(corrected-tick*periodMs);
    if(tick<0||tick>=tickCount||skew>windowMs||frame.arrivedAtMs<corrected||frame.arrivedAtMs>tick*periodMs+windowMs||bins[tick].has(camera.id)){droppedFrames++;continue;}
    bins[tick].set(camera.id,frame);acceptedFrames++;maxSkewMs=Math.max(maxSkewMs,skew);
  }
  let nextId=1,tracks=[],missingCameraFrames=0,crossCameraHandoffs=0;
  const ticks=[];
  for(let tick=0;tick<tickCount;tick++){
    const tMs=tick*periodMs;const framesAtTick=bins[tick];missingCameraFrames+=cameras.length-framesAtTick.size;
    const contacts=[];
    for(const [id,frame] of [...framesAtTick].sort(([a],[b])=>a.localeCompare(b)))for(const detection of frame.detections){
      if(detection.confidence<minConfidence)continue;
      const model=mapping.get(id).calibration;
      const point=projectFloorContact(model,detection.uv);
      if(point){
        // Propagate a caller-declared image-contact tolerance into metric floor sensitivity;
        // this is a bounded geometric estimate, not a measured statistical covariance.
        let uncertainty=0;
        if(projectionTolerancePx){
          const [u,v]=detection.uv, delta=projectionTolerancePx;
          const du=[projectFloorContact(model,[u+delta,v]),projectFloorContact(model,[u-delta,v])].filter(Boolean).map(p=>distance(point,p));
          const dv=[projectFloorContact(model,[u,v+delta]),projectFloorContact(model,[u,v-delta])].filter(Boolean).map(p=>distance(point,p));
          const dx=du.length?Math.max(...du):.6,dz=dv.length?Math.max(...dv):.6;
          uncertainty=Math.min(.6,Math.hypot(dx,dz)/Math.SQRT2);
        }
        contacts.push({...point,uncertainty,kind:detection.kind,appearance:detection.appearance??null,confidence:detection.confidence,camera:id});
      }
    }
    if(contacts.length>256)reject('Too many floor contacts in one synchronized tick.');
    const combined=fuse(contacts,{fusionGateM,ambiguityM,featureGate,projectionTolerancePx});
    const observations=combined.contacts;tracks=tracks.filter(t=>tMs-t.tMs<=maxGapMs);
    const cost=tracks.map(t=>observations.map(p=>{
      if(t.kind!==p.kind)return Infinity;
      const seconds=(tMs-t.tMs)/1000;
      // A stale track is less reliable than one just seen. Penalize elapsed
      // ticks instead of letting its widening motion gate steal new contacts.
      const missed=Math.max(0,(tMs-t.tMs)/periodMs-1);
      const gate=.45+maxSpeedMps*seconds*.75;
      const predicted={x:t.x+t.vx*seconds,z:t.z+t.vz*seconds};
      const error=distance(predicted,p),feature=featureDistance(t.appearance,p.appearance);
      return error<=gate&&distance(t,p)<=.45+maxSpeedMps*seconds&&(feature===null||feature<=featureGate)
        ?error+.4*(feature??0)+.14*missed:Infinity;
    }));
    // Suppress near-ties on either side. A delayed observation never changes
    // an earlier association, and no fabricated samples fill a lost interval.
    const ambiguousRows=new Set(),ambiguousCols=new Set();
    function competing(values){const ranked=values.map((v,i)=>({v,i})).filter(x=>finite(x.v)).sort((a,b)=>a.v-b.v||a.i-b.i);
      return ranked.length>1&&ranked[1].v-ranked[0].v<ambiguityM?ranked.filter(x=>x.v-ranked[0].v<ambiguityM).map(x=>x.i):[];}
    cost.forEach((row,i)=>{const rivals=competing(row);if(rivals.length){ambiguousRows.add(i);rivals.forEach(j=>ambiguousCols.add(j));}});
    observations.forEach((_,j)=>{const rivals=competing(cost.map(row=>row[j]));if(rivals.length){ambiguousCols.add(j);rivals.forEach(i=>ambiguousRows.add(i));}});
    const gated=cost.map((row,i)=>row.map((v,j)=>ambiguousRows.has(i)||ambiguousCols.has(j)?Infinity:v));
    const maxCost=.5+maxSpeedMps*maxGapMs/1000;
    const pairs=matchCosts(gated,maxCost);const used=new Set();const samples=[];
    for(const [i,j] of pairs){const t=tracks[i],p=observations[j],seconds=(tMs-t.tMs)/1000;
      if(p.cameras.some(cam=>!t.cameras.includes(cam)))crossCameraHandoffs++;
      const dx=(p.x-t.x)/seconds,dz=(p.z-t.z)/seconds;
      const speed=Math.hypot(dx,dz),ratio=speed>maxSpeedMps?maxSpeedMps/speed:1;
      let appearance=p.appearance??t.appearance;
      if(p.appearance?.length>2&&t.appearance?.length===p.appearance.length){
        const blend=p.appearance.map((v,k)=>.4*v+.6*t.appearance[k]);
        const norm=Math.hypot(...blend);if(norm>0)appearance=blend.map(v=>Math.min(1,v/norm));
      }
      const weight=t.observations===1?1:.45;
      const updated={...p,appearance,id:t.id,tMs,observations:t.observations+1,
        vx:t.vx*(1-weight)+dx*ratio*weight,vz:t.vz*(1-weight)+dz*ratio*weight};tracks[i]=updated;used.add(j);samples.push(updated);
    }
    observations.forEach((p,j)=>{if(used.has(j)||ambiguousCols.has(j))return;
      const t={...p,id:`track-${nextId++}`,tMs,vx:0,vz:0,observations:1};tracks.push(t);samples.push(t);});
    if(tracks.length>256) reject('Too many active tracks.');
    ticks.push({tMs,ambiguous:combined.ambiguous+ambiguousRows.size+ambiguousCols.size,cameraIds:[...framesAtTick.keys()].sort(),samples:samples.map(({id,kind,x,z,cameras,confidence})=>({id,kind,x,z,cameras,confidence}))});
  }
  return {ticks,crossCameraHandoffs,synchronization:{windowMs,maxSkewMs,acceptedFrames,droppedFrames,missingCameraFrames}};
}

/** Independent truth is supplied only after association. The IDF1 numerator
 * uses one global matching of predicted identities to reference identities. */
export function scoreMulticam(ticks,truth,{gateM=.6}={}){
  if(!Array.isArray(ticks)||!Array.isArray(truth)||ticks.length!==truth.length||ticks.length>3600||!finite(gateM)||gateM<=0)reject('Matching reference timestamps are required.');
  let truthSamples=0,predictedSamples=0,matchedSamples=0,idSwitches=0,sumSquared=0;
  const counts=new Map(),truthIds=new Set(),predIds=new Set(),previous=new Map();
  for(let i=0;i<ticks.length;i++){
    const predicted=ticks[i].samples,reference=truth[i].samples;
    if(ticks[i].tMs!==truth[i].tMs||!Array.isArray(reference)||!Array.isArray(predicted)||reference.length>256||predicted.length>256||
      [...reference,...predicted].some(p=>!validPoint(p)||typeof p.id!=='string'||typeof p.kind!=='string')||new Set(reference.map(p=>p.id)).size!==reference.length||new Set(predicted.map(p=>p.id)).size!==predicted.length)reject('Invalid independent tracking reference.');
    truthSamples+=reference.length;predictedSamples+=predicted.length;
    reference.forEach(p=>truthIds.add(p.id));predicted.forEach(p=>predIds.add(p.id));
    const cost=reference.map(a=>predicted.map(b=>a.kind===b.kind?distance(a,b):Infinity));
    for(const [r,p] of matchCosts(cost,gateM)){
      const a=reference[r],b=predicted[p];matchedSamples++;sumSquared+=cost[r][p]**2;
      if(previous.has(a.id)&&previous.get(a.id)!==b.id)idSwitches++;previous.set(a.id,b.id);
      if(!counts.has(a.id))counts.set(a.id,new Map());const row=counts.get(a.id);row.set(b.id,(row.get(b.id)??0)+1);
    }
  }
  const a=[...truthIds],b=[...predIds];
  // A trial of 3600 frames can fragment into many new IDs. Zero columns
  // cannot contribute to IDTP; discard them before the global assignment.
  const useful=b.filter(id=>a.some(key=>counts.get(key)?.has(id)));
  const weights=a.map(id=>useful.map(key=>counts.get(id)?.get(key)??0));
  const maximum=weights.reduce((largest,row)=>row.reduce((m,x)=>Math.max(m,x),largest),0);
  const idTruePositiveSamples=assignment(weights.map(row=>row.map(v=>maximum-v))).reduce((sum,[i,j])=>sum+weights[i][j],0);
  return {idf1:truthSamples+predictedSamples?2*idTruePositiveSamples/(truthSamples+predictedSamples):0,idSwitches,
    positionRmseM:matchedSamples?Math.sqrt(sumSquared/matchedSamples):null,precision:predictedSamples?matchedSamples/predictedSamples:0,
    recall:truthSamples?matchedSamples/truthSamples:0,truthSamples,matchedSamples,missedSamples:truthSamples-matchedSamples,
    falsePositiveSamples:predictedSamples-matchedSamples,idTruePositiveSamples};
}
