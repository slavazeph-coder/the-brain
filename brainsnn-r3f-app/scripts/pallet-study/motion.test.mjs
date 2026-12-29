import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {motionTimeline} from '../../public/pallet-study/motion.mjs';
import {palletFixture} from './fixture.mjs';

function track(project, position) {
  return Array.from({length:61},(_,i) => {
    const t=i/5;
    const s=position ? position(t) :
      t<2 ? 0 : t<4 ? (t-2)/4 : t<5 ? .5 : t<7 ? (t-3)/4 : t<9 ? 1 : (12-t)/3;
    return {timeSec:10+t,w:.06,h:.08,...project(s)};
  });
}
const horizontal = s => ({x:.1+s*.7,y:.5});
function check(actions, offset=0, tolerance=.01) {
  assert.deepEqual(actions.map(a=>a.label),['pickup','loaded','wait','loaded','drop','return']);
  const marks = [0,2,4,5,7,9,12];
  actions.forEach((a,i) => {
    assert.ok(a.startSec<a.endSec && a.confidence>0 && a.confidence<1);
    assert.ok(Math.abs(a.startSec-offset-marks[i])<=tolerance,JSON.stringify(a));
    assert.equal(a.endSec,i===actions.length-1 ? 12+offset : actions[i+1].startSec);
  });
}

test('fixed-camera phases use direction, dwell and observed timing on either axis',()=>{
  for(const project of [horizontal,s=>({x:.82-s*.64,y:.72-s*.32}),s=>({x:.4,y:.85-s*.73})])
    check(motionTimeline(track(project)),10);
  const fastTurn = track(horizontal,t=> t<1 ? 0 : t<3 ? (t-1)/2 : t<5 ? 1 : (12-t)/7);
  const phases = motionTimeline(fastTurn);
  assert.deepEqual(phases.map(a=>a.label),['pickup','loaded','drop','return']);
  assert.equal(phases[2].endSec,15);
});

test('return queues are separate from the drop and the empty travel',()=>{
  const points=track(horizontal,t=> t<2?0:t<5?(t-2)/3:t<6?1:t<8?1-(t-6)/4:t<10?.5:(12-t)/4);
  const actions=motionTimeline(points);
  assert.deepEqual(actions.map(a=>a.label),['pickup','loaded','drop','return','wait','return']);
  assert.equal(actions[4].startSec,18);
  assert.equal(actions[4].endSec,20);
});

test('motion abstains on incomplete, stationary, ambiguous and invalid tracks',()=>{
  for (const samples of [
    [],track(horizontal,()=>.3),track(horizontal,t=>t/12),
    track(horizontal,t=>t<2?0:t<7?(t-2)/5:(12-t)/5),
    track(horizontal,t=>Math.abs(Math.sin(t*2))),
    track(horizontal).map((p,i)=>i===3?{...p,timeSec:NaN}:p),
    track(horizontal).map((p,i)=>i===9?{...p,x:1}:p),
    track(horizontal).filter((_,i)=>i<10 || i>25)
  ]) assert.throws(()=>motionTimeline(samples),/complete move/);
});

test('mobile browser reads the real moving fixture without uploading, restores time and can cancel',
  {skip:process.env.CAPTURE_BROWSER!=='1'}, async t=>{
    const dir=await mkdtemp(join(tmpdir(),'motion-test-'));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const apple=process.env.MOTION_WEBKIT==='1';
    const path=palletFixture(join(dir,apple?'pallet.mov':'pallet.webm'));
    const staticPath=join(dir,apple?'still.mov':'still.webm');
    execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=s=240x144:d=8:r=10','-c:v',apple?'libx264':'libvpx','-threads','1',staticPath]);
    const {chromium,webkit}=createRequire(import.meta.url)('playwright');
    const browser=apple ? await webkit.launch({executablePath:webkit.executablePath()}) :
      await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--disable-dev-shm-usage','--disable-gpu']});
    t.after(()=>browser.close());
    const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    const unexpected=[];
    page.on('pageerror',err=>unexpected.push(err.message));
    await page.route('**/*',async route=>{
      const url=route.request().url();
      if(url.startsWith('blob:https://local.test/')) return route.continue();
      if(url==='https://local.test/') return route.fulfill({contentType:'text/html',body:
        '<input type=file><video preload="metadata" muted playsinline></video>'});
      if(url==='https://local.test/motion.mjs') return route.fulfill({
        contentType:'text/javascript',body:await readFile(new URL('../../public/pallet-study/motion.mjs',import.meta.url))
      });
      unexpected.push(url);
      return route.abort();
    });
    await page.goto('https://local.test/');
    async function open(file) {
      await page.setInputFiles('input',file);
      await page.evaluate(async()=>{
        const video=document.querySelector('video');
        if (video.src) URL.revokeObjectURL(video.src);
        const ready=new Promise((resolve,reject)=>{ video.onloadedmetadata=resolve;video.onerror=reject; });
        video.src=URL.createObjectURL(document.querySelector('input').files[0]);
        await ready;
        video.currentTime=1.5;
      });
    }
    await open(path);
    const result=await page.evaluate(async()=>{
      const {labelVideo}=await import('/motion.mjs');
      const video=document.querySelector('video');
      const progress=[];
      const data=await labelVideo(video,{onProgress:(n,total)=>progress.push([n,total])});
      return {data,time:video.currentTime,progress};
    });
    check(result.data.actions,0,.4);
    assert.equal(result.data.method,'motion');
    assert.deepEqual(result.progress.at(-1),[49,49]);
    assert.equal(result.time,1.5);
    assert.ok(result.data.tracks.length>=40);
    assert.ok(result.data.tracks.every(({timeSec,x,y,w,h})=>timeSec>=0 && timeSec<=12 && x>=0 && y>=0 && w>0 && h>0 && x+w<=1.00001 && y+h<=1.00001));
    assert.doesNotMatch(JSON.stringify(result.data),/pallet\.|blob:/);
    const abort=await page.evaluate(async()=>{
      const {labelVideo}=await import('/motion.mjs');
      const video=document.querySelector('video'), job=new AbortController();
      try { await labelVideo(video,{signal:job.signal,onProgress:n=>{if(n===5) job.abort();}}); }
      catch(error){ return [error.name,video.currentTime]; }
    });
    assert.deepEqual(abort,['AbortError',1.5]);
    await open(staticPath);
    await assert.rejects(page.evaluate(async()=>{
      const {labelVideo}=await import('/motion.mjs');
      return labelVideo(document.querySelector('video'));
    }), /complete move/);
    assert.deepEqual(unexpected,[]);
  });
