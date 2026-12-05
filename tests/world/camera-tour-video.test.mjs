// Deterministic encoder lifecycle tests. The fake canvas is not reconstruction or media evidence.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCameraPath } from '../../brainsnn-r3f-app/public/world/camera-path.mjs';
import { CAMERA_TOUR_VIDEO, cameraTourLayout, recordCameraTour } from '../../brainsnn-r3f-app/public/world/camera-tour-video.mjs';
import { run } from '../../brainsnn-r3f-app/public/world/robot-handshake/handshake.js';
import { createHandshakeEvidence } from '../../brainsnn-r3f-app/public/world/robot-handshake/evidence.js';

const path=()=>createCameraPath({source:{name:'authored-renderer-fixture.ply',bytes:17,sha256:'a'.repeat(64)},provenance:'authored',keyframes:[
  {time:0,eye:[0,1,3],target:[0,0,0],fov:60},
  {time:.5,eye:[1,1,3],target:[0,0,0],fov:50},
]});

async function withRecorder(options,run) {
  const globals=['document','MediaRecorder','requestAnimationFrame','cancelAnimationFrame','performance'];
  const prior=new Map(globals.map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  let clock=0,tick=0,stoppedTracks=0,recorder;
  const pending=new Set(),drawn=[],texts=[],views=[];
  const source=Object.assign(new EventTarget(),{width:640,height:480});
  const doc=Object.assign(new EventTarget(),{hidden:false});
  const encodedMarkers=[], cells=[];
  const g={fillRect(x,y){if(y!==683)return;const index=(x-1152)/9;cells[index]=this.fillStyle==='#dbe4e9'?225:21;
    if(index===8)encodedMarkers.push(cells.slice());},drawImage(canvas,...box){drawn.push({canvas,box});},
    measureText(text){return{width:text.length*10};},fillText(text){texts.push(text);}};
  const stream={getTracks:()=>[{stop(){stoppedTracks++;}}],getVideoTracks:()=>[{requestFrame(){}}]};
  doc.body={append(){}};
  let sampled;
  const decodeContext={drawImage(video){sampled=video.sample;},getImageData(){
    return {data:Uint8ClampedArray.from({length:81*4},(_,i)=>sampled[Math.floor(i/36)])};
  }};
  doc.createElement=type=>{
    if(type!=='video')return {getContext(){return this.width===81?decodeContext:g;},captureStream:()=>stream};
    return {style:{},readyState:2,setAttribute(){},removeAttribute(){},remove(){},load(){},pause(){this.paused=true;},
      requestVideoFrameCallback(fn){this.callback=fn;return 1;},cancelVideoFrameCallback(){this.callback=null;},
      async play(){
        options.beforeDecode?.();
        let i=0;
        const samples=options.onlyOpeningEncoded?encodedMarkers.slice(0,1):encodedMarkers;
        const next=()=>{
          if(this.paused)return;
          if(i>=samples.length){this.onended?.();return;}
          this.sample=samples[i++];this.callback?.();queueMicrotask(next);
        };
        queueMicrotask(next);
      }};
  };
  const initial={eye:[9,8,7],target:[0,0,0],fov:42};
  const viewer={getCanvas:()=>source,getView:()=>structuredClone(initial),setView(view){views.push(structuredClone(view));if(options.firstPaintError)throw Error('authored first paint failure');}};
  class FakeRecorder {
    static isTypeSupported(type){return (options.supported||['video/webm']).includes(type);}
    constructor(_stream,config){recorder=this;this.state='inactive';this.mimeType=config.mimeType;}
    start(){this.state='recording';}
    stop(){
      this.state='inactive';
      queueMicrotask(()=>{
        if(options.encoderError)this.onerror?.({error:Error('authored fake encoder failure')});
        this.ondataavailable?.({data:options.oversize?{size:CAMERA_TOUR_VIDEO.maxBytes+1}:new Blob([options.empty||options.emptyTypes?.includes(this.mimeType)?'':'authored fake encoded bytes'])});
        this.onstop?.();
      });
    }
  }
  Object.defineProperties(globalThis,{
    document:{value:doc,configurable:true},MediaRecorder:{value:FakeRecorder,configurable:true},
    performance:{value:{now:()=>clock},configurable:true},
    requestAnimationFrame:{value:fn=>{
      const id=setTimeout(()=>{pending.delete(id);clock+=options.frameMs?options.frameMs(tick):250;tick++;options.beforeFrame?.({source,doc,viewer,recorder,tick});fn(clock);},0);
      pending.add(id);return id;
    },configurable:true},
    cancelAnimationFrame:{value:id=>{clearTimeout(id);pending.delete(id);},configurable:true},
  });
  try{await run({viewer,source,doc,drawn,texts,views,initial,get stoppedTracks(){return stoppedTracks;},get pendingFrames(){return pending.size;}});}
  finally{
    for(const id of pending)clearTimeout(id);
    for(const key of globals){const descriptor=prior.get(key);if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];}
  }
}

