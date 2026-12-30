import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {extractScene,reconstructVideo,calibrateScene,addRegion} from '../../public/pallet-study/reconstruct.mjs';
import {palletFixture} from './fixture.mjs';
import {sceneMeshes} from '../../public/pallet-study/mesh.mjs';
import {snapshot,openScene} from '../../public/pallet-study/twin.mjs';
import {plan} from '../../public/pallet-study/study.mjs';
import {defaults} from '../../public/pallet-study/engine.mjs';
import {physicsDefaults} from '../../public/pallet-study/physics.mjs';

// A side view. The load stays behind, the mast makes a non-rectangular
// silhouette, and a stationary coloured object is not part of the trajectory.
function clip({still=false,mirror=false,load=true}={}){
  const width=128,height=96;
  const times=Array.from({length:25},(_,i)=>i/2);
  const tracks=[];
  const frames=times.map(t=>{
    const rgba=new Uint8ClampedArray(width*height*4).fill(245);
    function paint(left,top,w,h,rgb){
      for(let y=top;y<top+h;y++) for(let x=left;x<left+w;x++)
        rgba.set([...rgb,255],4*(y*width+(mirror ? width-1-x : x)));
    }
    const forward=Math.min(90,Math.max(0,(t-1)*18));
    const offset=still?0:Math.round(Math.min(forward,(12-t)*22.5));
    paint(8+offset,54,18,10,[20,35,90]);
    paint(8+offset,45,7,9,[20,35,90]);
    if(load)paint(15+forward,46,10,8,[195,110,5]);
    paint(76,15,21,22,[20,125,40]);
    tracks.push({timeSec:t,x:(15+forward)/width,y:46/height,w:10/width,h:8/height});
    return rgba;
  });
  return {frames,width,height,times,dropSec:8,distanceM:9,tracks};
}
const tracked=opts=>extractScene({...clip(opts),tracks:[]});

test('one view yields separate contours, sampled colours, measured route scale and an empty return',()=>{
  for(const mirror of [true,false]){
    const scene=extractScene({...clip({mirror}),tracks:[],dropSec:mirror?8:undefined});
    const [truck,load,region]=scene.objects;
    assert.equal(scene.calibrated,false);
    assert.equal(scene.durationSec,12);
    assert.equal(truck.kind,'forklift');
    assert.ok(truck.profile.length>4);
    assert.ok(truck.profile.every(p=>p.every(v=>v>=0&&v<=1)));
    assert.equal(truck.color,'#14235a');
    assert.equal(truck.width,1.8);
    assert.equal(load.height,.8);
    assert.equal(load.color,'#c36e05');
    assert.equal(load.source,'video-motion');
    assert.equal(region.color,'#147d28');
    assert.equal(region.kind,'object');
    assert.equal(load.x,0);
    assert.equal(load.track.at(-1).x,9);
    assert.equal(load.track.at(-1).y,0);
    assert.equal(truck.x,truck.track.at(-1).x);
    assert.ok(truck.track.every((p,i)=>p.x+truck.width/2<=load.track[i].x-load.width/2+1e-6));
    assert.doesNotMatch(JSON.stringify(scene),/"(rgba|pixels|tracks|frames)":/);
  }
});

test('associate SAM proposals to foreground only, and flag an unobserved load instead of claiming separation',()=>{
  const run=clip();
  assert.equal(extractScene({...run,method:'sam-qwen'}).objects[1].source,'video-sam');
  const unseen=tracked({load:false});
  assert.equal(unseen.objects[1].source,'inferred');
  assert.ok(!unseen.objects[1].profile);
  assert.match(unseen.warnings.join(' '),/placeholder/);
});

test('insufficient movement allows local marking and measured rectification without inventing a track',()=>{
  const scene=tracked({still:true,load:false});
  assert.deepEqual(scene.objects,[]);
  const item=addRegion(scene,{x:76/128,y:15/96,w:21/128,h:22/96},'Stack','rack');
  assert.equal(item.objects[0].color,'#147d28');
  assert.equal(item.objects[0].label,'Stack');
  assert.equal(item.objects[0].track,undefined);
  const left=76/128, right=97/128, near=37/96;
  const calibrated=calibrateScene(item,[[left,near],[right,near],[.7,.2],[.6,.2]],6,3);
  assert.equal(calibrated.calibrated,true);
  assert.equal(calibrated.objects[0].x,3);
  assert.equal(calibrated.objects[0].z,1.5);
  assert.equal(calibrated.objects[0].width,6);
  assert.equal(scene.objects.length,0);
  assert.throws(()=>calibrateScene(item,[[0,0],[1,1],[1,0],[0,1]]),/corner/);
  assert.throws(()=>calibrateScene(item,[[0,0],[1,0],[1,0],[0,1]]),/corner/);
  assert.throws(()=>calibrateScene(item,[[0,0],[NaN,0],[1,1],[0,1]]),/corner/);
  assert.throws(()=>addRegion(scene,{x:1,y:0,w:1,h:1},'door'),/inside/);
  assert.throws(()=>addRegion(structuredClone(scene),{x:0,y:0,w:1,h:1},'door'),/Open a recording/);
});

