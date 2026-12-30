// A stationary camera gives silhouettes and contact-point hypotheses, not depth.
// Keep the selected RGB frame and the raw observations local to this scene.
import {seek} from './motion.mjs';

const evidence = new WeakMap();
const round = v => Math.round(v*1e4)/1e4 + 0;
const clamp = (v,min,max) => Math.max(min, Math.min(max,v));
const median = values => values.sort((a,b)=>a-b)[Math.floor(values.length/2)];
const valid = (v,min,max) => Number.isFinite(v) && v>=min && v<=max;
const check = (ok,message='Check the frame size and sampling times.') => {if(!ok) throw new Error(message);};
const foot = ({x,y,w,h}) => [x+w/2,y+h];
const dist = ([a,b],[c,d]) => Math.hypot(a-c,b-d);
const inside = ({x,y,w,h},u,v) => u>=x && u<x+w && v>=y && v<y+h;
const dims = (distance,aisle) => check(valid(distance,1,1000) && valid(aisle,.1,100),'Enter measured route and aisle dimensions in metres.');
const checkRect = r => check(r && valid(r.x,0,1) && valid(r.y,0,1) && valid(r.w,.0001,1-r.x+.00001) &&
  valid(r.h,.0001,1-r.y+.00001),'Select a region inside the image.');
const hex = rgb => '#'+rgb.map(v=>v.toString(16).padStart(2,'0')).join('');
const gap = (rgb,p,color) => Math.max(...color.map((c,i)=>Math.abs(rgb[4*p+i]-c)));
function sample(rgb,pixels) {
  const stride=Math.ceil(pixels.length/250);
  const subset=pixels.filter((_,i)=>!(i%stride));
  return [0,1,2].map(c=>median(subset.map(p=>rgb[4*p+c])));
}

// Boundaries are column envelopes, retaining concavities at the top and bottom.
// Interiors, backs and hidden surfaces remain inferred, including all extrusion.
function silhouette(frame,pixels,width,height) {
  let l=width,r=0,t=height,b=0;
  for(const p of pixels){
    const x=p%width,y=Math.floor(p/width);
    l=Math.min(l,x); r=Math.max(r,x+1); t=Math.min(t,y); b=Math.max(b,y+1);
  }
  const n=Math.min(r-l,32);
  const low=Array(n).fill(1),high=Array(n).fill(0);
  for(const p of pixels){
    const i=Math.floor((p%width-l)*n/(r-l)), y=Math.floor(p/width);
    low[i]=Math.min(low[i],(b-y-1)/(b-t));
    high[i]=Math.max(high[i],(b-y)/(b-t));
  }
  // Interpolate over interior gaps by joining the nearest supported columns.
  const edge=a=>[[0,round(a[0])],
    ...a.flatMap((v,i)=>low[i]<high[i] ? [[round((i+.5)/n),round(v)]]:[]),
    [1,round(a[n-1])]];
  const points=[...edge(low),...edge(high).reverse()];
  const profile=points.filter(([x,y],i)=>{
    const prev=points[(i+points.length-1)%points.length],next=points[(i+1)%points.length];
    return (prev[0]!==x || prev[1]!==y) && (prev[1]!==y || next[1]!==y);
  });
  const rect={x:l/width,y:t/height,w:(r-l)/width,h:(b-t)/height};
  return {rect,profile,color:hex(sample(frame,pixels))};
}

function components(mask,w,h) {
  const sets=[];
  for(let p=0;p<mask.length;p++){
    if(!mask[p]) continue;
    const pixels=[p];
    mask[p]=0;
    for(let i=0;i<pixels.length;i++){
      const q=pixels[i],x=q%w,y=Math.floor(q/w);
      for(let v=Math.max(0,y-1);v<=Math.min(y+1,h-1);v++)
        for(let u=Math.max(0,x-1);u<=Math.min(x+1,w-1);u++){
          const k=v*w+u;
          if(mask[k]) {mask[k]=0;pixels.push(k);}
        }
    }
    if(pixels.length>=Math.max(9,w*h*.0008)) sets.push(pixels);
  }
  return sets.sort((a,b)=>b.length-a.length);
}