test('letterboxing preserves source aspect inside the reserved provenance captions',()=>{
  const box=cameraTourLayout(640,480);
  assert.ok(Math.abs(box.width/box.height-640/480)<1e-12);assert.ok(Math.abs(box.height-500)<1e-9);
  assert.ok(box.y>=82-1e-9&&box.y+box.height<=582+1e-9);
  assert.throws(()=>cameraTourLayout(0,480),/no drawable pixels/);
});

test('records actual viewer frames, captions and detached provenance; restores view and cleans stream',async()=>{
  await withRecorder({},async env=>{
    const requested=path(),result=await recordCameraTour({path:requested,viewer:env.viewer});
    assert.ok(result.blob.size>0);assert.equal(result.type,'video/webm');assert.equal(result.seconds,.5);
    assert.ok(env.drawn.length>=3);assert.ok(env.drawn.every(draw=>draw.canvas===env.source));
    assert.deepEqual(env.views.at(-1),env.initial);
    assert.equal(result.receipt.source.sha256,'a'.repeat(64));
    assert.equal(result.receipt.physicalAccuracyVerified,false);assert.equal(result.receipt.metricScaleVerified,false);
    assert.equal(result.receipt.recording.sourceCanvasWidth,640);assert.equal(result.receipt.recording.sourceCanvasHeight,480);
    assert.equal(result.receipt.recording.encodedDurationVerified,false);
    assert.equal(result.receipt.recording.constantFrameRateVerified,false);
    assert.equal(result.receipt.recording.audio,false);assert.equal(result.receipt.recording.elapsedSeconds,1.25);
    assert.equal(result.receipt.recording.decodedShotCoverageVerified,true);
    assert.ok(env.texts.includes('Authored asset (declared)'));
    assert.ok(env.texts.includes('Appearance only · Scale unverified'));
    assert.ok(env.texts.includes('Source SHA-256 '+'a'.repeat(64)));
    assert.equal(env.stoppedTracks,1);assert.equal(env.pendingFrames,0);
    requested.source.name='changed-after-recording';assert.equal(result.receipt.source.name,'authored-renderer-fixture.ply');
  });
});

test('generated provenance remains readable in each composited frame',async()=>{
  await withRecorder({},async env=>{
    const generated=path();generated.provenance='generated';
    await recordCameraTour({path:generated,viewer:env.viewer});
    assert.equal(env.texts.filter(text=>text==='GENERATED APPEARANCE (declared)').length,env.drawn.length);
  });
});

