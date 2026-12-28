// Optional real-browser smoke. Run with a local Playwright install and Chromium.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { simulate, defaults, profiles } from '../../public/pallet-study/engine.mjs';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { /* optional browser dependency */ }

test('3D replay follows the shift and remains interactive on mobile', {skip: !chromium}, async t => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
    args:['--disable-gpu','--disable-dev-shm-usage']});
  t.after(()=>browser.close());
  const page = await browser.newPage({reducedMotion:'reduce'});
  const errors = [];
  page.on('pageerror',e=>errors.push(e.message));
  await page.setContent('<canvas style="width:860px;height:480px"></canvas>');
  await page.addScriptTag({type:'module',content:await readFile(new URL('../../public/pallet-study/scene.mjs',import.meta.url),'utf8')+
    '\nwindow.scene = createScene(document.querySelector("canvas"), s=>window.state=s);'});
  await page.waitForFunction(()=>window.scene);
  for(const [i,profile] of profiles.entries()) {
    const row = simulate(defaults, profile, i+2);
    const start = await page.evaluate(r=>{scene.setScenario(r);return state;},row);
    assert.equal(start.playing,false);
    assert.equal(start.waiting,i+1);
    const after = await page.evaluate(()=>{scene.seek(100);return state;});
    assert.ok(after.completed>=1);
    assert.equal(await page.evaluate(()=>{scene.seek(1e8);return state.completed;}),row.completed);
  }
  const snap = name => page.locator('canvas').screenshot(process.env.SCENE_PREVIEW
    ? {path:process.env.SCENE_PREVIEW+'-'+name+'.png'} : {});
  await page.evaluate(()=>scene.seek(65));
  const first = await snap('iso');
  await page.mouse.move(350,140);await page.mouse.down();await page.mouse.move(390,190);await page.mouse.up();
  assert.notDeepEqual(await snap('orbit'),first);
  await page.evaluate(()=>{scene.view('top');scene.speed(32);scene.play();});
  await page.waitForFunction(()=>state.time>66);
  assert.equal(await page.evaluate(()=>{scene.pause();return state.playing;}),false);
  await snap('top');
  await page.evaluate(()=>{
    const canvas=document.querySelector('canvas');
    canvas.style.width='340px';canvas.style.height='270px';
    scene.reset();
  });
  await page.waitForFunction(()=>document.querySelector('canvas').width===340);
  await snap('phone');
  await page.evaluate(()=>scene.destroy());
  assert.deepEqual(errors,[]);
});
