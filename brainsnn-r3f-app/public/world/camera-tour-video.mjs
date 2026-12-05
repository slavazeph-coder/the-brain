/** Records only the loaded appearance canvas. No geometry, frames or views are generated. */
import { validateCameraPath, createCameraPathPlayback, cameraPathReceipt, refillCueLabel } from './camera-path.mjs';
import { pickMime } from './share-video.mjs';
import { tourEncoderConfig, encodeTourFrames, paintTourMarker, verifyTourFrames } from './camera-tour-encoder.mjs';

export const CAMERA_TOUR_VIDEO = Object.freeze({width:1280,height:720,fps:30,maxBytes:64*1024**2,bitrate:6_000_000,maxFrameStep:.25,minSteps:12});

const labels = Object.freeze({
  unknown:'Origin unknown',
  'camera-reconstruction':'Camera reconstruction (declared)',
  generated:'GENERATED APPEARANCE (declared)',
  authored:'Authored asset (declared)',
});
const abortError = message => new DOMException(message, 'AbortError');
const cleanText = value => String(value).replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0,150);

/** Aspect-preserving content area. Persistent provenance captions sit outside the image. */
export function cameraTourLayout(width,height,withShots=false) {
  if (!Number.isFinite(width)||!Number.isFinite(height)||width<=0||height<=0) throw Error('The appearance canvas has no drawable pixels.');
  const availableHeight=withShots?404:500;
  const scale=Math.min(1232/width,availableHeight/height);
  return {x:(1280-width*scale)/2,y:82+(availableHeight-height*scale)/2,width:width*scale,height:height*scale};
}

// Count Unicode code points so truncating a field never cuts a surrogate pair.
function fittingPrefix(g,characters,maxWidth,suffix='') {
  let low=0, high=characters.length;
  while(low<high) {
    const mid=Math.ceil((low+high)/2);
    if(g.measureText(characters.slice(0,mid).join('')+suffix).width<=maxWidth) low=mid;
    else high=mid-1;
  }
  return low;
}

function fitLine(g,text,width) {
  if(g.measureText(text).width<=width)return text;
  const chars=Array.from(text);
  return chars.slice(0,fittingPrefix(g,chars,width,'…')).join('').trimEnd()+'…';
}

function noteLines(g,note,width) {
  const text=note.replace(/\s+/gu,' ').trim();
  if(!text)return [];
  if(g.measureText(text).width<=width)return [text];
  const chars=Array.from(text);
  const prefix=chars.slice(0,fittingPrefix(g,chars,width)).join('');
  const boundary=prefix.lastIndexOf(' ');
  const count=boundary>0?boundary:prefix.length;
  return [text.slice(0,count),fitLine(g,text.slice(count).trimStart(),width)];
}

function paintShot(g,cue,lines) {
  g.textAlign='left';g.font='600 24px system-ui,sans-serif';g.fillStyle='#e8eef8';
  const name=cue.name.replace(/\s+/gu,' ');
  g.fillText(fitLine(g,name?`Shot ${cue.index+1} · ${name}`:`Shot ${cue.index+1}`,(cue.handshake || cue.refill)?740:1224),28,520);
  if(cue.handshake){
    const proof=cue.handshake;
    g.textAlign='right';g.font='600 22px system-ui,sans-serif';g.fillStyle='#68eaff';
    g.fillText(`Simulated handshake · ${proof.outcome}`,1252,520);
    g.textAlign='left';g.font='17px ui-monospace,monospace';g.fillStyle='#a7d6df';
    const gateNames={tag:'tag',senses:'senses',timing:'timing',credential:'registration'};
    const decisive=Object.keys(proof.checks).filter(key=>proof.checks[key]===proof.outcome);
    const result=proof.outcome==='PASS'?'Four checks passed'
      :`${proof.outcome==='FAIL'?'Failed':'Inconclusive'} · ${decisive.map(key=>gateNames[key]).join(', ')}`;
    const readings=`${proof.comparableChannels} comparable channels  ·  Median delay ${Math.round(proof.medianDelayMs)} ms  ·  Jitter ${proof.jitterMs.toFixed(1)} ms`;
    g.fillText(fitLine(g,`${result}  |  ${readings}`,1224),28,594);
  }
  if(cue.refill){
    const proof=cue.refill;
    g.textAlign='right';g.font='600 22px system-ui,sans-serif';g.fillStyle='#68eaff';
    g.fillText(refillCueLabel(proof),1252,520);
    g.textAlign='left';g.font='17px ui-monospace,monospace';g.fillStyle='#a7d6df';
    g.fillText(fitLine(g,`${proof.targetBay} · ${proof.next}`,1224),28,594);
  }
  g.textAlign='left';g.font='20px system-ui,sans-serif';g.fillStyle='#c7cedb';
  if(!lines.has(cue))lines.set(cue,noteLines(g,cue.note,1224));
  for(const [i,line] of lines.get(cue).entries())g.fillText(line,28,546+i*23);
}

