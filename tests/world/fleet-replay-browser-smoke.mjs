import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {extname} from 'node:path';
import {fleetExample, analyzeFleetHistory} from '../../brainsnn-r3f-app/public/world/fleet-history.mjs';

const {chromium} = createRequire(new URL('../../brainsnn-r3f-app/package.json',import.meta.url))('playwright');
const root = new URL('../../brainsnn-r3f-app/public/',import.meta.url);
const types = {'.html':'text/html','.css':'text/css','.mjs':'application/javascript','.js':'application/javascript',
  '.woff2':'font/woff2','.svg':'image/svg+xml','.json':'application/json'};

async function exercise(browser,width) {
  const page = await browser.newPage({viewport:{width,height:950},reducedMotion:'no-preference'});
  const errors = [];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async route=>{
    const req = route.request(), url = new URL(req.url());
    const path = new URL('.'+url.pathname,root);
    if (req.method()!=='GET' || url.origin!=='https://local.test' || !path.href.startsWith(root.href)) {
      errors.push(req.url());
      return route.abort();
    }
    try {
      await route.fulfill({body:await readFile(path),contentType:types[extname(path.pathname)]});
    } catch { await route.fulfill({status:404}); }
  });
  await page.goto('https://local.test/world/fleet-history.html');
  const replay=page.locator('#replay'), summary=replay.locator('summary');
  const layer=page.locator('#replay-layer'), map=page.locator('#map');
  const robot=page.locator('#replay-robot'), run=page.locator('#replay-run');
  const play=page.locator('#replay-play'), time=page.locator('#replay-time');
  const speed=page.locator('#replay-speed'), state=page.locator('#replay-state');
  const image=canvas=>canvas.evaluate(c=>c.toDataURL());
  const seek=ms=>time.evaluate((slider,ms)=>{
    slider.value=String(ms);
    slider.dispatchEvent(new Event('input',{bubbles:true}));
  },ms);
  async function ensureOpen() {
    if (!await replay.evaluate(d=>d.open)) await summary.click();
    await layer.waitFor({state:'visible'});
  }
  async function assertPaused() {
    const position=await time.inputValue();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    assert.equal(await time.inputValue(),position);
    assert.match(await play.innerText(),/play/i);
  }
  const load=data=>page.setInputFiles('#file',{name:'tracks.json',mimeType:'application/json',
    buffer:Buffer.from(JSON.stringify(data))});

  await page.locator('#report').waitFor();
  assert.ok(await layer.isHidden());
  await ensureOpen();
  const heatmap=await image(map);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.deepEqual(await layer.boundingBox(),await map.boundingBox());
  await map.scrollIntoViewIfNeeded();
  await map.press('ArrowRight');
  const probe=await page.locator('#probe').boundingBox();
  const selection=await page.locator('#cell').innerText();
  await map.press('ArrowRight');
  await page.mouse.click(probe.x+probe.width/2,probe.y+probe.height/2);
  assert.equal(await page.locator('#cell').innerText(),selection,'the replay layer allows inspection of the underlying map');
  assert.equal(await time.inputValue(),'0');
  await assertPaused();
  assert.equal(await robot.inputValue(),'R01');
  const first=await image(layer);
  await seek(4000);
  assert.match(await speed.innerText(),/0\.50 m\/s/);
  assert.match(await state.innerText(),/moving/i);
  assert.ok(await image(layer)!==first);
  assert.ok(await image(map)===heatmap,'the overlay must leave analytical cells intact');
  await play.click();
  await page.waitForFunction(()=>+document.getElementById('replay-time').value>4000);
  await play.click();
  await assertPaused();
  await play.click();
  await page.selectOption('#metric','waitingS');
  await assertPaused();
  assert.ok(+await time.inputValue()>=4000);
  await play.click();
  await robot.selectOption('R02');
  await assertPaused();
  assert.equal(await time.inputValue(),'0');
  await play.click();
  await page.selectOption('#weekday','1');
  await ensureOpen();
  await assertPaused();
  assert.equal(await time.inputValue(),'0');
  await play.click();
  await summary.click();
  await layer.waitFor({state:'hidden'});
  await ensureOpen();
  await assertPaused();

  // Short, unambiguous runs on opposite sides of a gap. Only the chosen
  // layout belongs in the replay, even with the comparison enabled.
  const fixture=fleetExample();
  fixture.source='simulated';
  fixture.sourceId='two-intervals';
  const sample=(ms,x,layout='before')=>({robot:'<cart>',layout,
    time:new Date(Date.UTC(2026,11,14,14)+ms).toISOString(),x,z:5,state:'moving'});
  fixture.samples=[sample(0,2),sample(2000,6),sample(15000,12),sample(16500,13.5),
    sample(17000,18,'after'),sample(18000,19,'after')];
  await play.click();
  await load(fixture);
  await page.locator('#context').filter({hasText:fixture.sourceId}).waitFor();
  await ensureOpen();
  await assertPaused();
  assert.equal(await time.inputValue(),'0');
  assert.equal(await time.getAttribute('max'),'2000');
  assert.equal(await run.getAttribute('max'),'2');
  assert.equal(await robot.inputValue(),'<cart>');
  assert.equal(await robot.locator('cart').count(),0);
  await seek(1950);
  await play.click();
  await page.waitForFunction(()=>document.getElementById('replay-time').value==='2000');
  await assertPaused();
  assert.equal(await run.inputValue(),'1','playback stops at a gap');
  assert.match(await state.innerText(),/Run ended/i);
  await seek(500);
  assert.match(await speed.innerText(),/2\.00 m\/s/);
  await play.click();
  await run.fill('2');
  await run.press('Tab');
  await assertPaused();
  assert.equal(await time.getAttribute('max'),'1500');
  assert.ok(await page.locator('#replay-next').isDisabled());
  await page.click('#replay-prev');
  assert.equal(await run.inputValue(),'1');
  assert.ok(await page.locator('#replay-prev').isDisabled());
  await page.click('#replay-next');
  assert.equal(await run.inputValue(),'2');
  assert.equal(await time.inputValue(),'0');
  await seek(500);
  assert.match(await speed.innerText(),/1\.00 m\/s/);
  const [file] = await Promise.all([page.waitForEvent('download'),page.click('#download')]);
  const saved = JSON.parse(await readFile(await file.path(),'utf8'));
  assert.deepEqual(saved,analyzeFleetHistory(fixture,{layout:'before',compareLayout:'after',startHour:0,endHour:24}));

  await play.click();
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.waitForFunction(()=>document.getElementById('replay-play').disabled);
  await seek(300);
  const manual=await image(layer);
  await seek(1250);
  assert.ok(await image(layer)!==manual);
  assert.equal(await time.inputValue(),'1250');
  assert.match(await speed.innerText(),/1\.00 m\/s/);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.selectOption('#weekday','2');
  await page.locator('#status').filter({hasText:'No continuous'}).waitFor();
  assert.ok(await layer.isHidden());
  await load({samples:[]});
  await page.locator('#status.error').waitFor();
  assert.ok(await layer.isHidden());
  assert.ok(await page.locator('#download').isDisabled());
  assert.deepEqual(errors,[]);
  await page.close();
}

const browser = await chromium.launch({headless:true,executablePath:process.env.BRAINSNN_CHROMIUM || process.env.CHROMIUM_PATH});
try {
  for (const width of [1440,390]) await exercise(browser,width);
} finally { await browser.close(); }
console.log('Fleet replay browser smoke passed on desktop and phone.');
