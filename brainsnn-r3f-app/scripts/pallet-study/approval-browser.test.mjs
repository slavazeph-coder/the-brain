import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {readFile, mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {palletFixture} from './fixture.mjs';

test('Grace labels a moving clip, requires separate consent, keeps learning local and replays synthetic cases',
  {skip:!process.env.PALLET_URL},async t=>{
    const root=await mkdtemp(join(tmpdir(),'review-'));
    const apple=process.env.MOTION_WEBKIT==='1';
    const {webkit,chromium,devices}=createRequire(import.meta.url)('playwright');
    const b=apple?await webkit.launch({executablePath:webkit.executablePath()}):await chromium.launch({
      executablePath:process.env.CHROMIUM_PATH,args:['--disable-dev-shm-usage','--disable-gpu']});
    t.after(async()=>{await b.close();await rm(root,{recursive:true,force:true});});
    const path=palletFixture(join(root,apple?'private.mov':'private.webm'));
    const bytes=await readFile(path);
    const url=new URL('/pallet-study.html',process.env.PALLET_URL);
    const page=await b.newPage({...devices['iPhone 15'],viewport:{width:390,height:844},reducedMotion:'reduce'});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>{
      if(!['GET','HEAD'].includes(r.method())||(!r.url().startsWith('blob:')&&new URL(r.url()).origin!==url.origin))errors.push(r.url());
    });
    page.on('dialog',d=>d.accept());
    page.setDefaultTimeout(25000);
    const text=async(id,hasText)=>page.locator(id).filter({hasText}).waitFor({state:'visible'});
    const download=async id=>{
      const [event]=await Promise.all([page.waitForEvent('download'),page.click(id)]);
      return JSON.parse(await readFile(await event.path(),'utf8'));
    };
    const narrow=async()=>assert.ok(await page.evaluate(()=>[document.body,...document.querySelectorAll('dialog[open]')].every(
      e=>e.scrollWidth<=e.clientWidth+1)));
    const capture=async()=>{
      await page.click('#record');
      await page.setInputFiles('#capture [capture]',path);
      await page.waitForSelector('.action-entry');
      await page.waitForSelector('[data-label]:not(:disabled)');
      await narrow();
    };
    const use=async()=>{
      await page.check('#capture input[type=checkbox]');
      await page.click('[data-apply]');
      await page.waitForSelector('#capture',{state:'hidden'});
      await page.waitForSelector('#phases span');
    };
    await page.goto(url.href);
    await page.waitForSelector('#matrix button');
    await capture();
    assert.equal(await page.locator('.action-entry').count(),6);
    assert.match(await page.innerText('.label-editor'),/Wait/);
    assert.ok(await page.isDisabled('[data-apply]'));
    await page.getByRole('button',{name:'Remove wait'}).click();
    assert.equal(await page.locator('.action-entry').count(),4);
    await page.getByRole('button',{name:'Add wait'}).first().click();
    await page.check('#capture input[type=checkbox]');
    await page.fill('[name=dropSec]','9.5');
    assert.equal(await page.isChecked('#capture input[type=checkbox]'),false);
    assert.equal(await page.locator('.action-entry input').nth(4).inputValue(),'9.5');
    await use();
    await page.waitForSelector('#permission');
    assert.equal(await page.innerText('#run-count'),'0 approved');
    assert.ok(await page.isDisabled('#approve'));
    const saved=await download('#save');
    assert.equal(saved.evidence.annotation.actions[4].endSec,9.5);
    assert.doesNotMatch(JSON.stringify(saved),/private|fingerprint|sha256|suggested|approvedAt|tracks/);
    await page.check('#consent');await page.click('#approve');
    await text('#learn-note','Approved for learning');
    await page.reload();await page.click('#open-history');await text('#run-count','1 approved');
    const training=await download('#export-runs');
    assert.equal(training.runs.length,1);
    assert.equal(training.runs[0].observed[4].endSec,9.5);
    assert.doesNotMatch(JSON.stringify(training),/private|blob:|sha256|"id"|approvedAt/);
    await page.setInputFiles('#study-file',{name:'study.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(saved))});
    await text('#origin','Imported');
    assert.ok(await page.isHidden('#permission'));
    await capture();await use();
    await text('#learn-note','Approved for learning');
    assert.ok(await page.isHidden('#permission'));
    await page.click('#open-history');
    await page.click('#runs button');await text('#run-count','0 approved');
    await page.click('#record');
    await page.setInputFiles('#capture [capture]',path);
    await page.waitForSelector('[name=dropSec]');
    const upload=data=>page.setInputFiles('[data-json]',{name:'masks.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data))});
    const payload={schema:'brainsnn.pallet.labels.v1',method:'sam-qwen',durationSec:12,actions:saved.evidence.annotation.actions,
      tracks:[0,1,2].map(i=>({timeSec:i,x:i*.2,y:.5,w:.1,h:.12})),sha256:createHash('sha256').update(bytes).digest('hex')};
    await upload({...payload,sha256:'f'.repeat(64)});
    await text('[data-note]','different video');
    await upload(payload);await text('[data-note]','Matched file');
    await use();await text('#review-source','SAM + Qwen');
    await page.fill('#request','Run 100 synthetic shifts');await page.click('#ask button');
    await text('#lab-message','100 synthetic shifts');
    await page.click('#all-fleets');assert.equal(await page.locator('.lab-row').count(),12);
    await page.click('#browse');
    await page.selectOption('#case-fleet','visionnav-1');await page.selectOption('#case',{value:'2'});
    await text('#trial-title','recovery');await page.click('#jump');
    assert.ok(Number(await page.inputValue('#test-seek'))>0);
    await narrow();
    const scene=await download('#truth');
    assert.ok(scene.simulationOnly&&scene.actions.some(a=>a.cause==='drop-recovery'));
    assert.doesNotMatch(JSON.stringify(scene),/evidence|filename|manualSec|blob:|private/);
    await page.click('#trial .close');
    await page.click('.lab-row:first-child button');await page.click('#trial .close');
    assert.equal(await page.innerText('#run-count'),'0 approved');
    await page.fill('#trial-seed','7');
    assert.equal(await page.isHidden('#results'),true);
    await page.click('#record');
    const trailer=Buffer.from('freebrainsnn.pallet.synthetic.v1');
    const length=Buffer.alloc(4);
    length.writeUInt32BE(trailer.length+4);
    await page.setInputFiles('#capture [capture]',{name:apple?'renamed.mov':'renamed.webm',
      mimeType:apple?'video/quicktime':'video/webm',buffer:Buffer.concat([bytes,length,trailer])});
    await text('[data-source-warning]','Synthetic replay');
    await page.waitForSelector('.action-entry');
    await page.fill('[name=dropSec]','9.5');
    assert.ok(await page.isDisabled('#capture input[type=checkbox]'));
    assert.ok(await page.isDisabled('[data-apply]'));
    await page.click('[data-clear]');
    await page.setInputFiles('#capture [capture]',path);
    await page.waitForSelector('#capture input[type=checkbox]:enabled');
    assert.ok(await page.isHidden('[data-source-warning]'));
    await narrow();
    assert.deepEqual(errors,[]);
  });

test('three reviews change the next proposed boundary and deleting one rolls back the update',
  {skip:!process.env.PALLET_URL},async t=>{
    const root=await mkdtemp(join(tmpdir(),'grace-learning-'));
    const {chromium}=createRequire(import.meta.url)('playwright');
    const b=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
      args:['--disable-dev-shm-usage','--disable-gpu']});
    t.after(async()=>{await b.close();await rm(root,{recursive:true,force:true});});
    const p=await b.newPage({reducedMotion:'reduce'});
    p.on('dialog',d=>d.accept());
    const errors=[];p.on('pageerror',e=>errors.push(e.message));
    p.setDefaultTimeout(15000);
    await p.goto(new URL('/pallet-study.html',process.env.PALLET_URL).href);
    const clips=Array.from({length:4},(_,i)=>palletFixture(join(root,i+'.webm'),i));
    const label=async file=>{
      await p.click('#record');
      await p.setInputFiles('#capture [capture]',file);
      await p.waitForSelector('.action-entry');
      return Number(await p.inputValue('[name=dropSec]'));
    };
    for(let i=0;i<3;i++){
      const original=await label(clips[i]);
      assert.equal(original,9);
      await p.fill('[name=dropSec]','10');
      await p.check('#capture input[type=checkbox]');
      await p.click('[data-apply]');
      await p.check('#consent');
      await p.click('#approve');
      await p.locator('#learn-note').filter({hasText:'Approved for learning'}).waitFor();
    }
    await p.reload();
    await p.click('#open-history');
    await p.locator('#validation').filter({hasText:'Validated corrections active'}).waitFor();
    await p.click('#use-history');
    assert.match(await p.innerText('#parameters'),/12 s manual/);
    assert.equal(await label(clips[3]),9.6);
    await p.fill('#capture [name=distanceM]','100');
    assert.equal(await p.inputValue('[name=dropSec]'),'9');
    await p.click('#capture .close');
    await p.click('#open-history');
    await p.locator('#runs button').first().click();
    await p.locator('#run-count').filter({hasText:'2 approved'}).waitFor();
    assert.equal(await label(clips[3]),9);
    await p.click('#capture .close');
    await p.click('#forget');
    await p.locator('#run-count').filter({hasText:'0 approved'}).waitFor();
    assert.deepEqual(errors,[]);
  });