function foreground(frame,base,w,h) {
  // Common exposure changes move the background too. Reject a pan or cut.
  const offsets=[0,1,2].map(c=>median(Array.from({length:Math.ceil(w*h/73)},(_,k)=>{
    const p=k*73*4+c;
    return frame[p]-base[p];
  })));
  const mask=new Uint8Array(w*h);
  let count=0;
  for(let p=0;p<w*h;p++){
    for(let c=0;c<3;c++) if(Math.abs(frame[4*p+c]-base[4*p+c]-offsets[c])>32){
      mask[p]=1; count++; break;
    }
  }
  if(count>w*h*.32) return null;
  return components(mask,w,h).slice(0,5).map(pixels=>({pixels,...silhouette(frame,pixels,w,h)}));
}

function overlap(a,b) {
  const intersection=Math.max(0,Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x))*
    Math.max(0,Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y));
  return intersection/Math.min(a.w*a.h,b.w*b.h);
}

// Strong, persistent colour regions can be racks, signage or other clutter.
// Leave their identity open for human review and never infer free space.
function staticRegions(base,w,h,observed) {
  const mask=new Uint8Array(w*h);
  for(let p=0;p<w*h;p++){
    const [r,g,b]=[base[4*p],base[4*p+1],base[4*p+2]];
    if(Math.max(r,g,b)-Math.min(r,g,b)>54) mask[p]=1;
  }
  return components(mask,w,h).filter(p=>p.length>=w*h*.004 && p.length<w*h*.25)
    .slice(0,12).map(p=>silhouette(base,p,w,h)).filter(({rect:r})=>
      r.x>0 && r.y>0 && r.x+r.w<1 && r.y+r.h<1 && r.w*r.h<.35 &&
      !observed.some(a=>overlap(r,a.rect)>.35)).slice(0,5);
}

function trace(items,times,dropSec,tracks) {
  let ambiguous=0;
  const samples=[];
  for(let i=0;i<items.length;i++){
    if(!items[i]?.length)continue;
    const t=times[i];
    const box=tracks.reduce((a,b)=>!a || Math.abs(b.timeSec-t)<Math.abs(a.timeSec-t)?b:a,null);
    // SAM may keep following the stationary load after the vehicle leaves.
    const hinted=box && (dropSec==null || t<=dropSec) && Math.abs(box.timeSec-t)<=(times.at(-1)-times[0])*1.5/(times.length-1);
    const score=item=>item.pixels.length*(1+(hinted?3*overlap(item.rect,box):0));
    const [a,b]=[...items[i]].sort((a,b)=>score(b)-score(a));
    if(b && score(b)>.75*score(a)) ambiguous++;
    samples.push({...a,i,t,box:hinted && overlap(a.rect,box)>.25 ? box : null, point:foot(a.rect)});
  }
  if(samples.length<items.length*.75 || ambiguous>items.length*.25 ||
    samples[0].i!==0 || samples.at(-1).i!==items.length-1) return null;
  const start=samples[0].point;
  const peak=samples.reduce((a,b)=>dist(start,b.point)>dist(start,a.point)?b:a);
  const span=dist(start,peak.point);
  if(span<.09 || dist(start,samples.at(-1).point)>.32*span || peak.i<2 || peak.i>=items.length-2) return null;
  const far=samples.filter(s=>dist(s.point,peak.point)<span*.13);
  const drop=dropSec??far.at(-1).t;
  if(!far.some(s=>Math.abs(s.t-drop)<=(times.at(-1)-times[0])*.18)) return null;
  let variation=0;
  const middle=[];
  for(let i=1;i<samples.length;i++){
    const s=samples[i];
    const delta=dist(samples[i-1].point,s.point)/span;
    if(delta>.57) return null;
    variation+=delta;
    if(s.t<drop && dist(s.point,start)>.18*span && dist(s.point,peak.point)>.18*span) middle.push(s);
  }
  if(variation>3.3 || !middle.length) return null;
  const score=s=>Math.abs(dist(s.point,start)/span-.5);
  return {samples,start,end:peak.point,drop,chosen:middle.sort((a,b)=>score(a)-score(b))[0]};
}

