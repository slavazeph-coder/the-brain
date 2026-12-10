import test from 'node:test';
import assert from 'node:assert/strict';
import {poseImageRect,nextPoseImageRect,readPoseSide,poseSampleTimes,waitForPoseVideoFrame} from '../../brainsnn-r3f-app/public/world/sit-to-stand-pose.mjs';
test('pose crop inverts portrait and landscape letterboxing and preserves one anatomical side',()=>{
  for(const [width,height] of [[720,1280],[1280,720]]) {
    const rect=poseImageRect(width,height), output=Array(51).fill(0);
    for(const index of [11,13,15]) {
      output[index*3]=(rect.y+.75*rect.h)/192;
      output[index*3+1]=(rect.x+.25*rect.w)/192;
      output[index*3+2]=.8;
    }
    const left=readPoseSide(output,'left',rect);
    assert.deepEqual(left.landmarks,Array(3).fill({x:.25,y:.75,score:.8}));
    assert.equal(readPoseSide(output,'right',rect).landmarks,null);
    output[13*3+2]=.299;
    assert.equal(readPoseSide(output,'left',rect).landmarks,null);
    output[13*3+2]=1;output[11*3+1]=1.2;
    assert.equal(readPoseSide(output,'left',rect).landmarks,null);
  }
});
test('detector uses a bounded half-open sample window, including fractional starts',()=>{
  assert.deepEqual(poseSampleTimes(.5,1),[.5,.7,.9]);
  assert.equal(poseSampleTimes(2,62).length,300);
  for (const [a,b] of [[NaN,1],[0,61],[1,1],[-1,1]]) assert.throws(()=>poseSampleTimes(a,b));
});

test('a torso-guided crop is invertible and returns to the full frame after tracking loss',()=>{
  const width=720, height=1280, full=poseImageRect(width,height);
  const points=new Map([[5,[.48,.50]],[6,[.52,.50]],[11,[.48,.60]],[12,[.52,.60]],[13,[.48,.69]],[15,[.48,.76]]]);
  const outputFor = rect => {
    const output=Array(51).fill(0);
    for (const [i,[x,y]] of points) {
      output[i*3]=(rect.y+y*rect.h)/192; output[i*3+1]=(rect.x+x*rect.w)/192; output[i*3+2]=.9;
    }
    return output;
  };
  const crop=nextPoseImageRect(outputFor(full),full,width,height);
  assert.ok(crop.h>full.h);
  for (const [i,p] of readPoseSide(outputFor(crop),'left',crop).landmarks.entries()) {
    const [x,y]=points.get([11,13,15][i]);
    assert.ok(Math.abs(p.x-x)<1e-8 && Math.abs(p.y-y)<1e-8);
  }
  assert.deepEqual(nextPoseImageRect(Array(51).fill(0),crop,width,height),full);
});

class DecodingVideo extends EventTarget {
  constructor(){super();this.readyState=2;this.videoWidth=0;this.videoHeight=0;this.currentTime=0;this.seeking=false;this.error=null;this.listeners=new Map();}
  addEventListener(name,callback,options){super.addEventListener(name,callback,options);if(!this.listeners.has(name))this.listeners.set(name,new Set());this.listeners.get(name).add(callback);}
  removeEventListener(name,callback,options){super.removeEventListener(name,callback,options);this.listeners.get(name)?.delete(callback);}
  listenerCount(){return [...this.listeners.values()].reduce((sum,callbacks)=>sum+callbacks.size,0);}
}

test('tracking waits for intrinsic dimensions even when current data is already reported',async()=>{
  const video=new DecodingVideo();let resolved=false;
  const pending=waitForPoseVideoFrame(video).then(frame=>{resolved=true;return frame;});
  video.dispatchEvent(new Event('loadeddata'));await Promise.resolve();assert.equal(resolved,false);
  video.videoWidth=320;video.dispatchEvent(new Event('loadedmetadata'));await Promise.resolve();assert.equal(resolved,false);
  video.videoHeight=180;video.dispatchEvent(new Event('resize'));
  const frame=await pending;assert.deepEqual(frame,{width:320,height:180});assert.equal(video.listenerCount(),0);
  // These live properties can change while the model is awaited. The captured
  // frame dimensions still describe the pixels already submitted to inference.
  video.videoWidth=video.videoHeight=0;
  const rect=poseImageRect(frame.width,frame.height);
  assert.deepEqual(nextPoseImageRect(Array(51).fill(0),rect,frame.width,frame.height),rect);
});

test('every sample waits for a decoded frame at its requested time, including no-op seeks',async()=>{
  const video=new DecodingVideo();video.videoWidth=320;video.videoHeight=180;video.readyState=1;
  let resolved=false;const initial=waitForPoseVideoFrame(video,{timeSeconds:0}).then(frame=>{resolved=true;return frame;});
  video.dispatchEvent(new Event('seeked'));await Promise.resolve();assert.equal(resolved,false);
  video.readyState=2;video.dispatchEvent(new Event('canplay'));await initial;assert.equal(video.listenerCount(),0);
  video.seeking=true;resolved=false;
  const next=waitForPoseVideoFrame(video,{timeSeconds:.2}).then(frame=>{resolved=true;return frame;});
  video.currentTime=.2;video.dispatchEvent(new Event('loadeddata'));await Promise.resolve();assert.equal(resolved,false);
  video.seeking=false;video.readyState=1;video.dispatchEvent(new Event('seeked'));await Promise.resolve();assert.equal(resolved,false);
  video.readyState=2;video.currentTime=0;video.dispatchEvent(new Event('loadeddata'));await Promise.resolve();assert.equal(resolved,false);
  video.currentTime=.2;video.dispatchEvent(new Event('timeupdate'));assert.deepEqual(await next,{width:320,height:180});assert.equal(video.listenerCount(),0);
});

test('video readiness cancels or fails without leaving media listeners behind',async()=>{
  const video=new DecodingVideo(),controller=new AbortController();
  const pending=waitForPoseVideoFrame(video,{signal:controller.signal});
  controller.abort();await assert.rejects(pending,{name:'AbortError'});assert.equal(video.listenerCount(),0);
  const failed=waitForPoseVideoFrame(video);video.error={code:3};video.dispatchEvent(new Event('error'));
  await assert.rejects(failed,/media error 3/);assert.equal(video.listenerCount(),0);
  video.videoWidth=320;video.videoHeight=180;
  await assert.rejects(waitForPoseVideoFrame(video),/media error 3/);assert.equal(video.listenerCount(),0);
});
