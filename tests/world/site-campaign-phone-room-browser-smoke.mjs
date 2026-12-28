import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { samplePhoneRoom } from '../../brainsnn-r3f-app/public/world/phone-room.mjs';
import { rehearsalFromPhoneRoom } from '../../brainsnn-r3f-app/public/world/site-rehearsal.mjs';
import { verifySiteCampaign } from '../../brainsnn-r3f-app/public/world/site-campaign.mjs';

const require=createRequire(new URL('../../brainsnn-r3f-app/package.json',import.meta.url));
const {chromium}=require('playwright');
const root=fileURLToPath(new URL('../../brainsnn-r3f-app/public/',import.meta.url));
const types={'.html':'text/html','.js':'application/javascript','.mjs':'application/javascript','.css':'text/css','.json':'application/json','.svg':'image/svg+xml'};
const server=createServer(async(req,res)=>{
  try{
    if(req.method!=='GET')throw Error('Read only');
    const p=resolve(root,'.'+decodeURIComponent(new URL(req.url,'http://local').pathname));
    if(!p.startsWith(root.endsWith(sep)?root:root+sep)||!(await stat(p)).isFile())throw Error('Missing');
    res.setHeader('Content-Type',types[extname(p)]||'application/octet-stream');res.end(await readFile(p));
  }catch{res.statusCode=404;res.end('Not found');}
});
async function download(page,id){
  const [file]=await Promise.all([page.waitForEvent('download'),page.locator('#'+id).click()]);
  return JSON.parse(await readFile(await file.path(),'utf8'));
}
async function run(page){
  await page.locator('#campaign-run').click();
  await page.locator('#dispatch-result').waitFor({state:'visible'});
  const request=await download(page,'campaign-request'),receipt=await download(page,'campaign-report');
  assert.ok(verifySiteCampaign(receipt,{request}).recomputed);
  return{request,receipt};
}
await new Promise(done=>server.listen(0,'127.0.0.1',done));
const base='http://127.0.0.1:'+server.address().port;
let browser;
try{
  const executablePath=[process.env.BRAINSNN_CHROMIUM,process.env.CHROMIUM_PATH,'/usr/lib/chromium/chromium'].find(p=>p&&existsSync(p));
  browser=await chromium.launch({headless:true,...(executablePath?{executablePath}:{}),args:['--no-sandbox','--enable-unsafe-swiftshader']});
  for(const viewport of [{width:1440,height:1000},{width:390,height:844}]){
    const context=await browser.newContext({viewport,isMobile:viewport.width===390,hasTouch:viewport.width===390,acceptDownloads:true});
    const page=await context.newPage(),errors=[],unexpected=[];
    page.setDefaultTimeout(15000);page.on('pageerror',e=>errors.push(e.message));
    await context.route('**/*',route=>{
      const req=route.request(),url=req.url();
      if(/^(blob|data):/.test(url)||(req.method()==='GET'&&url.startsWith(base+'/')&&!url.startsWith(base+'/api/')))return route.continue();
      unexpected.push(req.method()+' '+url);return route.abort();
    });
    try{
      await page.goto(base+'/world/site-rehearsal.html');
      await page.locator('#notice').filter({hasText:'Authored example'}).waitFor();
      const marked=samplePhoneRoom(),site=rehearsalFromPhoneRoom(marked);
      await page.locator('#open').setInputFiles({name:'phone-rehearsal.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(site))});
      await page.locator('#notice').filter({hasText:'Rehearsal loaded locally'}).waitFor();
      const first=await run(page);
      assert.deepEqual(first.request.input.site.phoneRoom,site.phoneRoom);
      assert.match(await page.locator('#dispatch-evidence').textContent(),/evidence retained.*1 of 1 independent checks/);
      assert.equal(first.receipt.status,'review_required');

      marked.checks[0].distanceM=5.8;
      const revised=rehearsalFromPhoneRoom(marked);
      await page.locator('details.editor > summary').click();
      await page.locator('#request').fill(JSON.stringify(revised));await page.locator('#apply').click();
      await page.locator('#dispatch-result').waitFor({state:'hidden'});
      assert.equal(await page.locator('#dispatch-evidence').isVisible(),false);
      const second=await run(page);
      assert.equal(second.receipt.worldSha256,first.receipt.worldSha256);
      assert.notEqual(second.receipt.phoneRoom.reportSha256,first.receipt.phoneRoom.reportSha256);
      assert.match(await page.locator('#dispatch-evidence').textContent(),/0 of 1 independent checks/);

      await page.locator('#block').click();
      await page.locator('#dispatch-result').waitFor({state:'hidden'});
      const added=await run(page);
      assert.equal(added.request.input.site.additions.length,1);
      assert.deepEqual(added.request.input.site.phoneRoom,revised.phoneRoom);
      assert.equal(added.receipt.status,'review_required');
      assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
      console.log('PASS',viewport.width,'room source, campaign replay, source-only edit, obstacle edit and retained review gate');
    }finally{await context.close();}
  }
}finally{
  await browser?.close();server.closeAllConnections();await new Promise(done=>server.close(done));
}