function movingParts(items,frames,run,w,h,method,warnings){
  const {chosen,end,start}=run;
  const {pixels,box}=chosen;
  const frame=frames[chosen.i];
  // Match the load that remains at the destination to the mid-carry region.
  // A long dwell can put the load in the temporal background. Compare
  // endpoint frames as well so such a load can still be separated.
  const residual=[...(foreground(frames.at(-1),frames[0],w,h)??[]),...items.at(-1)]
    .find(item=>dist(foot(item.rect),end)<Math.max(.5*chosen.rect.h,.2*dist(start,end)));
  let load=[];
  if(method==='sam-qwen' && box)load=pixels.filter(p=>inside(box,(p%w+.5)/w,(Math.floor(p/w)+.5)/h));
  const supported=()=>load.length>=Math.max(7,pixels.length*.06) && load.length<=pixels.length*.8;
  const sam=supported();
  if(!sam && residual){
    const color=sample(frames.at(-1),residual.pixels);
    load=pixels.filter(p=>gap(frame,p,color)<34);
  }
  // A rack or a shadow may have the same colour as the delivered carton.
  // Never bridge disjoint patches into a single payload contour.
  if(supported()){
    const mask=new Uint8Array(w*h);
    for(const p of load)mask[p]=1;
    const [patch]=components(mask,w,h);
    const loadMask=new Set(load);
    load=patch??[];
    if(supported()){
      const body=silhouette(frame,pixels.filter(p=>!loadMask.has(p)),w,h);
      const payload=silhouette(frame,load,w,h);
      if(patch.length<loadMask.size*.65 || patch.length<payload.rect.w*payload.rect.h*w*h*.45)
        warnings.push('Fragmented load outline. Check the frame or switch to a template and enter measured dimensions.');
      return [body,{...payload,source:sam?'video-sam':'video-motion'}];
    }
  }
  warnings.push('No separate load contour. The pallet is an inferred placeholder.');
  return [silhouette(frame,pixels,w,h),{source:'inferred',color:'#d8994b'}];
}

// A route length cannot rectify perspective. Default to a similarity transform
// from contact points, with a four-corner measured floor option below.
function approximate(w,h,start,end,distanceM) {
  const dx=(end[0]-start[0])*w,dy=(end[1]-start[1])*h;
  const k=distanceM/(dx*dx+dy*dy);
  return ([x,y])=>[k*((x-start[0])*w*dx+(y-start[1])*h*dy),k*((y-start[1])*h*dx-(x-start[0])*w*dy)];
}

function floorProjection(corners,distanceM,aisleM) {
  const reason='Mark four corners around a visible rectangle in order, starting at near pickup.';
  check(Array.isArray(corners) && corners.length===4 && corners.every(p=>Array.isArray(p) &&
    p.length===2 && p.every(n=>valid(n,0,1))),reason);
  const turns=corners.map(([x,y],i)=>{
    const [a,b]=corners[(i+1)%4],[c,d]=corners[(i+2)%4];
    return (a-x)*(d-y)-(b-y)*(c-x);
  });
  check(turns.every(v=>Math.abs(v)>.001 && v*turns[0]>0),reason);
  const rows=corners.flatMap(([u,v],i)=>{
    const x=i===0 || i===3 ? 0 : distanceM, z=i<2 ? aisleM/2 : -aisleM/2;
    return [[u,v,1,0,0,0,-u*x,-v*x,x],[0,0,0,u,v,1,-u*z,-v*z,z]];
  });
  // Solve the 8 coefficients of the image → floor homography with pivoting.
  for(let i=0;i<8;i++){
    let pivot=i;
    for(let j=i+1;j<8;j++)if(Math.abs(rows[j][i])>Math.abs(rows[pivot][i]))pivot=j;
    [rows[i],rows[pivot]]=[rows[pivot],rows[i]];
    check(Math.abs(rows[i][i])>1e-9,reason);
    rows[i]=rows[i].map(v=>v/rows[i][i]);
    for(let j=0;j<8;j++)if(j!==i)rows[j]=rows[j].map((v,k)=>v-rows[i][k]*rows[j][i]);
  }
  const [a,b,c,d,e,f,g,h]=rows.map(row=>row[8]);
  const den=([u,v])=>g*u+h*v+1;
  return point=>{
    const [u,v]=point;
    const x=(a*u+b*v+c)/den(point),z=(d*u+e*v+f)/den(point);
    check(den(point)*den(corners[0])>0 && Math.abs(x-distanceM/2)<distanceM*2 &&
      Math.abs(z)<Math.max(aisleM*3,distanceM),'The floor projection falls outside the scene. Check the selected corners and contact points.');
    return [x,z];
  };
}

