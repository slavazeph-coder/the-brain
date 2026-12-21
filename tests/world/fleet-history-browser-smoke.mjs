import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {extname} from 'node:path';
import {fleetExample, analyzeFleetHistory} from '../../brainsnn-r3f-app/public/world/fleet-history.mjs';

const {chromium} = createRequire(new URL('../../brainsnn-r3f-app/package.json',import.meta.url))('playwright');
const root = new URL('../../brainsnn-r3f-app/public/',import.meta.url);
const types = {'.html':'text/html','.css':'text/css','.mjs':'application/javascript','.js':'application/javascript',
  '.woff2':'font/woff2','.svg':'image/svg+xml','.json':'application/json'};
const browser = await chromium.launch({headless:true, executablePath:process.env.BRAINSNN_CHROMIUM || process.env.CHROMIUM_PATH});
try {
  for (const width of [1440,390]) {
    const page = await browser.newPage({viewport:{width,height:950}});
    const errors = [];
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',async route => {
      const req = route.request(), url = new URL(req.url());
      if (req.method()!=='GET' || url.origin!=='https://local.test') {
        errors.push(req.url());
        return route.abort();
      }
      const path = new URL('.'+url.pathname,root);
      if (!path.href.startsWith(root.href)) return route.abort();
      try {
        await route.fulfill({body:await readFile(path),contentType:types[extname(path.pathname)]});
      } catch { await route.fulfill({status:404}); }
    });
    await page.goto('https://local.test/world/fleet-history.html');
    const text = id => page.locator('#'+id).innerText();
    await page.locator('#report').waitFor();
    assert.match(await text('origin'), /Authored example/);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    const map = () => page.locator('#map').evaluate(canvas=>canvas.toDataURL());
    await page.locator('#map').press('ArrowRight');
    assert.match(await text('cell'),/samples .* dwell .* wait/);
    assert.ok(await page.locator('#probe').isVisible());
    const selection = await page.locator('#probe').boundingBox();
    const cell = await text('cell');
    await page.locator('#map').press('ArrowRight');
    await page.mouse.click(selection.x+selection.width/2,selection.y+selection.height/2);
    assert.equal(await text('cell'),cell);
    const dwell = await map();
    await page.selectOption('#metric','waitingS');
    assert.ok(dwell !== await map());
    await page.selectOption('#weekday','1');
    await page.selectOption('#start','9');
    await page.selectOption('#end','10');
    assert.equal(await text('distance'),'414 m');
    assert.match(await text('bottleneck'),/Aisle-B/);
    assert.match(await text('charger'),/East/);
    assert.match(await text('delta'),/less/);
    const [file] = await Promise.all([page.waitForEvent('download'),page.click('#download')]);
    const data = JSON.parse(await readFile(await file.path(),'utf8'));
    assert.deepEqual(data,analyzeFleetHistory(fleetExample(),{layout:'before',compareLayout:'after',weekday:1,startHour:9,endHour:10}));
    await page.getByRole('button',{name:'Aisle-B'}).click();
    assert.equal(await page.locator('#rows tr').count(),1);
    await page.click('#all');
    assert.equal(await page.locator('#rows tr').count(),5);
    await page.selectOption('#floor','L2');
    assert.match(await text('bottleneck'),/Aisle-C/);
    await page.selectOption('#layout','after');
    assert.match(await text('delta'),/more/);
    await page.selectOption('#weekday','2');
    assert.match(await text('status'),/No continuous/);
    assert.equal(await text('distance'),'—');
    const load = obj => page.setInputFiles('#file',{name:'custom.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(obj))});
    await load({floors:[fleetExample(),fleetExample()]});
    await page.locator('#status.error').waitFor();
    assert.ok(await page.locator('#download').isDisabled());
    assert.ok(await page.locator('#report').isHidden());
    const custom=fleetExample();
    custom.sourceId='<img src=x>';
    custom.layouts[1].zones[1].id='Changed';
    await load(custom);
    await page.locator('#report').waitFor();
    assert.match(await text('context'),/<img src=x>/);
    assert.equal(await page.locator('#context img').count(),0);
    await page.getByRole('button',{name:'Aisle-A'}).click();
    assert.equal(await text('delta'),'No comparison');
    await page.click('#example');
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert.deepEqual(errors,[]);
    await page.close();
  }
} finally { await browser.close(); }
console.log('Fleet history browser smoke passed on desktop and phone.');
