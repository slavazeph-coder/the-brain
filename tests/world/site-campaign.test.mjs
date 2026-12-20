import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spatialEngineHash as hash } from '../../brainsnn-r3f-app/public/world/spatial-engine.mjs';
import { rehearsalFromWorld, sampleSiteRehearsal } from '../../brainsnn-r3f-app/public/world/site-rehearsal.mjs';
import {
  createSiteCampaign as create, sampleSiteCampaign as sample, runSiteCampaign as run,
  siteCampaignCapabilities, verifySiteCampaign as verify, SITE_CAMPAIGN_REQUEST, SITE_CAMPAIGN_RECEIPT,
} from '../../brainsnn-r3f-app/public/world/site-campaign.mjs';

function straight() {
  const site = rehearsalFromWorld({
    schema:'brainsnn.world.v1', name:'Eight metres', width:10, depth:6, start:{x:1.05,z:2.05},
    objects:[], provenance:'authored', scaleReviewed:true, mapReviewed:true,
  }, {x:9.05,z:2.05});
  site.robot.speed = .25;
  return site;
}

function blocked() {
  const site = straight();
  site.additions = [{id:'wall', name:'Aisle closure', x:4,z:0,w:1,d:6,h:1, kind:'no-go'}];
  return site;
}

function resign(receipt) {
  const {receiptId,receiptSha256,...result}=receipt;
  const digest=hash(result);
  return {...result,receiptSha256:digest,receiptId:'campaign_'+digest.slice(0,32)};
}

test('campaign requests retain only the route input and replay the entire decision deterministically', () => {
  const site = sampleSiteRehearsal(), before = structuredClone(site);
  const draft = create(site);
  assert.deepEqual(site,before);
  assert.deepEqual(Object.keys(draft.input.site).sort(),['additions','goal','robot','schema','world']);
  assert.equal(draft.acquisition.source.sha256,hash(draft.input));
  site.world.objects.length=0;
  assert.deepEqual(draft.input.site.world,before.world,'snapshot is independent of subsequent edits');
  const request=sample(), copy=structuredClone(request);
  const receipt=run(request);
  assert.deepEqual(request,copy);
  assert.deepEqual(run(JSON.parse(JSON.stringify(copy))),receipt);
  assert.equal(request.schema,SITE_CAMPAIGN_REQUEST);
  assert.equal(receipt.schema,SITE_CAMPAIGN_RECEIPT);
  assert.equal(receipt.inputSha256,request.acquisition.source.sha256);
  assert.equal(receipt.requestSha256,hash(request));
  assert.equal(receipt.siteSha256,hash(request.input.site));
  assert.equal(receipt.status,'ready');
  assert.equal(receipt.winner.strategy,'detour');
  assert.deepEqual(receipt.winner,receipt.rows[0]);
  assert.equal(receipt.policyCount,32);
  assert.equal(receipt.trialCount,4096);
  assert.equal(receipt.paidModelCalls,0);
  assert.equal(receipt.hardwareCommands,false);
  assert.equal(receipt.simulationOnly,true);
  assert.equal(receipt.physicalValidated,false);
  assert.deepEqual(verify(receipt,{request}),{valid:true,recomputed:true,receiptId:receipt.receiptId,authenticatesAuthor:false});
  assert.equal(verify(receipt).recomputed,false);
});