function projectObject(item,data) {
  const {project,width:w,height:h,paths}=data;
  const {rect,kind}=item;
  const anchor=paths.get(item.id);
  check(anchor || rect,'Calibrate the recording before adding template objects.');
  const [u,v]=anchor?.[0].point??foot(rect);
  const [refU,refV]=anchor?.find(p=>p.reference)?.point??[u,v];
  // Horizontal image scale on the hypothesized floor. The camera is not
  // calibrated for vertical measurement, so every height is an estimate.
  const local=dist(project([refU,refV]),project([refU+.001,refV]))/.001;
  const width=rect ? clamp(rect.w*local,.05,50) : 1.2;
  const height=rect ? clamp(rect.h*h/w*local,.05,20) : .15;
  const depth=kind==='forklift' ? 1.2 : kind==='pallet' ? 1 : clamp(.4*width,.2,4);
  const pose=([x,z],y=0)=>{
    check(valid(x,-3000,3000) && valid(z,-3000,3000),'Region falls outside the study. Check the floor calibration.');
    return {x:round(x),y:round(y),z:round(z)};
  };
  const track=anchor?.map(({t,point,y})=>({t,...pose(project(point),y)}));
  return {...item,...pose(project([u,v]),anchor?.[0].y),width:round(width),height:round(height),depth:round(depth),
    ...(track?{track}:{})};
}

function build(scene,data) {
  const {width,height,paths,corners,run,warnings}=data;
  const {distanceM,aisleM}=scene;
  dims(distanceM,aisleM);
  const project=corners ? floorProjection(corners,distanceM,aisleM) :
    approximate(width,height,run?.start??[.1,.7],run?.end??[.9,.7],distanceM);
  const updated={...data,project,paths};
  const result={...scene,calibrated:!!corners,objects:scene.objects.map(o=>projectObject(o,updated)),
    warnings:[...warnings,corners?'Only floor contacts use the marked rectangle. Verify all dimensions.':
      'Approximate scale. Mark four measured floor corners to correct perspective.']};
  // Put the load on the measured route and stage the vehicle immediately
  // behind it. Their separation cannot be recovered from a side silhouette.
  const truck=result.objects.find(o=>o.id==='vehicle'), pallet=result.objects.find(o=>o.id==='pallet');
  if(truck && pallet){
    const shift=(truck.width+pallet.width)/2;
    truck.x=round(truck.x-shift);
    truck.track=truck.track.map(p=>({...p,x:round(p.x-shift)}));
    result.warnings.push('Vehicle offset and lifting motion are illustrative.');
  }
  evidence.set(result,updated);
  return result;
}

// The operator marks a measured rectangular aisle in the selected frame.
// No metric pose, friction, capacity or obstacle clearance is certified here.
export function calibrateScene(scene,corners,distanceM=scene.distanceM,aisleM=scene.aisleM) {
  const data=evidence.get(scene);
  check(data,'Open a recording to calibrate its scene.');
  return build({...scene,distanceM,aisleM},{...data,corners:corners??[]});
}