test('an annotated recording paints timed shot captions and retains each full review in the receipt',async()=>{
  await withRecorder({},async env=>{
    const raw=createHandshakeEvidence(run({scenario:'jitter'}));
    const requested=path();
    const note='Walk around the cart. '.repeat(10).trim();
    requested.keyframes[0].shot={name:'Dispatch counter',note,handshake:raw};
    requested.keyframes[1].shot={name:'Return to dock'};
    const {receipt}=await recordCameraTour({path:requested,viewer:env.viewer});
    const simulated='Simulated handshake · FAIL';
    assert.ok(env.texts.includes('Shot 1 · Dispatch counter'));
    assert.ok(env.texts.includes('Shot 2 · Return to dock'));
    assert.ok(env.texts.includes(simulated));
    assert.ok(env.texts.indexOf(simulated)<env.texts.indexOf('Shot 2 · Return to dock'));
    assert.ok(env.texts.some(text=>text.includes('Failed · timing')&&text.includes('Median delay')&&text.includes('Jitter')));
    const captionLines=env.texts.filter(text=>text.startsWith('Walk')||text.startsWith('the cart'));
    assert.ok(captionLines.length>0&&captionLines.every(line=>line.length*10<=1224));
    assert.ok(env.drawn.every(({box})=>box[1]+box[3]<=486+1e-9));
    assert.equal(receipt.keyframes[0].shot.note,note);
    assert.deepEqual(receipt.keyframes[0].shot.handshake,raw);
    assert.equal(receipt.recording.shotCues[0].handshake.outcome,'FAIL');
    assert.equal(receipt.recording.shotCues[1].time,.5);
    assert.equal(receipt.recording.shotCues[1].handshake,null);
    assert.ok(env.texts.includes('Appearance only · Scale unverified'));
  });
});

for(const [name,options,pattern] of [
  ['resize',{beforeFrame:({source,tick})=>{if(tick===1)source.width++;}},/resized/],
  ['hidden tab',{beforeFrame:({doc,tick})=>{if(tick===1){doc.hidden=true;doc.dispatchEvent(new Event('visibilitychange'));}}},/became hidden/],
  ['context loss',{beforeFrame:({source,tick})=>{if(tick===1)source.dispatchEvent(new Event('webglcontextlost'));}},/context was lost/],
  ['source replacement',{beforeFrame:({viewer,tick})=>{if(tick===1)viewer.getCanvas=()=>({width:640,height:480});}},/source changed/],
  ['preview lamp starts',{beforeFrame:({viewer,tick})=>{if(tick===1)viewer.getCaptureCanvas=()=>null;}},/source changed/],
  ['encoder error',{encoderError:true},/fake encoder failure/],
  ['empty output',{empty:true},/empty video/],
  ['bounded output',{oversize:true},/64 MiB/],
])test(`rejects ${name} and always stops tracks without restoring a stale view`,async()=>{
  await withRecorder(options,async env=>{
    await assert.rejects(recordCameraTour({path:path(),viewer:env.viewer}),pattern);
    assert.equal(env.stoppedTracks,1);assert.equal(env.pendingFrames,0);
    assert.notDeepEqual(env.views.at(-1),env.initial);
  });
});

test('source-reset cancellation stops recording without restoring the previous source view',async()=>{
  const controller=new AbortController();
  await withRecorder({beforeFrame:({tick})=>{if(tick===1)controller.abort();}},async env=>{
    await assert.rejects(recordCameraTour({path:path(),viewer:env.viewer,signal:controller.signal}),{name:'AbortError'});
    assert.equal(env.stoppedTracks,1);assert.equal(env.pendingFrames,0);
    assert.notDeepEqual(env.views.at(-1),env.initial);
  });
});

test('rejects a one-keyframe draft before opening a media stream',async()=>{
  await withRecorder({},async env=>{
    const draft=createCameraPath({source:path().source,keyframes:[path().keyframes[0]]});
    await assert.rejects(recordCameraTour({path:draft,viewer:env.viewer}),/at least two views/);
    assert.equal(env.stoppedTracks,0);assert.equal(env.drawn.length,0);
  });
});

test('does not fall back to a lit viewer canvas when its capture gate rejects it',async()=>{
  await withRecorder({},async env=>{
    env.viewer.getCaptureCanvas = () => null;
    await assert.rejects(recordCameraTour({path:path(),viewer:env.viewer}),/no drawable pixels/);
    assert.equal(env.viewer.getCanvas(),env.source);
    assert.equal(env.stoppedTracks,0);
    assert.equal(env.drawn.length,0);
  });
});

