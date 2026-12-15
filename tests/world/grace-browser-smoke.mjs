import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from '../../brainsnn-r3f-app/node_modules/playwright/index.mjs';

// HTTP fixtures exercise the actual workspace modules; no provider is called.
const root=fileURLToPath(new URL('../../brainsnn-r3f-app/public',import.meta.url));
const project={id:'project_1',title:'Grace browser fixture',description:'UI fixture only',version:1,updated_at:new Date().toISOString(),sources:[],revisions:[],evidence:[],changes:[],trials:[],events:[],readiness:{state:'review-required',counts:{},blockers:[]}};
const view={account:{paid:false,remaining_microusd:4000000,spent_microusd:0,reserved_microusd:0,paid_until:new Date(Date.now()+86400000).toISOString(),models:['gemini-test','openai-test']},policy:null,runs:[],models:[{id:'gemini-test',model:'gemini-test',provider:'gemini',label:'Gemini fixture model',configured:true},{id:'fable-test',model:'fable-test',provider:'anthropic',label:'Fable fixture model',configured:false,retentionDisclosure:'Fixture retention disclosure'},{id:'openai-test',model:'openai-test',provider:'openai',label:'OpenAI fixture model',configured:true}]};
const calls=[],saved=new Map(),errors=[];let mode='complete',slowResponse;
const json=(res,value,status=200)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(value));};
const server=createServer(async(req,res)=>{
  try {
    const url=new URL(req.url,'http://fixture');
    if(url.pathname.startsWith('/api/')){
      let raw='';for await(const chunk of req)raw+=chunk;
      const body=raw?JSON.parse(raw):null,entry={url:url.pathname,method:req.method,key:req.headers['idempotency-key'],raw,body};calls.push(entry);
      if(url.pathname==='/api/world/v1/status')return json(res,{available:true,object_storage:{configured:false}});
      assert.equal(req.headers.authorization,'Bearer bsk_browser_fixture_only_123456789');
      if(url.pathname==='/api/world/v1/me')return json(res,{actor:{id:'admin_1',name:'Fixture admin',role:'admin'},scopes:['project:read','project:write','keys:manage'],tenant:{id:'t1',name:'Fixture workspace'}});
      if(url.pathname==='/api/world/v1/projects')return json(res,{projects:[project]});
      if(url.pathname==='/api/world/v1/projects/project_1')return json(res,{project});
      if(url.pathname==='/api/world/v1/grace/projects/project_1')return json(res,view);
      if(url.pathname.endsWith('/policy')){
        assert.equal(body.expected_policy_version,view.policy?.version || 0);
        const {expected_policy_version,...policy}=body;view.policy={...policy,version:expected_policy_version+1};return json(res,{policy:view.policy});
      }
      if(url.pathname.endsWith('/runs')){
        if(saved.has(entry.key)){assert.equal(saved.get(entry.key).raw,raw);return json(res,{run:saved.get(entry.key).run,replayed:true});}
        assert.equal(body.expected_version,project.version);
        const run={id:'run_'+saved.size,project_id:project.id,project_version:project.version,policy_version:view.policy.version,status:mode==='exception'?'escalated':'complete',charged_microusd:1200,reservation_microusd:50000,uncertain_microusd:0,updated_at:new Date().toISOString(),receipt:{summary:'Fixture review <img src=x onerror="alert(1)">',human_required:mode==='exception',escalation_code:mode==='exception'?'fixture-evidence-required':null,qualification:'AI review fixture; no physical verification',attempts:[{provider:'gemini',model:'gemini-test',state:'received',cost_microusd:1200}],decisions:[{change_id:'change_1',decision:'defer',reason:'Fixture only'}]}};
        if(mode==='slow'){slowResponse={res,run};return;}
        saved.set(entry.key,{raw,run});view.runs.unshift(run);project.version++;
        if(mode==='exception')return json(res,{error:{code:'fixture-ambiguous',message:'Fixture response interrupted after persistence.'}},503);
        return json(res,{run});
      }
      return json(res,{error:{code:'fixture-not-found',message:'Unknown fixture route'}},404);
    }
    const filename=path.resolve(root,'.'+url.pathname);if(!filename.startsWith(root+'/'))return res.writeHead(403).end();
    const contents=await readFile(filename);res.writeHead(200,{'Content-Type':filename.endsWith('.mjs')?'text/javascript':filename.endsWith('.css')?'text/css':filename.endsWith('.svg')?'image/svg+xml':'text/html'});res.end(contents);
  }catch(error){errors.push(error.message);json(res,{error:{message:error.message}},500);}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
try {
  browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE}:{}),args:['--no-sandbox']});
  const page=await browser.newPage({viewport:{width:1280,height:1000}}),pageErrors=[];page.on('pageerror',error=>pageErrors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/world/projects.html#project=project_1`);
  await page.locator('#project-api-key').fill('bsk_browser_fixture_only_123456789');await page.locator('#connect-button').click();
  await page.locator('#grace-policy-form').waitFor();await page.waitForFunction(()=>!document.querySelector('#project-workspace').getAttribute('aria-busy').includes('true'));
  assert.equal(await page.locator('#project-tabs button').first().innerText(),'Grace');
  assert.equal(await page.locator('[name="model_ids"][value="gemini-test"]').isChecked(),true);
  assert.equal(await page.locator('[name="model_ids"][value="openai-test"]').isChecked(),true);
  assert.equal(await page.locator('[name="model_ids"][value="fable-test"]').isChecked(),false);
  assert.equal(await page.locator('#grace-run-form button').isDisabled(),true);
  await page.locator('[name="enabled"]').check();await page.locator('[name="model_ids"][value="fable-test"]').check();
  await page.locator('#grace-policy-form button').click();await page.locator('#projects-notice').filter({hasText:'retention'}).waitFor();
  assert.equal(calls.filter(call=>call.url.endsWith('/policy')).length,0);
  await page.locator('[name="model_ids"][value="fable-test"]').uncheck();await page.locator('[name="max_run_usd"]').fill('0.25');
  await page.locator('#grace-policy-form button').click();await page.locator('#projects-notice').filter({hasText:'Grace delegation saved'}).waitFor();
  assert.equal(view.policy.enabled,true);assert.equal(view.policy.max_run_microusd,250000);assert.equal(view.policy.accept_anthropic_retention,false);
  view.account.paid=true;await page.locator('[data-grace-refresh]').click();await page.locator('#projects-notice').filter({hasText:'Grace status and'}).waitFor();
  assert.equal(await page.locator('#grace-run-form button').isDisabled(),false);
  await page.locator('#grace-run-form button').click();await page.locator('#grace-receipts-heading').waitFor();await page.waitForFunction(()=>!document.querySelector('#project-workspace').getAttribute('aria-busy').includes('true'));
  assert.equal(await page.locator('#project-panel img').count(),0);assert.match(await page.locator('#project-panel').innerText(),/Fixture review <img/);
  assert.match(await page.locator('#project-meta').innerText(),/Version 2/);
  mode='exception';await page.locator('#grace-run-form button').click();await page.locator('[data-grace-retry]').waitFor();
  assert.equal(calls.filter(call=>call.url.endsWith('/runs')).length,2);
  await page.locator('[data-grace-refresh]').click();await page.locator('#projects-notice').filter({hasText:'Grace status and'}).waitFor();
  assert.match(await page.locator('#project-panel').innerText(),/fixture-evidence-required/);
  assert.equal(await page.locator('#grace-run-form button').isDisabled(),true);
  await page.locator('[data-grace-retry]').click();await page.waitForFunction(()=>!document.querySelector('#project-workspace').getAttribute('aria-busy').includes('true'));
  const posts=calls.filter(call=>call.url.endsWith('/runs'));assert.equal(posts.length,3);assert.equal(posts[1].key,posts[2].key);assert.equal(posts[1].raw,posts[2].raw);
  await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),true);
  if(process.env.GRACE_UI_SCREENSHOT)await page.screenshot({path:process.env.GRACE_UI_SCREENSHOT,fullPage:true});
  mode='slow';await page.locator('#grace-run-form button').click();await page.waitForFunction(()=>document.querySelector('#project-workspace').getAttribute('aria-busy')==='true');
  await page.locator('#disconnect-button').click();await page.locator('#connect-form').waitFor();
  if(slowResponse)json(slowResponse.res,{run:slowResponse.run});
  assert.equal(await page.locator('#project-panel').innerText(),'');assert.equal(await page.locator('#project-api-key').inputValue(),'');
  assert.deepEqual(errors,[]);assert.deepEqual(pageErrors,[]);
  console.log(JSON.stringify({result:'PASS',checks:['Grace first; existing tabs retained','server-only paid entitlement','Gemini/OpenAI defaults','Fable explicit consent before POST','bounded policy save','run result and project version refresh','escaped direct AI receipts','latest human exception','stable same-key retry after stored 503','mobile 390px no horizontal overflow','disconnect clears loaded receipt and token'],paidProvidersCalled:false,api:'Fixture server only'}));
} finally {await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