/**
 * Real-time local recording. seconds is the requested path length, not a measured container
 * duration. The receipt records elapsed time and rendered frame count; it never asserts30fps.
 */
export async function recordCameraTour(options={}) {
  const initialView=options.viewer?.getView?.();
  try { return await recordWithType(options); }
  catch(error) {
    // Some browsers advertise MP4 (H.264) recording and then emit no bytes for a
    // canvas stream. Retry once in a different container rather than fail the tour.
    const fallback=error instanceof EmptyRecordingError?webmFallback(error.type):'';
    if(!fallback) throw error;
    options.viewer.setView(initialView);
    return await recordWithType({...options,type:fallback});
  }
}

/** The browser advertised a recorder for this type but produced no bytes. */
export class EmptyRecordingError extends Error {
  constructor(type){super('The browser produced an empty video. No completed video was exported.');this.type=type;}
}

function webmFallback(failedType) {
  if(!String(failedType).startsWith('video/mp4')) return '';
  return ['video/webm;codecs=vp9','video/webm;codecs=vp8','video/webm'].find(type=>MediaRecorder.isTypeSupported(type))||'';
}

async function recordWithType({path,viewer,onProgress,signal,type:preferredType}={}) {
  const recordedPath=validateCameraPath(path);
  const duration=recordedPath.duration;
  if(recordedPath.keyframes.length<2||duration<.25) throw Error('Record at least two views with a path lasting at least 0.25 seconds.');
  const playback=createCameraPathPlayback(recordedPath);
  const shotCues=recordedPath.keyframes.filter(frame=>frame.shot).map(frame=>playback.shotAt(frame.time));
  const formattedNotes=new Map();
  if(!viewer?.getCanvas||!viewer?.getView||!viewer?.setView) throw Error('This viewer cannot record a camera tour.');
  if(typeof document==='undefined') throw Error('Video recording is unavailable. Try a current Chrome or Safari.');
  if(signal?.aborted) throw abortError('Recording cancelled.');
  if(document.hidden) throw Error('Keep this tab visible while recording the camera tour.');
  const config=preferredType?null:await tourEncoderConfig(CAMERA_TOUR_VIDEO.width,CAMERA_TOUR_VIDEO.height,CAMERA_TOUR_VIDEO.bitrate);
  const type=preferredType||(config?'video/webm':typeof MediaRecorder!=='undefined'&&pickMime(value=>MediaRecorder.isTypeSupported(value)));
  if(!type) throw Error('No supported MP4 or WebM recorder was found on this device.');
  const captureCanvas = () => viewer.getCaptureCanvas ? viewer.getCaptureCanvas() : viewer.getCanvas();
  const source = captureCanvas();
  if(!source?.width||!source?.height) throw Error('The appearance canvas has no drawable pixels.');
  const sourceWidth=source.width,sourceHeight=source.height;
  const initialView=viewer.getView();
  const stage=document.createElement('canvas');
  stage.width=CAMERA_TOUR_VIDEO.width;stage.height=CAMERA_TOUR_VIDEO.height;
  // Composite on a CPU-readable surface: a software WebGL viewer may otherwise
  // queue many unfinished GPU copies ahead of the real-time encoder.
  const g=stage.getContext('2d',{alpha:false,willReadFrequently:true});
  if(!g||(!config&&!stage.captureStream)) throw Error('Canvas video capture is unavailable on this device.');
  const stream=config?null:stage.captureStream(CAMERA_TOUR_VIDEO.fps);
  let recorder,raf=0,watchdog=0,stopWatchdog=0,started=false,stopping=false,finished=false,recordedFrames=0,totalBytes=0,start=0,elapsed=0;
  let rejectFrames,failure=null;
  const verification=new AbortController();
  const chunks=[];
  let stoppedResolve;
  const stopped=new Promise(resolve=>{stoppedResolve=resolve;});
  const fail=error=>{
    if(finished)return;
    failure=error instanceof Error?error:Error(String(error));
    verification.abort(failure);
    finished=true;cancelAnimationFrame(raf);
    rejectFrames?.(failure);
  };
  const abort=()=>fail(abortError('Camera tour recording cancelled.'));
  const hidden=()=>{if(document.hidden)fail(Error('Recording stopped because the tab became hidden. Keep the tab visible and try again.'));};
  const contextLost=()=>fail(Error('The 3D rendering context was lost. No completed video was exported.'));

  function paint(t) {
    viewer.setView(playback.sample(t));
    if(captureCanvas()!==source)throw Error('The appearance source changed during recording.');
    if(source.width!==sourceWidth||source.height!==sourceHeight)throw Error('The appearance canvas was resized during recording. Keep the view size fixed and try again.');
    const box=cameraTourLayout(source.width,source.height,shotCues.length>0);
    g.fillStyle='#05070b';g.fillRect(0,0,1280,720);
    g.drawImage(source,box.x,box.y,box.width,box.height);
    g.textAlign='left';g.font='600 22px system-ui,sans-serif';g.fillStyle='#68eaff';
    g.fillText('BRAINSNN · WORLD BUILDER',28,36);
    g.textAlign='right';g.font='600 20px system-ui,sans-serif';g.fillStyle=recordedPath.provenance==='generated'?'#ffcf78':'#e8eef8';
    g.fillText(labels[recordedPath.provenance]||labels.unknown,1252,36);
    g.textAlign='left';g.fillStyle='#c7cedb';g.font='18px ui-monospace,monospace';
    g.fillText(fitLine(g,cleanText(recordedPath.source.name),880),28,65);
    g.textAlign='right';g.fillText(`${t.toFixed(1)} / ${duration.toFixed(1)} s`,1252,65);
    if(shotCues.length)paintShot(g,playback.shotAt(t),formattedNotes);
    g.textAlign='left';g.font='600 24px system-ui,sans-serif';g.fillStyle='#e8eef8';
    g.fillText('Appearance only · Scale unverified',28,623);
    g.font='20px system-ui,sans-serif';g.fillStyle='#c7cedb';
    g.fillText('No measured accuracy, collision or physical robot validation',28,656);
    g.font='17px ui-monospace,monospace';g.fillStyle='#68eaff';
    g.fillText(`Source SHA-256 ${recordedPath.source.sha256}`,28,692);
    paintTourMarker(g,playback.shotAt(t).index,t>=duration);
    // Complete this composite before the next view mutates the source canvas.
    g.getImageData?.(0,0,1,1);
    recordedFrames++;
    for(const track of stream?.getVideoTracks()||[])track.requestFrame?.();
  }

  async function complete(blob,encoding) {
    // Encoder input and valid headers do not establish that later frames survived.
    // Read the exported bytes with a separate video element before offering a download.
    await verifyTourFrames(blob,shotCues.map(c=>c.index),recordedPath.keyframes.length-1,
      Math.max(duration+encoding.endpointHoldSeconds,elapsed),verification.signal);
    if(signal?.aborted)throw abortError('Recording cancelled.');
    if(failure)throw failure;
    viewer.setView(initialView);
    finished=true;
    return {blob,type:blob.type,seconds:duration,receipt:{
      ...cameraPathReceipt(recordedPath),
      recording:{method:'local-appearance-canvas',mimeType:blob.type,bytes:blob.size,width:1280,height:720,
        sourceCanvasWidth:sourceWidth,sourceCanvasHeight:sourceHeight,requestedPathSeconds:duration,
        elapsedSeconds:elapsed,renderedFrames:recordedFrames,...encoding,decodedShotCoverageVerified:true,
        encodedDurationVerified:false,constantFrameRateVerified:false,audio:false,
        captioned:true,shotCues,sourceGeometryChanged:false,limitations:['The current preview can use sampled points and DC-only Gaussian colour; it is not full view-dependent Gaussian rendering.','Container duration and frame rate were not independently measured.','Camera path is not checked for collision.']},
    }};
  }

  async function stopRecorder() {
    stopping=true;
    // A first paint or start() failure has no future stop event to await.
    if(!recorder||(!started&&recorder.state==='inactive'))return;
    if(recorder&&recorder.state!=='inactive')recorder.stop();
    await Promise.race([stopped,new Promise((_,reject)=>{stopWatchdog=setTimeout(()=>reject(Error('The browser did not finish the video container. Try a shorter tour.')),3000);})]);
    clearTimeout(stopWatchdog);
  }

  try {
    signal?.addEventListener('abort',abort,{once:true});
    document.addEventListener('visibilitychange',hidden);
    source.addEventListener('webglcontextlost',contextLost);
    if(config){
      start=performance.now();
      const assertActive=()=>{
        if(failure)throw failure;
        if(signal?.aborted)throw abortError('Recording cancelled.');
        if(document.hidden)throw Error('Keep this tab visible while recording the camera tour.');
      };
      const result=await encodeTourFrames({config,duration,keyframes:recordedPath.keyframes,canvas:stage,paint,
        assertActive,onProgress,maxBytes:CAMERA_TOUR_VIDEO.maxBytes});
      elapsed=(performance.now()-start)/1000;
      return await complete(result.blob,{encoding:'timestamped-vp8',requestedFramesPerSecond:result.fps,
        encodedFrames:result.frames,endpointHoldSeconds:result.holdSeconds});
    }
    recorder=new MediaRecorder(stream,{mimeType:type,videoBitsPerSecond:CAMERA_TOUR_VIDEO.bitrate});
    recorder.ondataavailable=event=>{
      if(!event.data?.size)return;
      totalBytes+=event.data.size;
      if(totalBytes>CAMERA_TOUR_VIDEO.maxBytes){fail(Error('Recording exceeded the 64 MiB limit. Try a shorter tour.'));return;}
      chunks.push(event.data);
    };
    recorder.onerror=event=>fail(Error(`Video recording failed: ${event.error?.message||'encoder error'}`));
    recorder.onstop=()=>{stoppedResolve();if(!stopping)fail(Error('The video encoder stopped before the tour was complete.'));};
    await new Promise((resolve,reject)=>{
      rejectFrames=reject;
      try{
        paint(0);recorder.start(250);started=true;start=performance.now();
        watchdog=setTimeout(()=>fail(Error('Recording timed out. Keep this tab visible and try a shorter tour.')),Math.min(120_000,(duration*2+20)*1000));
        // A stalled main thread (a page still loading, a slow phone) must slow the tour, not skip it:
        // jumping from the first view to the last in one frame leaves the encoder almost nothing to
        // encode, and some browsers then emit an empty file. Each frame advances real time, capped.
        const maxStep=Math.max(CAMERA_TOUR_VIDEO.maxFrameStep,duration/CAMERA_TOUR_VIDEO.minSteps);
        let t=0,last=start,endStarted=null;
        const frame=now=>{
          if(finished)return;
          try{
            if(signal?.aborted){abort();return;}
            t=Math.min(duration,t+Math.min(maxStep,Math.max(0,(now-last)/1000)));last=now;
            paint(t);onProgress?.(t/duration);
            if(t>=duration&&endStarted===null)endStarted=performance.now();
            if(endStarted!==null&&performance.now()-endStarted>=750){elapsed=(performance.now()-start)/1000;resolve();}
            else raf=requestAnimationFrame(frame);
          }catch(error){fail(error);}
        };
        raf=requestAnimationFrame(frame);
      }catch(error){fail(error);}
    });
    await stopRecorder();
    // Capture is finished; decoding has its own bounded timeout.
    clearTimeout(watchdog);watchdog=0;
    if(failure)throw failure;
    if(signal?.aborted)throw abortError('Camera tour recording cancelled.');
    if(totalBytes>CAMERA_TOUR_VIDEO.maxBytes)throw Error('Recording exceeded the 64 MiB limit.');
    const outputType=recorder.mimeType||type;
    const blob=new Blob(chunks,{type:outputType});
    if(!blob.size)throw new EmptyRecordingError(type);
    return await complete(blob,{encoding:'real-time',requestedFramesPerSecond:CAMERA_TOUR_VIDEO.fps,endpointHoldSeconds:.75});
  }finally{
    finished=true;cancelAnimationFrame(raf);clearTimeout(watchdog);clearTimeout(stopWatchdog);
    signal?.removeEventListener('abort',abort);document.removeEventListener('visibilitychange',hidden);
    source.removeEventListener('webglcontextlost',contextLost);
    try{if(recorder?.state!=='inactive')await stopRecorder();}finally{
      clearTimeout(stopWatchdog);stream?.getTracks().forEach(track=>track.stop());
      if(recorder){recorder.ondataavailable=null;recorder.onerror=null;recorder.onstop=null;}
    }
  }
}