test('first paint failure preserves the rendering error and releases the unstarted stream immediately',async()=>{
  await withRecorder({firstPaintError:true},async env=>{
    await assert.rejects(recordCameraTour({path:path(),viewer:env.viewer}),/authored first paint failure/);
    assert.equal(env.stoppedTracks,1);assert.equal(env.pendingFrames,0);assert.equal(env.drawn.length,0);
  });
});

test('an advertised MP4 recorder that emits no bytes is retried once as WebM from the starting view',async()=>{
  await withRecorder({supported:['video/mp4','video/webm;codecs=vp9'],emptyTypes:['video/mp4']},async env=>{
    const result=await recordCameraTour({path:path(),viewer:env.viewer});
    assert.equal(result.type,'video/webm;codecs=vp9');
    assert.equal(result.receipt.recording.mimeType,'video/webm;codecs=vp9');
    assert.ok(result.blob.size>0);
    assert.deepEqual(env.views.at(-1),env.initial,'the view returns to where the visitor started');
    const firstFrames=env.views.filter(view=>view.fov===60).length;
    assert.ok(firstFrames>=2,'both attempts start from the first keyframe');
  });
});

test('an empty recording with no other container to try still fails honestly',async()=>{
  await withRecorder({supported:['video/mp4;codecs=avc1.42E01E','video/mp4'],emptyTypes:['video/mp4;codecs=avc1.42E01E','video/mp4']},async env=>{
    await assert.rejects(recordCameraTour({path:path(),viewer:env.viewer}),/empty video/);
  });
  await withRecorder({supported:['video/webm'],empty:true},async env=>{
    await assert.rejects(recordCameraTour({path:path(),viewer:env.viewer}),/empty video/);
  });
});

test('a stalled page slows the tour instead of skipping from the first view to the last',async()=>{
  // CI and slow phones can block the main thread for seconds right after recording starts. Before, the
  // first frame after the stall jumped to the end of the path and the encoder got two frames (and some
  // browsers then emitted an empty file). Now one frame advances at most max(0.25 s, duration / 12).
  const long=createCameraPath({source:{name:'authored-renderer-fixture.ply',bytes:17,sha256:'a'.repeat(64)},provenance:'authored',keyframes:[
    {time:0,eye:[0,1,3],target:[0,0,0],fov:60},
    {time:3,eye:[1,1,3],target:[0,0,0],fov:30},
  ]});
  await withRecorder({frameMs:tick=>tick===0?10_000:250},async env=>{
    const result=await recordCameraTour({path:long,viewer:env.viewer});
    assert.ok(result.blob.size>0);
    const fovs=env.views.slice(0,-1).map(view=>view.fov);
    assert.ok(fovs.length>=13,`at least 12 path frames after the first paint, got ${fovs.length - 1}`);
    for(let i=1;i<fovs.length;i++)assert.ok(fovs[i-1]-fovs[i]<=2.5+1e-9,'no frame skips more than a quarter second of the path');
    assert.equal(fovs.at(-1),30,'the tour still reaches its last view');
    assert.equal(result.receipt.recording.elapsedSeconds,10+11*.25+.75,'elapsed time includes the terminal encoder hold');
  });
  // A normal frame rate is unchanged: two 0.25 s frames cover a 0.5 s path.
  await withRecorder({},async env=>{
    const result=await recordCameraTour({path:path(),viewer:env.viewer});
    assert.equal(result.receipt.recording.elapsedSeconds,.5+.75);
  });
});

test('an encoder that produces bytes but omits later camera views cannot report a complete recording',async()=>{
  await withRecorder({onlyOpeningEncoded:true},async env=>{
    await assert.rejects(recordCameraTour({path:path(),viewer:env.viewer}),/did not contain every shot/);
    assert.equal(env.stoppedTracks,1);
  });
});