test('seeded alternatives stay within the robot limits and the 8,192 trial cap', () => {
  const {site}=sample().input;
  const settings={trips:256,shifts:256};
  const p=run(create(site,settings)), caps=siteCampaignCapabilities();
  assert.equal(caps.operation,'compare-dispatch');
  assert.equal(caps.maxShifts,256);
  assert.equal(caps.maxTrials,8192);
  assert.equal(p.trialCount,caps.maxTrials);
  assert.equal(p.trialCount,p.rows.length*p.shiftsPerPolicy);
  for(const row of p.rows) {
    assert.ok(row.speedMps>0 && row.speedMps<=site.robot.speed);
    assert.ok(row.marginM>=site.robot.margin && row.marginM<=2);
    assert.equal(row.successfulShifts+row.lateShifts+row.blockedShifts,settings.shifts);
  }
  assert.equal(new Set(p.rows.map(row=>[row.strategy,row.marginM,row.speedMps].join('/'))).size,p.rows.length);
  const slower=straight();
  slower.robot={...slower.robot,speed:.01,margin:2};
  const r=run(create(slower));
  assert.equal(r.policyCount,1);
  assert.equal(r.rows[0].speedMps,.01);
  assert.equal(r.rows[0].marginM,2);
  assert.equal(r.status,'no_fit');
});

test('CSV bytes and content are independently checked, and request replay catches a newly hashed decision', () => {
  const request=sample(), receipt=run(request);
  const [csv]=receipt.artifacts;
  assert.equal(csv.name,'dispatch.csv');
  assert.equal(csv.mediaType,'text/csv');
  assert.equal(csv.bytes,Buffer.byteLength(csv.content));
  assert.equal(csv.sha256,createHash('sha256').update(csv.content).digest('hex'));
  const [header,...data]=csv.content.trimEnd().split('\n');
  assert.equal(header,'strategy,margin_m,speed_mps,completed_on_time,late,blocked,p95_seconds,mean_seconds,target_met');
  assert.deepEqual(data,receipt.rows.map(r=>[r.strategy,r.marginM,r.speedMps,r.successfulShifts,r.lateShifts,
    r.blockedShifts,r.p95Seconds,r.meanSeconds,r.meetsTarget].join(',')));
  for (const change of [{bytes:csv.bytes+1},{content:csv.content.replace('strategy','replaced')},{sha256:'0'.repeat(64)}]) {
    assert.throws(()=>verify(resign({...receipt,artifacts:[{...csv,...change}]})),/artifact/);
  }
  const forged={...receipt,winner:null};
  assert.throws(()=>verify(forged),/digest/);
  assert.throws(()=>verify(resign(forged),{request}),/differs/);
  assert.throws(()=>verify(receipt,{request:create(request.input.site,{seed:123})}),/differs/);
  for(const change of [{hardwareCommands:true},{simulationOnly:false},{paidModelCalls:1},{physicalValidated:true}])
    assert.throws(()=>verify(resign({...receipt,...change}),{request}),/Invalid/);
});

test('a closed path cannot win a detour, even when the seeded shifts miss a possible obstruction', () => {
  const a=run(create(blocked(),{trips:1,shifts:8,obstructionPercent:100}));
  assert.equal(a.status,'conditional');
  assert.equal(a.winner.strategy,'wait');
  assert.equal(a.winner.clearanceRequired,true);
  assert.match(a.reason,/independently confirmed clearance/);
  for(const row of a.rows.filter(r=>r.strategy==='detour')) {
    assert.equal(row.blockedShifts,8);
    assert.equal(row.current,null);
    assert.equal(row.p95Seconds,null);
    assert.equal(row.meanSeconds,null);
    assert.equal(row.meetsTarget,false);
  }
  const b=run(create(blocked(),{trips:1,shifts:8,obstructionPercent:.01}));
  assert.equal(b.status,'conditional');
  const row=b.rows.find(r=>r.strategy==='detour');
  assert.equal(row.successfulShifts,8);
  assert.equal(row.blockedShifts,0);
  assert.equal(row.meetsTarget,false,'a route cannot rely on never sampling a possible closure');
});

