// Fixed camera, a single dominant vehicle, and one complete out-and-back cycle.
// The first hold and turnaround are hypotheses for pickup and drop. A moving
// region cannot establish contact, pallet mass or even the vehicle identity.
const tenth = x => Math.round(x * 10) / 10;
const median = a => a.sort((x,y) => x-y)[Math.floor(a.length/2)];
const distance = (a,b) => Math.hypot(a.x - b.x, a.y - b.y);
const center = b => ({x:b.x + b.w/2, y:b.y + b.h/2});
const uncertain = () => new Error('No clear pickup, drop and return. Use a fixed view of one complete move or mark the times manually.');

// Robust background over the clip. Work with small RGB frames so that a load
// can differ from the floor in color even when both have similar brightness.
function background(frames) {
  const source = Array.from({length:13}, (_,i) => frames[Math.floor((i+.5)*frames.length/13)]);
  const base = new Uint8Array(source[0].length);
  for (let i=0;i<base.length;i+=4) {
    for (let c=i;c<i+3;c++) base[c] = median(source.map(f => f[c]));
  }
  return base;
}

function components(frame, base, width, height) {
  // Ignore common exposure changes. A pan or cut usually changes most of
  // the frame and therefore cannot provide a reliable vehicle position.
  const offsets = [0,1,2].map(c => {
    const samples = [];
    for(let i=c;i<frame.length;i+=4*73) samples.push(frame[i]-base[i]);
    return median(samples);
  });
  const count = width*height, mask = new Uint8Array(count);
  let active = 0;
  for (let i=0,p=0;i<count;i++,p+=4) {
    if (Math.abs(frame[p]-base[p]-offsets[0])>32 ||
        Math.abs(frame[p+1]-base[p+1]-offsets[1])>32 ||
        Math.abs(frame[p+2]-base[p+2]-offsets[2])>32) {
      mask[i]=1;
      active++;
    }
  }
  if (active > count*.35) return [];

  // Group pixels across a one-pixel gap to tolerate compression and forks.
  const candidates = [], queue = new Uint16Array(count);
  for (let i=0;i<count;i++) {
    if (!mask[i]) continue;
    let size=1, left=width, top=height, right=0, bottom=0;
    mask[i]=0;
    queue[0]=i;
    for (let k=0;k<size;k++) {
      const x=queue[k]%width, y=Math.floor(queue[k]/width);
      left=Math.min(x,left); top=Math.min(y,top);
      right=Math.max(x,right); bottom=Math.max(y,bottom);
      for (let py=Math.max(y-2,0);py<=Math.min(height-1,y+2);py++) {
        for(let px=Math.max(x-2,0);px<=Math.min(width-1,x+2);px++) {
          const next=py*width+px;
          if(mask[next]) { mask[next]=0; queue[size++]=next; }
        }
      }
    }
    const w=right-left+1, h=bottom-top+1;
    if (w>=3 && h>=3 && size>=10 && size>=w*h*.12 && w*h<count*.45)
      candidates.push({x:left/width,y:top/height,w:w/width,h:h/height,size});
  }
  return candidates.sort((a,b) => b.size - a.size);
}

function track(frames, times, width, height) {
  const base = background(frames), tracks=[];
  let ambiguous=0, previous;
  for (let i=0;i<frames.length;i++) {
    const items = components(frames[i],base,width,height);
    if (!items.length) continue;
    if (items[1]?.size >= items[0].size*.7) ambiguous++;
    // Prefer continuity for equally plausible boxes. A pallet left at the
    // destination can remain visible after the larger truck drives away.
    const score = b => b.size/(1 + (previous ? Math.min(.5, 3*distance(center(b),previous)) : 0));
    const best = items.reduce((a,b) => score(a)>=score(b) ? a : b);
    previous = center(best);
    const {x,y,w,h} = best;
    tracks.push({timeSec:times[i],x,y,w,h});
  }
  if (tracks.length<.8*frames.length || ambiguous>frames.length*.28 ||
      tracks[0].timeSec!==times[0] || tracks.at(-1).timeSec!==times.at(-1)) throw uncertain();
  return {tracks, quality:(tracks.length-ambiguous*.5)/frames.length};
}

