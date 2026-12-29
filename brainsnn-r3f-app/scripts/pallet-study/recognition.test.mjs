import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {palletFixture} from './fixture.mjs';

// Only the account and remote model boundary are simulated. Decode the video,
// sample its pixels, bind results and edit the timeline in the real modules.
const remote=`
  export const shared=()=>window.access.connected, readShared=async()=>[], writeShared=async()=>{throw Error('Unexpected approval');};
  window.access={connected:false,managed:false,epoch:1};
  window.calls=[];
  window.changeConnection=(connected,managed=false)=>{
    window.access={connected,managed,epoch:access.epoch+1};
    window.dispatchEvent(new Event('pallet-workspace'));
  };
  export function recognitionAccess(){return window.access;}
  export async function recognizePallet(data,key,signal){
    calls.push({data,key});
    if(window.hold)await new Promise(resolve=>{window.finish=resolve;});
    if(window.failure)throw new Error('Gateway unavailable.');
    const times=[0,2,7,9.5,12];
    return {schema:'brainsnn.pallet.labels.v1',method:'sam-qwen',
      sha256:window.mismatch?'f'.repeat(64):data.sha256,durationSec:data.durationSec,
      actions:['pickup','loaded','drop','return'].map((label,i)=>({
        label,startSec:times[i],endSec:times[i+1],confidence:.8})),
      tracks:[1,2,3].map(i=>({timeSec:i,x:.15*i,y:.5,w:.15,h:.18}))};
  }`;
const html=`
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <link rel="stylesheet" href="style.css"><link rel="stylesheet" href="lab.css">
  <link rel="stylesheet" href="capture.css"><link rel="stylesheet" href="recognition.css">
  <main></main>
  <script type="module">
    import {mountLabeler} from './labeler.mjs';
    import {mountCapture} from './capture.mjs';
    window.cleanup=mountCapture(document.querySelector('main'),data=>window.chosen=data,
      {distanceM:60,loadKg:800},mountLabeler);
  </script>`;
