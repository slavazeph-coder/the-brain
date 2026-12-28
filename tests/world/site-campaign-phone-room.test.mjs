import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { samplePhoneRoom } from '../../brainsnn-r3f-app/public/world/phone-room.mjs';
import { rehearsalFromPhoneRoom, runSiteRehearsal } from '../../brainsnn-r3f-app/public/world/site-rehearsal.mjs';
import { spatialEngineHash as hash } from '../../brainsnn-r3f-app/public/world/spatial-engine.mjs';
import { createSiteCampaign as create, runSiteCampaign as run, verifySiteCampaign as verify,
  sampleSiteCampaign, prepareSiteCampaignProject as prepare } from '../../brainsnn-r3f-app/public/world/site-campaign.mjs';

const clone = structuredClone;
const sha = value => createHash('sha256').update(value).digest('hex');
const phone = () => rehearsalFromPhoneRoom(samplePhoneRoom());

test('campaigns retain and replay room evidence without promoting a generated floor', () => {
  const site=phone(), original=clone(site.phoneRoom), request=create(site);
  site.phoneRoom.input.checks[0].distanceM=5.8;
  assert.deepEqual(request.input.site.phoneRoom,original,'The campaign owns the original marked source');
  const receipt=run(request), rehearsal=runSiteRehearsal(request.input.site);
  assert.equal(receipt.status,'review_required');
  assert.equal(receipt.winner,null);
  assert.equal(receipt.trialCount,0);
  assert.equal(receipt.physicalValidated,false);
  assert.equal(receipt.hardwareCommands,false);
  assert.equal(receipt.phoneRoom.reportSha256,original.reportSha256);
  assert.equal(receipt.phoneRoom.sourceSha256,rehearsal.phoneRoom.sourceSha256);
  assert.deepEqual(receipt.phoneRoom.worldOrigin,{x:-2.5,z:-2.5});
  assert.deepEqual(receipt.phoneRoom.checks,rehearsal.phoneRoom.checks);
  assert.equal(receipt.phoneRoom.assumedDimensions,rehearsal.phoneRoom.dimensions.filter(d=>d.basis==='assumed').length);
  assert.equal(verify(JSON.parse(JSON.stringify(receipt)),{request:JSON.parse(JSON.stringify(request))}).recomputed,true);
});

test('edited base obstacles and stale marks remain rejected across the campaign boundary', () => {
  for(const mutate of [
    s=>{s.world.objects[0].x+=.1;},
    s=>{s.phoneRoom.input.reference.widthM=.61;},
    s=>{s.phoneRoom.input.checks[0].distanceM=5.8;},
    s=>{s.phoneRoom.reportSha256='0'.repeat(64);},
    s=>{s.world.provenance='observed';s.world.mapReviewed=s.world.scaleReviewed=true;},
  ]) {
    const site=phone();mutate(site);
    assert.throws(()=>runSiteRehearsal(site),/differs/);
    assert.throws(()=>run(create(site)),/differs/);
    assert.throws(()=>prepare({},'project-1',create(site)),/differs/,'Reject before making any project call');
  }
  const site=phone();
  site.additions=[{id:'delivery',name:'Delivery',x:.2,z:.2,w:.2,d:.2,h:.5}];
  site.goal={x:1,z:1};
  const receipt=run(create(site));
  assert.equal(receipt.phoneRoom.reportSha256,site.phoneRoom.reportSha256);
  assert.equal(receipt.status,'review_required','A temporary addition cannot authorize the floor');
});

test('newly solved checks change source identity even when the floor is unchanged', () => {
  const marked=samplePhoneRoom(), first=run(create(rehearsalFromPhoneRoom(marked)));
  marked.checks[0].distanceM=5.8;
  const second=run(create(rehearsalFromPhoneRoom(marked)));
  assert.equal(second.worldSha256,first.worldSha256);
  assert.notEqual(second.phoneRoom.reportSha256,first.phoneRoom.reportSha256);
  assert.notEqual(second.receiptSha256,first.receiptSha256);
  assert.equal(second.phoneRoom.checks[0].withinTolerance,false);
  const tampered=clone(second);tampered.phoneRoom.checks[0].withinTolerance=true;
  assert.throws(()=>verify(tampered),/digest/);
});