// Infer phases from displacement along the measured outbound direction.
// Scores express track quality and phase ambiguity, not probability of a lift.
export function motionTimeline(tracks, quality=1) {
  if (!Array.isArray(tracks) || tracks.length<12 ||
      !Number.isFinite(quality) || quality<0 || quality>1) throw uncertain();
  const points = tracks.map((b,i) => {
    if (!b || ![b.timeSec,b.x,b.y,b.w,b.h].every(Number.isFinite) ||
        b.x<0 || b.y<0 || b.w<=0 || b.h<=0 || b.x+b.w>1.00001 || b.y+b.h>1.00001 ||
        b.timeSec<0 || (i && tenth(b.timeSec)<=tenth(tracks[i-1].timeSec))) throw uncertain();
    return center(b);
  });
  const last = points.length-1;
  const times = tracks.map(b => tenth(b.timeSec));
  const span = times[last]-times[0];
  if (span<3 || span>3600 || times.some((t,i) => i && t-times[i-1] > 3.3*span/last)) throw uncertain();

  // Suppress isolated segmentation glitches without smoothing a real stop.
  const path = points.map((p,i) => !i || i===last ? p : {
    x:median([points[i-1].x,p.x,points[i+1].x]),
    y:median([points[i-1].y,p.y,points[i+1].y])
  });
  const origin=path[0], offsets=path.map(p => distance(p,origin));
  const extent=Math.max(...offsets), peak=offsets.indexOf(extent);
  if (extent<.13 || offsets[last]>.28*extent || peak<4 || peak>last-4) throw uncertain();
  const dx=path[peak].x-origin.x, dy=path[peak].y-origin.y;
  const pos=path.map(p => ((p.x-origin.x)*dx + (p.y-origin.y)*dy)/(extent*extent));
  let reverse=0;
  for (let i=1;i<=last;i++) {
    const delta = pos[i]-pos[i-1];
    if (Math.abs(delta)>.38 || distance(path[i],path[i-1])>extent*.46) throw uncertain();
    reverse += Math.max(0, i<=peak ? -delta : delta);
  }
  if (reverse>.35) throw uncertain(); // Several moves or an inconsistent track.

  const threshold = Math.min(.045,Math.max(.018,.009/extent));
  let pickup=0, arrive=peak, depart=peak;
  while (pickup<peak && Math.abs(pos[pickup+1])<=threshold) pickup++;
  while (arrive>0 && pos[arrive-1]>=1-threshold) arrive--;
  while (depart<last && pos[depart+1]>=1-threshold) depart++;
  if (pickup<1 || arrive-pickup<3 || depart-arrive<2 || last-depart<3) throw uncertain();
  // A three-frame median can flatten a sharp reversal into a false stop.
  // Require a stable interval in the raw locations at the far end as well.
  const plateau = Math.max(2,Math.ceil(last*.025));
  const raw = points.map(p => ((p.x-origin.x)*dx + (p.y-origin.y)*dy)/(extent*extent));
  let stopped=false;
  for (let i=arrive;i<=depart-plateau;i++) {
    const block=raw.slice(i,i+plateau+1);
    if (Math.max(...block)-Math.min(...block)<=threshold) stopped=true;
  }
  if (!stopped) throw uncertain();

  const actions=[];
  const score=quality*(1-reverse)*(1-.4*offsets[last]/extent);
  function append(label,from,to,weight) {
    if (to<=from || actions.length>=32) throw uncertain();
    actions.push({label,startSec:times[from],endSec:times[to],confidence:Math.round(100*weight*score)/100});
  }
  function travel(label,from,to) {
    let begin=from;
    // Interior plateaus only. Ignore small velocity changes and intervals
    // with too few frames to tell a real wait from a single duplicated frame.
    const dwell = Math.max(3,plateau);
    for (let i=from+1;i<to-dwell;i++) {
      if (pos[i]<.06 || pos[i]>.94) continue;
      let j=i;
      while(j+1<to && distance(path[j+1],path[i])<=Math.min(.012,extent*.022)) j++;
      if (j-i<dwell) continue;
      const observed=raw.slice(i,j+1);
      if (Math.max(...observed)-Math.min(...observed)>.025) continue;
      append(label,begin,i,.88);
      append('wait',i,j,.72);
      begin=j;
      i=j;
    }
    append(label,begin,to,.88);
  }
  append('pickup',0,pickup,.62);
  travel('loaded',pickup,arrive);
  append('drop',arrive,depart,.65);
  travel('return',depart,last);
  return actions;
}