test('SAM and Qwen require private review, a matching clip, active workspace and fresh permission',
  {skip:process.env.CAPTURE_BROWSER!=='1'},async t=>{
    const apple=process.env.MOTION_WEBKIT==='1';
    const {webkit,chromium}=createRequire(import.meta.url)('playwright');
    const b=apple?await webkit.launch({executablePath:webkit.executablePath()}):
      await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--disable-dev-shm-usage','--disable-gpu']});
    const root=await mkdtemp(join(tmpdir(),'model-review-'));
    t.after(async()=>{await b.close();await rm(root,{recursive:true,force:true});});
    const path=palletFixture(join(root,apple?'private.mov':'private.webm'));
    const bytes=await readFile(path);
    const page=await b.newPage({viewport:{width:320,height:690},isMobile:true,hasTouch:true});
    page.setDefaultTimeout(24000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',async route=>{
      const {origin,pathname,protocol}=new URL(route.request().url());
      if(protocol==='blob:'||protocol==='data:')return route.continue();
      if(origin!=='https://fixture.test'||route.request().method()!=='GET'){
        errors.push(route.request().url());
        return route.abort();
      }
      if(pathname==='/')return route.fulfill({contentType:'text/html',body:html});
      const file=pathname;
      const body=pathname==='/workspace.mjs'?remote:
        await readFile(new URL('../../public/pallet-study'+file,import.meta.url),'utf8');
      await route.fulfill({contentType:file.endsWith('css')?'text/css':'text/javascript',body});
    });
    await page.goto('https://fixture.test/');
    const preview=async()=>{
      await page.click('[data-preview]');
      await page.waitForSelector('[data-samples] img');
      assert.ok(await page.isDisabled('[data-send]'));
      assert.equal(await page.evaluate(()=>document.body.scrollWidth<=innerWidth),true);
    };
    const text=async hasText=>page.locator('[data-note]').filter({hasText}).waitFor();
    const uses=()=>page.evaluate(()=>window.calls.length);
    await page.setInputFiles('[capture]',path);
    await page.waitForSelector('.action-entry');
    await page.click('.pm-models summary');
    assert.ok(await page.isDisabled('[data-preview]'));
    await page.evaluate(()=>changeConnection(true));
    await preview();
    await page.check('[data-permit]');
    assert.ok(await page.isDisabled('[data-send]'));
    await page.fill('[data-key]','operator-key');
    assert.ok(await page.isDisabled('[data-send]'));
    assert.equal(await uses(),0);
    await page.check('[data-permit]');
    await page.click('[data-send]');
    await text('proposals ready');
    assert.equal(await page.locator('[data-key]').count(),0);
    assert.equal(await uses(),1);
    const {data,key}=await page.evaluate(()=>calls[0]);
    assert.equal(key,'operator-key');
    assert.deepEqual(Object.keys(data).sort(),['consent','durationSec','frames','sha256']);
    assert.equal(data.consent,true);
    assert.equal(data.durationSec,12);
    assert.equal(data.sha256,createHash('sha256').update(bytes).digest('hex'));
    assert.equal(data.frames.length,48);
    assert.ok(new Set(data.frames.map(f=>f.jpeg)).size>3);
    for(const [i,frame] of data.frames.entries()){
      assert.deepEqual(Object.keys(frame).sort(),['jpeg','timeSec']);
      assert.equal(frame.timeSec,Math.round(i*2.5)/10);
      const jpg=Buffer.from(frame.jpeg,'base64');
      assert.equal(jpg.readUInt16BE(),0xffd8);
      assert.equal(jpg.length<65536,true);
    }
    assert.equal(await page.inputValue('[name=dropSec]'),'9.5');
    assert.ok(await page.isDisabled('[data-apply]'));
    await page.click('.split-wait');
    assert.equal(await page.locator('.action-entry').count(),5);
    await page.getByRole('button',{name:'Remove wait'}).click();
    assert.equal(await page.locator('.action-entry').count(),4);
    await page.click('.split-wait');
    await page.check('.pm-review input');
    await page.click('[data-apply]');
    const result=await page.evaluate(()=>window.chosen);
    assert.equal(result.evidence.annotation.method,'sam-qwen');
    assert.deepEqual(result.evidence.annotation.actions.map(a=>a.label),['pickup','loaded','wait','drop','return']);
    assert.doesNotMatch(JSON.stringify(result),/jpeg|sha256|operator-key|private/);
    await page.evaluate(()=>{changeConnection(true,true);window.mismatch=true;});
    await page.click('.pm-models summary');
    await preview();
    assert.ok(await page.isHidden('[data-key]'));
    await page.check('[data-permit]');
    await page.click('[data-send]');
    await text('different video');
    assert.equal(await page.evaluate(()=>calls.at(-1).key),'');
    assert.equal(await page.inputValue('[name=dropSec]'),'9.5');
    await preview();
    await page.evaluate(()=>{window.mismatch=false;window.failure=true;});
    await page.check('[data-permit]');
    await page.click('[data-send]');
    await text('Gateway unavailable.');
    assert.equal(await page.locator('[data-permit]').count(),0);
    assert.equal(await page.locator('.action-entry').count(),5);
    await preview();
    await page.evaluate(()=>{window.failure=false;window.hold=true;});
    await page.check('[data-permit]');
    await page.click('[data-send]');
    await page.waitForFunction(()=>!!window.finish);
    await page.evaluate(()=>{changeConnection(false);window.finish();});
    await text('Workspace changed');
    assert.ok(await page.isDisabled('[data-preview]'));
    assert.equal(await uses(),4);
    await page.evaluate(()=>changeConnection(true,true));
    const trailer=Buffer.from('freebrainsnn.pallet.synthetic.v1');
    const size=Buffer.alloc(4);
    size.writeUInt32BE(trailer.length+4);
    await page.setInputFiles('[capture]',{name:apple?'pallet.mov':'pallet.webm',
      mimeType:apple?'video/quicktime':'video/webm',buffer:Buffer.concat([bytes,size,trailer])});
    await page.locator('[data-source-warning]').filter({hasText:'Synthetic replay'}).waitFor();
    assert.ok(await page.isDisabled('[data-preview]'));
    await page.evaluate(()=>cleanup());
    assert.deepEqual(errors,[]);
  });
