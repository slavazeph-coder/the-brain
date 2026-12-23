import { waitForPresentation } from './phone-room-video.mjs';

/** Decode only a local, bounded, side-by-side clip. No resizing, remote URLs or pose guessing. */
export async function decodeSiteVideo(file,rig,count,signal){
  if(!(file instanceof File)||!file.size||file.size>64*1024*1024)throw Error('Choose a local stereo video up to 64 MiB.');
  if(!Number.isInteger(count)||count<1||count>8)throw Error('Sample 1–8 stereo frames.');
  if(!Number.isInteger(rig?.width)||rig.width<32||rig.width>960||!Number.isInteger(rig.height)||rig.height<24||rig.height>720)
    throw Error('Use 32–960 × 24–720 pixels per eye.');
  const video=document.createElement('video'),canvas=document.createElement('canvas');
  video.muted=true;video.playsInline=true;video.preload='auto';
  const url=URL.createObjectURL(file);
  function wait(event,begin){
    return new Promise((resolve,reject)=>{
      signal.throwIfAborted();
      const timer=setTimeout(failed,8500);
      function dispose(){
        clearTimeout(timer);
        video.removeEventListener(event,ready);video.removeEventListener('error',failed);
        signal.removeEventListener('abort',failed);
      }
      function ready(){dispose();resolve();}
      function failed(){dispose();reject(Error('Could not decode this clip. Try a seekable MP4 or WebM in a supported codec.'));}
      video.addEventListener(event,ready);video.addEventListener('error',failed);
      signal.addEventListener('abort',failed,{once:true});
      try{begin();}catch{failed();}
    });
  }
  try{
    await wait('loadedmetadata',()=>{video.src=url;});
    if(video.videoWidth!==rig.width*2||video.videoHeight!==rig.height)
      throw Error('The video must contain two views at the calibrated resolution, side by side.');
    if(!Number.isFinite(video.duration)||video.duration<count*.01||video.duration>180)
      throw Error('Use a seekable stereo clip up to 3 minutes long.');
    canvas.width=video.videoWidth;canvas.height=video.videoHeight;
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    if(!ctx)throw Error('2D canvas is unavailable.');
    const frames=[];
    for(let i=0;i<count;i++){
      const time=(i+.5)*video.duration/count;
      await wait('seeked',()=>{video.currentTime=time;});
      await waitForPresentation(video,signal);
      if(video.videoWidth!==canvas.width||video.videoHeight!==canvas.height)throw Error('Video dimensions changed during decoding.');
      ctx.drawImage(video,0,0);
      frames.push({timeMs:Math.round(time*1000),rgba:ctx.getImageData(0,0,canvas.width,canvas.height).data});
    }
    return frames;
  }finally{
    video.removeAttribute('src');video.load();URL.revokeObjectURL(url);
  }
}