export function addRegion(scene,rect,label,kind='obstacle') {
  const data=evidence.get(scene);
  check(data,'Open a recording to mark objects.');
  checkRect(rect);
  check(typeof label==='string' && label.trim() && label.length<=100 && !/[\u0000-\u001f]/.test(label) &&
    ['obstacle','object','forklift','load','pallet','rack'].includes(kind),'Choose a label and an object type.');
  check(scene.objects.length<64,'Remove an object before adding another.');
  const {frame,width:w,height:h}=data;
  const pixels=[];
  for(let p=0;p<w*h;p++) if(inside(rect,(p%w+.5)/w,(Math.floor(p/w)+.5)/h))pixels.push(p);
  check(pixels.length>=9,'Mark a larger region.');
  // Retain the connected patch of similar colour covering the user's centre.
  const center=pixels.filter(p=>inside({
    x:rect.x+rect.w*.3,y:rect.y+rect.h*.3,w:rect.w*.4,h:rect.h*.4
  },(p%w+.5)/w,(Math.floor(p/w)+.5)/h));
  const color=sample(frame,center.length ? center : pixels);
  const mask=new Uint8Array(w*h);
  for(const p of pixels) if(gap(frame,p,color)<40) mask[p]=1;
  const [patch]=components(mask,w,h);
  const shape=silhouette(frame,patch?.length>=pixels.length*.35 ? patch : pixels,w,h);
  let n=1;
  while(scene.objects.some(o=>o.id==='region-'+n))n++;
  const item=projectObject({...shape,id:'region-'+n,label:label.trim(),kind,yaw:0,source:'video-region'},data);
  const result={...scene,objects:[...scene.objects,item]};
  evidence.set(result,data);
  return result;
}

export function extractScene({frames,width:w,height:h,times,distanceM,aisleM=4,tracks=[],method,dropSec}){
  dims(distanceM,aisleM);
  check(Number.isInteger(w) && Number.isInteger(h) && Math.min(w,h)>=16 && Math.max(w,h)<=512 &&
    Array.isArray(frames) && valid(frames.length,9,41) && frames.every(f=>
      (f instanceof Uint8Array || f instanceof Uint8ClampedArray) && f.length===w*h*4) &&
    Array.isArray(times) && times.length===frames.length && times.every((t,i)=>Number.isFinite(t) &&
      (i?t>times[i-1]:t>=0)) && valid(times.at(-1)-times[0],1,3600));
  const first=times[0],durationSec=times.at(-1)-first;
  check(dropSec==null || (Number.isFinite(dropSec) && first<dropSec && dropSec<times.at(-1)),'Set the drop inside the clip.');
  check(Array.isArray(tracks) && tracks.length<=121,'Check the video tracks.');
  tracks.forEach((box,i)=>{
    checkRect(box);
    check(Number.isFinite(box.timeSec) && box.timeSec>=0 && (!i || box.timeSec>tracks[i-1].timeSec),'Check the track times.');
  });
  const base=new Uint8Array(w*h*4);
  const refs=Array.from({length:9},(_,i)=>frames[Math.round((frames.length-1)*i/8)]);
  for(let p=0;p<w*h;p++)for(let c=4*p;c<4*p+3;c++)base[c]=median(refs.map(f=>f[c]));
  const items=frames.map(frame=>foreground(frame,base,w,h));
  const run=items.every(Boolean)?trace(items,times,dropSec,tracks):null;
  const index=run?.chosen.i??Math.floor(frames.length/2), frame=frames[index];
  const paths=new Map(), objects=[];
  const warnings=['Check proposed labels. Only visible outlines and colours come from pixels. Depth and hidden surfaces are inferred.'];
  if(run){
    const [body,payload]=movingParts(items,frames,run,w,h,method,warnings);
    const truck=run.samples.map(s=>({t:(s.t-first)/durationSec,point:s.point,y:0,reference:s===run.chosen}));
    // The vehicle footprint supplies the floor anchor for a raised load. Its
    // vertical position and separation are illustrative, never a sensor reading.
    const load=truck.map(({t,point,reference})=>({t,reference,point:first+t*durationSec>=run.drop ? run.end : point,
      y:first+t*durationSec>=run.drop ? 0 : .18}));
    paths.set('vehicle',truck);
    paths.set('pallet',load);
    objects.push({...body,id:'vehicle',kind:'forklift',label:'Forklift',source:'video-motion',yaw:0},
      {...payload,id:'pallet',kind:'pallet',label:'Pallet load',yaw:0});
    const project=approximate(w,h,run.start,run.end,distanceM);
    const regions=staticRegions(base,w,h,run.samples).filter(r=>project(foot(r.rect)).every(n=>Math.abs(n)<=3000));
    for(const [i,region] of regions.entries())objects.push({...region,id:'area-'+i,label:'Region '+(i+1),
      kind:'object',yaw:0,source:'video-region'});
    if(regions.length)warnings.push('Persistent colour patches may be background. Review each region.');
  }else warnings.unshift('No clear out-and-back motion. Mark objects manually or use one fixed camera with a full return.');
  return build({distanceM,aisleM,objects,durationSec,timeSec:times[index]},
    {width:w,height:h,frame,paths,run:run?{start:run.start,end:run.end}:null,warnings});
}

