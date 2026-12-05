// VP8 is one video track with no frame reordering. Store explicit path timestamps
// in a WebM container, independent of how long rendering takes on this device.
const fps=15;
const endHoldMs=333;
const text=new TextEncoder();
function bytes(integer) {
  const result=[];
  do {result.unshift(integer%256);integer=Math.floor(integer/256);} while(integer>0);
  return Uint8Array.from(result);
}
function sizeField(length) {
  let width=1;
  while(length>=2**(7*width)-1)width++;
  const result=new Uint8Array(width);
  for(let i=width-1;i>=0;i--){result[i]=length%256;length=Math.floor(length/256);}
  result[0]|=1<<(8-width);
  return result;
}
function element(id,parts) {
  const content=new Blob(parts);
  return new Blob([bytes(id),sizeField(content.size),content]);
}
const number=(id,n)=>element(id,[bytes(n)]);
const string=(id,s)=>element(id,[text.encode(s)]);
function webmVP8(chunks,width,height,durationMs) {
  const header=element(0x1a45dfa3,[number(0x4286,1),number(0x42f7,1),number(0x42f2,4),number(0x42f3,8),
    string(0x4282,'webm'),number(0x4287,4),number(0x4285,2)]);
  const duration=new DataView(new ArrayBuffer(8));duration.setFloat64(0,durationMs);
  const info=element(0x1549a966,[number(0x2ad7b1,1000000),element(0x4489,[duration]),string(0x4d80,'BrainSNN'),string(0x5741,'BrainSNN')]);
  const track=element(0x1654ae6b,[element(0xae,[number(0xd7,1),number(0x73c5,1),number(0x83,1),number(0x9c,0),
    string(0x86,'V_VP8'),number(0x23e383,Math.round(1e9/fps)),element(0xe0,[number(0xb0,width),number(0xba,height)])])]);
  const clusters=[];
  let blocks=[],base=0;
  for(const chunk of chunks) {
    if(chunk.key||!blocks.length){
      if(blocks.length)clusters.push(element(0x1f43b675,blocks));
      base=chunk.ms;blocks=[number(0xe7,base)];
    }
    const offset=chunk.ms-base;
    if(offset<0||offset>32767)throw Error('Unexpected video frame timestamp.');
    blocks.push(element(0xa3,[Uint8Array.of(0x81,offset>>8,offset&255,chunk.key?0x80:0),chunk.data]));
  }
  if(blocks.length)clusters.push(element(0x1f43b675,blocks));
  return new Blob([header,element(0x18538067,[info,track,...clusters])],{type:'video/webm'});
}

export async function tourEncoderConfig(width,height,bitrate) {
  if(typeof VideoEncoder==='undefined'||typeof VideoFrame==='undefined')return null;
  const config={codec:'vp8',width,height,framerate:fps,bitrate,latencyMode:'quality'};
  try{return (await VideoEncoder.isConfigSupported(config)).supported?config:null;}catch{return null;}
}

export async function encodeTourFrames({config,duration,keyframes,canvas,paint,assertActive,onProgress,maxBytes}) {
  const end=Math.round(duration*1000);
  const schedule=new Set([0,end,end+endHoldMs]);
  for(let i=1;i*1000/fps<end;i++)schedule.add(Math.round(i*1000/fps));
  // Include an actual sample at each authored cut, even between the regular frame ticks.
  for(const frame of keyframes)schedule.add(Math.ceil(frame.time*1000));
  const times=[...schedule].sort((a,b)=>a-b);
  const chunks=[];
  let error=null,total=0;
  const encoder=new VideoEncoder({
    output(chunk){
      if(error)return;
      total+=chunk.byteLength;
      if(total>maxBytes){error=Error('Recording exceeded the 64 MiB limit. Try a shorter tour.');return;}
      const data=new Uint8Array(chunk.byteLength);chunk.copyTo(data);
      chunks.push({ms:chunk.timestamp/1000,key:chunk.type==='key',data});
    },
    error(reason){error=reason;},
  });
  try {
    encoder.configure(config);
    for(let i=0;i<times.length;i++){
      assertActive();
      if(error)throw error;
      const ms=times[i];
      paint(ms>=end?duration:ms/1000);
      const frame=new VideoFrame(canvas,{timestamp:ms*1000,duration:(times[i+1]-ms||1000/fps)*1000,alpha:'discard'});
      try{encoder.encode(frame,{keyFrame:i%fps===0});}finally{frame.close();}
      // A bounded queue keeps a slow device from retaining a movie's worth of canvases.
      if(i%5===4)await encoder.flush();
      if(error)throw error;
      onProgress?.(Math.min(ms/end,1));
    }
    await encoder.flush();
    assertActive();
    if(error)throw error;
    if(chunks.length!==times.length||!chunks[0].key||chunks.some((c,i)=>c.ms!==times[i]))
      throw Error('The encoder omitted or reordered a camera frame. The video is incomplete.');
    const blob=webmVP8(chunks,canvas.width,canvas.height,times.at(-1)+1000/fps);
    if(blob.size>maxBytes)throw Error('Recording exceeded the 64 MiB limit. Try a shorter tour.');
    return {blob,fps,frames:times.length,holdSeconds:endHoldMs/1000};
  } finally {
    if(encoder.state!=='closed')encoder.close();
  }
}