test('wait and detour reuse matched shift draws when the extra object has no effect and wait time is zero', () => {
  const site=straight();
  site.additions=[{id:'side',name:'Far wall',x:3,z:5,w:1,d:.5,h:1}];
  const rows=run(create(site,{clearanceSeconds:0,obstructionPercent:80})).rows;
  const wait=rows.filter(x=>x.strategy==='wait');
  assert.equal(wait.length,16);
  for(const a of wait) {
    const b=rows.find(x=>x.strategy==='detour' && x.speedMps===a.speedMps && x.marginM===a.marginM);
    assert.equal(a.base.routeSha256,b.current.routeSha256);
    assert.equal(a.meanSeconds,b.meanSeconds);
    assert.equal(a.p95Seconds,b.p95Seconds);
    assert.equal(a.lateShifts,b.lateShifts);
  }
});

test('direct trips accept the exact time limit, reject faster targets and use the nearest-rank p95', () => {
  const s=straight();
  const settings={trips:1,shifts:20,handlingSeconds:0,targetMinutes:32/60};
  const exact=run(create(s,settings));
  assert.equal(exact.status,'ready');
  assert.equal(exact.winner.p95Seconds,32);
  assert.equal(exact.winner.lateShifts,0);
  assert.equal(exact.winner.speedMps,.25);
  assert.equal(exact.winner.marginM,.25);
  assert.ok(exact.rows.every(r=>r.strategy==='direct' && !r.clearanceRequired));
  const impossible=run(create(s,{...settings,targetMinutes:31.99/60}));
  assert.equal(impossible.status,'no_fit');
  assert.equal(impossible.winner,null);
  assert.ok(impossible.rows.every(r=>r.lateShifts===20 && !r.meetsTarget));

  // Independently reproduce the handling-only one-trip distribution in
  // integer arithmetic. The third draw is the handling draw on each shift.
  let state=731n;
  const times=Array.from({length:20},()=>{
    for(let i=0;i<3;i++)state=(1664525n*state+1013904223n)%(2n**32n);
    return 32+24*(.75+.5*Number(state)/2**32);
  }).sort((a,b)=>a-b);
  const r=run(create(s,{...settings,handlingSeconds:24,targetMinutes:(times[18]+times[19])/120}));
  assert.equal(r.winner.p95Seconds,Math.round(times[18]*1e6)/1e6);
  assert.equal(r.winner.successfulShifts,19);
  assert.equal(r.winner.lateShifts,1);
  assert.equal(r.winner.meetsTarget,true);
});

test('review gates propagate to the campaign and leave only a header in the CSV', () => {
  for(const edit of [{mapReviewed:false},{scaleReviewed:false},{provenance:'generated'}]) {
    const s=straight();
    Object.assign(s.world,edit);
    const r=run(create(s));
    assert.equal(r.status,'review_required');
    assert.deepEqual(r.rows,[]);
    assert.equal(r.policyCount,0);
    assert.equal(r.trialCount,0);
    assert.equal(r.winner,null);
    assert.equal(r.artifacts[0].content.trim().split('\n').length,1);
  }
});

test('campaign bounds, source binding and exact request shape fail closed', () => {
  const s=straight();
  for(const edit of [{seed:0},{seed:2147483648},{trips:257},{trips:1.5},{shifts:7},{shifts:257},{shifts:'32'},
    {obstructionPercent:100.1},{obstructionPercent:-.1},{targetMinutes:0},{handlingSeconds:3601},
    {clearanceSeconds:-1},{turnSeconds:61},{extra:true}])assert.throws(()=>run(create(s,edit)));
  const changed=sample();
  changed.input.site.goal.x++;
  assert.throws(()=>run(changed),/Bind/);
  for(const edit of [{schema:'other'},{operation:'dispatch'},{hardwareCommands:true},{acquisition:null}])
    assert.throws(()=>run({...sample(),...edit}));
  const unexpected=sample();
  unexpected.input.site.sensors={};
  unexpected.acquisition.source.sha256=hash(unexpected.input);
  assert.throws(()=>run(unexpected),/route-only/);
  s.world.name='x'.repeat(1048576);
  assert.throws(()=>run(create(s)),/1 MiB/);
});