test('timestamped VP8 includes every off-grid shot boundary and rejects an omitted encoded frame',async()=>{
  const {encodeTourFrames}=await import('../../brainsnn-r3f-app/public/world/camera-tour-encoder.mjs');
  const originalEncoder=Object.getOwnPropertyDescriptor(globalThis,'VideoEncoder');
  const originalFrame=Object.getOwnPropertyDescriptor(globalThis,'VideoFrame');
  let omit=false,closed=0;
  class Encoder {
    constructor({output}){this.output=output;this.state='configured';}
    configure(){}
    encode(frame,{keyFrame}){
      if(omit&&frame.timestamp===240000)return;
      this.output({timestamp:frame.timestamp,type:keyFrame?'key':'delta',byteLength:1,copyTo(data){data[0]=0;}});
    }
    async flush(){}
    close(){this.state='closed';closed++;}
  }
  class Frame {
    constructor(canvas,{timestamp}){this.timestamp=timestamp;}
    close(){}
  }
  Object.defineProperty(globalThis,'VideoEncoder',{value:Encoder,configurable:true});
  Object.defineProperty(globalThis,'VideoFrame',{value:Frame,configurable:true});
  try{
    const times=[];
    const options={config:{},duration:.5,keyframes:[{time:0},{time:.24},{time:.5}],canvas:{width:1280,height:720},
      paint:time=>times.push(time),assertActive(){},maxBytes:100000};
    const result=await encodeTourFrames(options);
    assert.equal(result.frames,times.length);
    assert.ok(times.includes(.24));
    assert.equal(times.at(-1),.5);
    assert.equal(result.blob.type,'video/webm');
    assert.deepEqual([...new Uint8Array(await result.blob.slice(0,4).arrayBuffer())],[0x1a,0x45,0xdf,0xa3]);
    omit=true;
    await assert.rejects(encodeTourFrames(options),/omitted or reordered/);
    assert.equal(closed,2);
  }finally{
    if(originalEncoder)Object.defineProperty(globalThis,'VideoEncoder',originalEncoder);else delete globalThis.VideoEncoder;
    if(originalFrame)Object.defineProperty(globalThis,'VideoFrame',originalFrame);else delete globalThis.VideoFrame;
  }
});

test('recording paints the refill origin and derives the cue from its sample values', async () => {
  await withRecorder({}, async env => {
    const requested = path();
    requested.keyframes[0].shot = {refill:{
      schema:'brainsnn-refill-run/v1', origin:'recorded', site:'Test bench', referenceId:'Fixture', targetBay:'Bay B', atMs:1500,
      references:{fillMin:80, fillMax:120, referenceTempC:21, tempToleranceC:1, vocMaxDelta:15},
      observations:[{id:'weight', instrument:'switch', calibration:'Fixture', source:'dock', sense:'touch', bay:'Bay B', atMs:1499, value:{seated:false}}],
    }};
    const {receipt} = await recordCameraTour({path:requested, viewer:env.viewer});
    assert.ok(env.texts.includes('Recorded refill · RETRY'));
    assert.ok(env.texts.some(text => text.startsWith('Bay B · Incomplete contact')));
    assert.equal(receipt.recording.shotCues[0].refill.origin, 'recorded');
    assert.equal(receipt.recording.shotCues[0].refill.status, 'retry');
    assert.equal(receipt.keyframes[0].shot.refill.observations[0].atMs, 1499);
  });
});

test('releases the recording watchdog before the independent decoder starts',async t=>{
  const schedule=globalThis.setTimeout, cancel=globalThis.clearTimeout;
  let captureTimer, cleared=false;
  t.mock.method(globalThis,'setTimeout',(fn,ms,...args)=>{
    const id=schedule(fn,ms,...args);
    if(ms===21000)captureTimer=id;
    return id;
  });
  t.mock.method(globalThis,'clearTimeout',id=>{
    if(captureTimer!==undefined&&id===captureTimer)cleared=true;
    return cancel(id);
  });
  await withRecorder({beforeDecode:()=>{
    assert.notEqual(captureTimer,undefined);
    assert.equal(cleared,true,'capture watchdog must not abort independent verification');
  }},async env=>{
    const result=await recordCameraTour({path:path(),viewer:env.viewer});
    assert.equal(result.receipt.recording.decodedShotCoverageVerified,true);
  });
});