function guard(signal) {
  if (signal?.aborted) throw new DOMException('Scan cancelled.','AbortError');
}

export function seek(video,time,signal) {
  guard(signal);
  if (!video.seeking && video.readyState>=2 && Math.abs(video.currentTime-time)<.001) return;
  return new Promise((resolve,reject) => {
    const finish = error => {
      clearTimeout(timer);
      video.removeEventListener('seeked',ready);
      video.removeEventListener('loadeddata',ready);
      video.removeEventListener('error',failed);
      signal?.removeEventListener('abort',cancel);
      if(error) reject(error); else resolve();
    };
    const failed = () => finish(new Error('Could not decode this frame. Try an H.264 clip or mark times manually.'));
    const cancel = () => finish(new DOMException('Scan cancelled.','AbortError'));
    const ready = () => {
      if (!video.seeking && video.readyState>=2 && Math.abs(video.currentTime-time)<.18) finish();
    };
    const timer=setTimeout(failed,3500);
    video.addEventListener('seeked',ready);
    video.addEventListener('loadeddata',ready);
    video.addEventListener('error',failed);
    signal?.addEventListener('abort',cancel,{once:true});
    try { video.currentTime=time; } catch { failed(); }
  });
}

// No uploads or persistent frames. The caller owns approval and any learning.
export async function labelVideo(video,{startSec=0,endSec=video.duration,signal,onProgress}={}) {
  guard(signal);
  if (![startSec,endSec,video.duration].every(Number.isFinite) || !video.videoWidth || !video.videoHeight ||
      startSec<0 || endSec>video.duration+.001 || endSec-startSec<3 || endSec-startSec>3600)
    throw new Error('Select one complete, playable move between 3 seconds and 1 hour.');
  const original=video.currentTime, source=video.src;
  const canvas=document.createElement('canvas');
  const scale=112/Math.max(video.videoWidth,video.videoHeight);
  const width=canvas.width=Math.max(32,Math.round(video.videoWidth*scale));
  const height=canvas.height=Math.max(32,Math.round(video.videoHeight*scale));
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  if (!ctx) throw new Error('Video analysis is unavailable. Mark the times manually.');
  const count=Math.min(120,Math.ceil((endSec-startSec)*4));
  const frames=[],times=[];
  video.pause();
  try {
    for (let i=0;i<=count;i++) {
      const time=startSec+(endSec-startSec)*i/count;
      await seek(video,Math.min(time,video.duration-.04),signal);
      // seeked can arrive before the decoder presents the new frame. Wait
      // through a paint to avoid measuring a repeated frame as a stop.
      await new Promise(resolve=>{
        const timer=setTimeout(resolve,75);
        requestAnimationFrame(()=>{clearTimeout(timer);resolve();});
      });
      guard(signal);
      ctx.drawImage(video,0,0,width,height);
      frames.push(ctx.getImageData(0,0,width,height).data);
      times.push(tenth(time));
      onProgress?.(i+1,count+1);
    }
    guard(signal);
    const {tracks,quality}=track(frames,times,width,height);
    return {method:'motion',tracks,actions:motionTimeline(tracks,quality)};
  } finally {
    frames.length=0;
    // Do not resurrect a discarded clip or seek a replacement.
    if (source===video.src && video.readyState>=1) {
      try { await seek(video,original); } catch { /* The clip may have been removed. */ }
    }
  }
}