// Ten high-contrast cells in the caption margin survive video compression.
// The prefix rejects missing pixels. The remaining bits name the shot and endpoint.
const markerX=1152,markerY=683,cell=9;
export function paintTourMarker(g,index,terminal) {
  const code=(0b101<<6)|(index<<1)|Number(terminal);
  for(let i=0;i<9;i++){
    g.fillStyle=code&(1<<(8-i))?'#dbe4e9':'#151a22';
    g.fillRect(markerX+i*cell,markerY,cell,cell);
  }
}

export async function verifyTourFrames(blob,cues,lastIndex,seconds,signal) {
  if(signal?.aborted)throw signal.reason;
  const required=new Set(cues);
  const video=document.createElement('video');
  const canvas=document.createElement('canvas');
  canvas.width=9*cell;canvas.height=cell;
  const g=canvas.getContext('2d',{willReadFrequently:true});
  const url=URL.createObjectURL(blob);
  video.muted=true;video.playsInline=true;
  video.style.cssText='position:fixed;left:0;bottom:0;width:2px;height:2px;pointer-events:none';
  video.setAttribute('aria-hidden','true');document.body.append(video);
  let timer,frame,abort;
  try{
    await new Promise((resolve,reject)=>{
      let endpoint=false;
      abort=()=>reject(signal.reason);
      signal?.addEventListener('abort',abort,{once:true});
      video.onerror=()=>reject(Error('The local browser could not decode the recorded video.'));
      video.onended=()=>reject(Error('The recorded video did not contain every shot and the final camera view. Try a shorter tour.'));
      timer=setTimeout(()=>reject(Error('The browser could not finish checking the recorded video.')),Math.min(150,Math.max(15,seconds*2+10))*1000);
      const sample=()=>{
        try{
          if(video.readyState>=2){
            g.drawImage(video,markerX,markerY,9*cell,cell,0,0,9*cell,cell);
            const row=g.getImageData(0,4,9*cell,1).data;
            let code=0;
            for(let i=0;i<9;i++)code=(code<<1)|Number(row[(i*cell+4)*4+1]>125);
            if((code>>6)===0b101){
              const index=(code>>1)&31;
              required.delete(index);
              if((code&1)&&index===lastIndex)endpoint=true;
              if(endpoint&&!required.size){resolve();return;}
            }
          }
          frame=video.requestVideoFrameCallback?video.requestVideoFrameCallback(sample):requestAnimationFrame(sample);
        }catch(error){reject(error);}
      };
      frame=video.requestVideoFrameCallback?video.requestVideoFrameCallback(sample):requestAnimationFrame(sample);
      video.src=url;
      video.play().catch(reject);
    });
  }finally{
    clearTimeout(timer);
    signal?.removeEventListener('abort',abort);
    if(video.cancelVideoFrameCallback)video.cancelVideoFrameCallback(frame);else cancelAnimationFrame(frame);
    video.onerror=video.onended=null;
    video.pause();video.removeAttribute('src');video.load();video.remove();
    URL.revokeObjectURL(url);
  }
}
