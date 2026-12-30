// PALLET_URL is the capturing app. Set PALLET_PEER to test the other origin
// and MOTION_WEBKIT=1 for an H.264 MOV in iPhone-sized WebKit.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {palletFixture} from './fixture.mjs';

test('Grace builds a private editable scene, screens an obstruction and reopens it in the peer app',
  {skip:!process.env.PALLET_URL},async t=>{
    const apple=process.env.MOTION_WEBKIT==='1';
    const {chromium,webkit,devices}=createRequire(import.meta.url)('playwright');
    const browser=apple ? await webkit.launch({executablePath:webkit.executablePath()}) :
      await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--disable-dev-shm-usage','--disable-gpu']});
    t.after(()=>browser.close());
    const dir=await mkdtemp(join(tmpdir(),'grace-studio-'));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const clip=palletFixture(join(dir,apple?'private-source.mov':'private-source.webm'));
    const errors=[];
    async function load(base,mobile){
      const url=new URL('/pallet-study.html#studio',base);
      const page=await browser.newPage({
        ...(mobile?devices['iPhone 15']:{}),viewport:{width:mobile?390:1280,height:844},reducedMotion:'reduce',
      });
      page.setDefaultTimeout(25000);
      page.on('pageerror',e=>errors.push(e.message));
      page.on('request',r=>{
        if (!['GET','HEAD'].includes(r.method()) ||
            (!/^(blob:|data:)/.test(r.url()) && new URL(r.url()).origin!==url.origin)) errors.push(r.url());
      });
      page.on('dialog',dialog=>dialog.accept());
      await page.goto(url.href);
      await page.waitForSelector('#studio-distance');
      return page;
    }
    async function fits(page){
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1 &&
        document.body.scrollWidth<=innerWidth+1),'The studio must fit horizontally.');
    }
    async function download(page,id){
      const [event]=await Promise.all([page.waitForEvent('download'),page.click(id)]);
      const raw=await readFile(await event.path(),'utf8');
      assert.doesNotMatch(raw,/private-source|\.webm|\.mov\b|filename|blob:|data:image|data:video|preview|approvedAt|fingerprint/i);
      return raw;
    }
    const phone=await load(process.env.PALLET_URL,true);
    await phone.fill('#studio-distance','8');
    await phone.setInputFiles('#studio-upload',clip);
    await phone.waitForSelector('canvas#studio-frame');
    const names=await phone.locator('#studio-object option').allTextContents();
    const truck=names.findIndex(label=>/forklift/i.test(label));
    assert.ok(truck>=0 && names.some(label=>/pallet/i.test(label)),names.join(', '));
    await fits(phone);
    await phone.selectOption('#studio-object',{index:truck});
    const label='Dock 8 truck';
    await phone.fill('#studio-name',label);
    await phone.selectOption('#studio-shape','template');
    await phone.click('#studio-update');
    assert.ok((await phone.textContent('#studio-object option:checked')).includes(label));
    const verdict=phone.locator('#studio-verdict');
    assert.doesNotMatch(await verdict.innerText(),/hold/i);
    await phone.click('#studio-add');
    await verdict.filter({hasText:/hold/i}).waitFor();
    assert.equal(await phone.locator('#studio-object option').count(),names.length+1);
    await fits(phone);
    await phone.click('#studio-remove');
    assert.equal(await phone.locator('#studio-object option').count(),names.length);
    assert.doesNotMatch(await verdict.innerText(),/hold/i);
    await phone.selectOption('#studio-light','night');
    const raw=await download(phone,'#studio-save');
    const packet=JSON.parse(raw);
    assert.equal(packet.schema,'grace.pallet.scene.v1');
    assert.equal(packet.simulationOnly,true);
    assert.equal(packet.scene.distanceM,8);
    assert.equal(packet.light,'night');
    const vehicle=packet.scene.objects.find(o=>o.kind==='forklift');
    assert.equal(vehicle.label,label);
    assert.equal(vehicle.template,true);
    assert.equal(vehicle.source,'video-motion');
    assert.ok(vehicle.profile.length>=3 && vehicle.track.length>=3);
    assert.ok(packet.scene.objects.some(o=>o.kind==='pallet' && o.track.length>=3));
    const script=await download(phone,'#studio-blender');
    assert.match(script,/bpy\.data\.meshes\.new/);
    assert.ok(script.includes(label));
    assert.match(script,/keyframe_insert/);

    const peer=await load(process.env.PALLET_PEER||process.env.PALLET_URL,false);
    await peer.setInputFiles('#studio-file',{name:'dock.json',mimeType:'application/json',buffer:Buffer.from(raw)});
    await peer.locator('#studio-object option').filter({hasText:label}).waitFor({state:'attached'});
    assert.equal(await peer.inputValue('#studio-light'),'night');
    assert.equal(await peer.inputValue('#studio-shape'),'template');
    assert.equal(Number(await peer.inputValue('#studio-distance')),8);
    assert.ok(await peer.isHidden('#studio-frame'));
    assert.doesNotMatch(await peer.innerText('#studio-verdict'),/hold/i);
    const reopened=JSON.parse(await download(peer,'#studio-save'));
    assert.deepEqual(reopened.scene,packet.scene);
    assert.deepEqual(reopened.settings,packet.settings);
    await fits(peer);
    await peer.click('#studio-add');
    await peer.locator('#studio-verdict').filter({hasText:/hold/i}).waitFor();
    assert.deepEqual(errors,[]);
  });