test('measured floor projection updates normalized tracks and geometry together, preserving input',()=>{
  const original=tracked();
  const left=17/128,right=107/128;
  const scene=calibrateScene(original,[[left,80/96],[right,80/96],[right,48/96],[left,48/96]],18,4);
  assert.equal(scene.objects[1].z,0);
  assert.equal(scene.objects[1].track.at(-1).x,18);
  assert.equal(scene.objects[0].width,3.6);
  assert.equal(original.objects[1].track.at(-1).x,9);
});

test('observed and inferred meshes survive scene export without the selected frame or raw pixel regions',()=>{
  for(const load of [true,false]){
    const scene=addRegion(tracked({load}),{x:.2,y:.21,w:.12,h:.11},'Aisle rack','rack');
    scene.preview='data:image/jpeg;base64,private';
    const light='day';
    const state=plan({...defaults,distanceM:scene.distanceM});
    const data=snapshot(scene,{...physicsDefaults,aisleM:scene.aisleM},state,light);
    const file=JSON.stringify(data);
    assert.doesNotMatch(file,/preview|private|image|rect|pixel/);
    const rebuilt=openScene(JSON.parse(file));
    const meshes=sceneMeshes(rebuilt.scene);
    assert.equal(meshes.objects.length,scene.objects.length+1);
    assert.equal(meshes.objects[1].silhouette,true);
    assert.equal(meshes.objects[2].silhouette,load);
    assert.equal(rebuilt.scene.objects.at(-1).kind,'rack');
    assert.deepEqual(rebuilt.scene.objects[1].track,scene.objects[1].track);
  }
});

test('camera cuts and invalid input cannot become motion evidence',async()=>{
  const run=clip();
  for(let p=0;p<run.frames[6].length;p+=4) if(p%8===0)run.frames[6][p]=20;
  assert.deepEqual(extractScene(run).objects,[]);
  assert.throws(()=>extractScene({...run,distanceM:0}),/metre/);
  assert.throws(()=>extractScene({...run,dropSec:12}),/drop/);
  assert.throws(()=>extractScene({...run,width:16}),/frame/);
  assert.throws(()=>extractScene({...run,tracks:[{}]}),/region/);
  await assert.rejects(reconstructVideo({},{signal:AbortSignal.abort()}),{name:'AbortError'});
});

test('mobile decoder reconstructs the real fixture in the tab, restores playback time and supports cancellation',
  {skip:process.env.CAPTURE_BROWSER!=='1'},async t=>{
    const apple=process.env.MOTION_WEBKIT==='1';
    const {webkit,chromium}=createRequire(import.meta.url)('playwright');
    const browser=apple ? await webkit.launch({executablePath:webkit.executablePath()}) :
      await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--disable-dev-shm-usage','--disable-gpu']});
    t.after(()=>browser.close());
    const dir=await mkdtemp(join(tmpdir(),'reconstruct-'));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const video=palletFixture(join(dir,apple?'test.mov':'test.webm'));
    const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    const unexpected=[];
    page.on('pageerror',error=>unexpected.push(error.message));
    await page.route('**/*',async route=>{
      const url=route.request().url();
      if(url.startsWith('blob:https://local.test/'))return route.continue();
      if(url==='https://local.test/')return route.fulfill({contentType:'text/html',
        body:'<input type=file><video preload="metadata" muted playsinline></video>'});
      if(['https://local.test/motion.mjs','https://local.test/reconstruct.mjs'].includes(url))
        return route.fulfill({contentType:'text/javascript',body:await readFile(new URL('../../public/pallet-study'+new URL(url).pathname,import.meta.url))});
      unexpected.push(url);
      return route.abort();
    });
    await page.goto('https://local.test/');
    await page.setInputFiles('input',video);
    const result=await page.evaluate(async()=>{
      const {reconstructVideo}=await import('/reconstruct.mjs');
      const v=document.querySelector('video');
      const opened=new Promise((resolve,reject)=>{v.onloadedmetadata=resolve; v.onerror=reject;});
      v.src=URL.createObjectURL(document.querySelector('input').files[0]);
      await opened;
      v.currentTime=2;
      const scene=await reconstructVideo(v,{distanceM:12});
      const job=new AbortController();
      let cancelled;
      try{
        await reconstructVideo(v,{distanceM:12,signal:job.signal,onProgress:n=>{if(n===4)job.abort();}});
      }catch(err){cancelled=err.name;}
      return {time:v.currentTime,scene,cancelled};
    });
    assert.equal(result.time,2);
    assert.equal(result.cancelled,'AbortError');
    assert.match(result.scene.preview,/^data:image\/jpeg;base64,/);
    assert.deepEqual(result.scene.objects.map(o=>o.kind),['forklift','pallet']);
    assert.equal(result.scene.objects[1].source,'video-motion');
    assert.equal(result.scene.objects[1].track.at(-1).x,12);
    assert.deepEqual(unexpected,[]);
  });