export async function reconstructVideo(video,{startSec=0,endSec=video.duration,signal,onProgress,...options}={}){
  const guard=()=>{
    if(signal?.aborted || source!==video.src) throw new DOMException('Scene scan cancelled.','AbortError');
  };
  const source=video.src, previous=video.currentTime;
  guard();
  check(valid(startSec,0,video.duration) && valid(endSec,startSec+1,Math.min(video.duration,startSec+3600)) &&
    video.videoWidth && video.videoHeight,'Choose a playable move between 1 second and 1 hour.');
  dims(options.distanceM,options.aisleM??4);
  const canvas=document.createElement('canvas');
  const ratio=Math.min(1,320/Math.max(video.videoWidth,video.videoHeight));
  const width=canvas.width=Math.round(video.videoWidth*ratio);
  const height=canvas.height=Math.round(video.videoHeight*ratio);
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  check(ctx && Math.min(width,height)>=16,'Unable to read this video.');
  const frames=[],times=[];
  video.pause();
  try{
    const n=25;
    for(let i=0;i<n;i++){
      const time=startSec+(endSec-startSec)*i/(n-1);
      const target=Math.min(time,video.duration-.04);
      // A seek can finish before the first frame reaches the compositor.
      // Re-prime the decoder on a neighbouring frame and return to the
      // requested time. Never interpret transparent pixels as stillness.
      let frame;
      for(let attempt=0;attempt<3;attempt++){
        if(attempt)await seek(video,target<.15?target+.1:target-.1,signal);
        await seek(video,target,signal);
        await new Promise(resolve=>{
          const timer=setTimeout(resolve,75);
          requestAnimationFrame(()=>{clearTimeout(timer);resolve();});
        });
        guard();
        ctx.clearRect(0,0,width,height);
        ctx.drawImage(video,0,0,width,height);
        frame=ctx.getImageData(0,0,width,height).data;
        if(frame.some((v,k)=>k%4===3&&v>0))break;
        frame=null;
      }
      check(frame,'No decoded pixels in a sampled frame. Try another video or export it as H.264.');
      frames.push(frame);
      times.push(time);
      onProgress?.(i+1,n);
      guard();
    }
    const scene=extractScene({...options,frames,times,width,height});
    ctx.putImageData(new ImageData(evidence.get(scene).frame,width,height),0,0);
    scene.preview=canvas.toDataURL('image/jpeg',.85);
    return scene;
  }finally{
    frames.length=0;
    canvas.width=canvas.height=0;
    if(source===video.src && video.readyState>=1){
      try{await seek(video,previous);}catch{/* Clip removed. */}
    }
  }
}