test('recorded identifiers survive while raw images and oversized marks are rejected', () => {
  const marked=samplePhoneRoom();
  marked.source={kind:'video',sha256:'a'.repeat(64)};
  marked.frames.forEach((f,i)=>{f.pixelsSha256=String(i+1).repeat(64);});
  const request=create(rehearsalFromPhoneRoom(marked));
  assert.equal(run(request).phoneRoom.source.sha256,marked.source.sha256);
  assert.equal(request.input.site.phoneRoom.input.frames[0].pixelsSha256,marked.frames[0].pixelsSha256);
  const invalid=clone(request);
  invalid.input.site.phoneRoom.input.frames[0].rgba=[0,0,0,255];
  invalid.acquisition.source.sha256=hash(invalid.input);
  assert.throws(()=>run(invalid),/Unexpected frame fields/);
  const large=phone();large.phoneRoom.input.name='x'.repeat(1048576);
  assert.throws(()=>run(create(large)),/1 MiB/);
  assert.throws(()=>prepare({},'project-1',create(large)),/1 MiB/);
});

test('project retention saves the exact marked source and retries the same prepared job', async () => {
  const request=create(phone()), frozen=clone(request), prepared=[], calls=[];
  let project={id:'project-1',version:1,sources:[]}, response, lost=true;
  const client={
    async getProject(id){calls.push('get');assert.equal(id,project.id);return{project:clone(project)};},
    prepareMutation(action,args){
      const snapshot=clone(args);prepared.push({action,args:snapshot});
      return{async run(){
        calls.push(action);
        if(action==='addSource'){
          const [id,body]=snapshot;
          assert.equal(id,project.id);
          const source={id:'source-1',name:body.name,sha256:sha(body.content_text)};
          project={...project,version:2,sources:[source]};
          return{project:clone(project),resource:{id:source.id}};
        }
        const [body]=snapshot;
        response??={run:{project_id:body.project_id,source_ids:body.source_ids,result:run(body.request)}};
        if(lost){lost=false;throw Error('response lost');}
        return clone(response);
      }};
    },
  };
  const intent=prepare(client,project.id,request);
  request.input.site.phoneRoom.input.checks[0].distanceM=5;
  await assert.rejects(intent.run(),/response lost/);
  const result=await intent.run();
  assert.equal(prepared.length,2);
  assert.deepEqual(calls,['get','addSource','runEngine','runEngine']);
  const body=prepared[0].args[1];
  assert.deepEqual(JSON.parse(body.content_text),frozen.input);
  assert.equal(sha(body.content_text),frozen.acquisition.source.sha256);
  assert.deepEqual(prepared[1].args[0].request,frozen);
  assert.equal(result.run.result.phoneRoom.reportSha256,frozen.input.site.phoneRoom.reportSha256);
});

test('legacy campaigns keep their exact receipt and the public contract declares optional room evidence', () => {
  const receipt=run(sampleSiteCampaign());
  assert.equal(Object.hasOwn(receipt,'phoneRoom'),false);
  // Unchanged receipt produced by 060ce3a7224f7c1630d031fed6eae99a1035d519.
  assert.equal(receipt.receiptSha256,'e22e72ac2c15f6cf09ecdf1fc801975fd6b08d690e8bd732bfab7bc876021ce0');
  const spec=JSON.parse(readFileSync(new URL('../../brainsnn-r3f-app/public/world/spatial-engine.openapi.json',import.meta.url)));
  const schemas=spec.components.schemas, site=schemas.SiteCampaignInput.properties.site;
  assert.equal(site.required.includes('phoneRoom'),false);
  assert.equal(site.properties.phoneRoom.$ref,'#/components/schemas/SiteCampaignPhoneRoom');
  assert.equal(schemas.SiteCampaignReceipt.required.includes('phoneRoom'),false);
  assert.equal(schemas.SiteCampaignPhoneRoomMarkedInput.additionalProperties,false);
});
