import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {coordinationExample,checkCoordination,normalizeCoordination} from '../../brainsnn-r3f-app/public/world/trade-coordination.mjs';
import {coordinationModelSha256,reportCSV,reportHTML,coordinationIFC,coordinationBCF} from '../../brainsnn-r3f-app/public/world/trade-coordination-export.mjs';
import {unzip} from '../../brainsnn-r3f-app/public/walk/walk-zip.mjs';

const createdAt='2026-12-02T17:00:00.000Z';
const options=model=>({createdAt,modelSha256:coordinationModelSha256(model)});
const decode=bytes=>new TextDecoder().decode(bytes);
const files=async (bytes,limits)=>new Map((await unzip(bytes,limits)).map(e=>[e.name,decode(e.data)]));

test('all exports bind exact source and complete authored model without changing inputs',async()=>{
  const model=await coordinationExample();model.review.reviewer='Local reviewer';
  const report=checkCoordination(model),before=JSON.stringify({model,report}),opts=options(model);
  assert.equal(opts.modelSha256,createHash('sha256').update(JSON.stringify(model)).digest('hex'));
  for(const text of [reportCSV(model,report),reportHTML(model,report,opts),coordinationIFC(model,report,opts)]) {
    assert.ok(text.includes(model.source.sha256));assert.ok(text.includes(opts.modelSha256));
  }
  const archive=await files(coordinationBCF(model,report,opts));
  assert.equal([...archive.keys()].filter(name=>name.endsWith('/markup.bcf')).length,report.issues.length);
  for(const [name,text] of archive) if(name.endsWith('/markup.bcf')) {assert.ok(text.includes(model.source.sha256));assert.ok(text.includes(opts.modelSha256));}
  assert.equal(JSON.stringify({model,report}),before);
  assert.equal(coordinationIFC(model,report,opts),coordinationIFC(model,report,opts));
  assert.deepEqual(coordinationBCF(model,report,opts),coordinationBCF(model,report,opts));
});

test('a supported 4,200-clash model exports every issue without relaxing stale or tampered report checks',async()=>{
  const base=await coordinationExample();
  // Forty-two separate parallel services each intersect all one hundred thin
  // divider walls. Their spacing prevents service/service clashes, so the
  // independently known issue count is 42 * 100, despite a small input model.
  const routes=Array.from({length:42},(_,i)=>({id:`route-${i}`,name:`Service ${i}`,trade:'water',
    points:[[1,5,1+i*.2],[99,5,1+i*.2]],width:.05,height:.05,clearance:0,locked:false,unitCost:null}));
  const obstacles=Array.from({length:100},(_,i)=>({id:`wall-${i}`,name:`Divider ${i}`,
    min:[2+i*.9,4,.5],max:[2.02+i*.9,6,10]}));
  const sourceSha256=createHash('sha256').update(JSON.stringify({routes,obstacles})).digest('hex');
  const model=normalizeCoordination({...base,name:'Dense authored coordination fixture',
    source:{...base.source,sha256:sourceSha256},bounds:{min:[0,0,0],max:[100,10,12]},routes,obstacles});
  const report=checkCoordination(model),opts=options(model),before=JSON.stringify({model,report});
  assert.equal(report.issues.length,4200);
  assert.ok(report.issues.every(issue=>issue.kind==='hard-clash'&&issue.otherType==='obstacle'));
  const csv=reportCSV(model,report),html=reportHTML(model,report,opts),ifc=coordinationIFC(model,report,opts);
  assert.equal(csv.trimEnd().split('\r\n').length,43);
  assert.equal((html.match(/<tr><th>hard-clash<\/th>/g)||[]).length,4200);
  assert.equal((ifc.match(/=IFCPIPESEGMENT\(/g)||[]).length,42);
  assert.equal((ifc.match(/=IFCBUILDINGELEMENTPROXY\(/g)||[]).length,100);
  for(const text of [csv,html,ifc]) {
    assert.ok(text.includes(sourceSha256));assert.ok(text.includes(opts.modelSha256));
  }
  const archive=await files(coordinationBCF(model,report,opts),{maxEntries:12601});
  const topics=[...archive.keys()].filter(name=>name.endsWith('/markup.bcf'));
  assert.equal(topics.length,4200);
  const selectedPairs=new Set(),expectedPairs=new Set(report.issues.map(issue=>issue.routeId+':'+issue.otherId));
  const guids=new Set([...ifc.matchAll(/=IFC(?:PIPESEGMENT|BUILDINGELEMENTPROXY)\('([0-3][A-Za-z0-9_$]{21})'/g)].map(m=>m[1]));
  for(const name of topics) {
    const markup=archive.get(name),pair=markup.match(/Route: (route-\d+); other: (wall-\d+)\./);
    assert.ok(pair);selectedPairs.add(pair[1]+':'+pair[2]);
    assert.ok(markup.includes(sourceSha256)&&markup.includes(opts.modelSha256));
    const view=archive.get(name.replace('markup.bcf','viewpoint.bcfv'));
    const selected=[...view.matchAll(/IfcGuid="([^"]+)"/g)].map(m=>m[1]);
    assert.equal(selected.length,2);assert.ok(selected.every(id=>guids.has(id)));
  }
  assert.deepEqual(selectedPairs,expectedPairs);
  assert.equal(JSON.stringify({model,report}),before);

  const altered=structuredClone(report);altered.issues.at(-1).point[0]+=.01;
  const inflated=structuredClone(report);inflated.issues.push({...inflated.issues[0],id:'invented-extra-issue'});
  for(const changed of [altered,inflated]) for(const fn of [reportCSV,reportHTML,coordinationIFC,coordinationBCF])
    assert.throws(()=>fn(model,changed,opts),/stale or modified|Invalid issues/);
});

test('stale model hashes, outdated routes, removed conflicts and invented compliance pass are refused',async()=>{
  const model=await coordinationExample(),report=checkCoordination(model),opts=options(model);
  const outputs=[(m,r,o)=>reportCSV(m,r),(m,r,o)=>reportHTML(m,r,o),(m,r,o)=>coordinationIFC(m,r,o),(m,r,o)=>coordinationBCF(m,r,o)];
  for(const mutate of [r=>r.sourceSha256='b'.repeat(64),r=>r.codeCompliance='passed',r=>r.issues=[],r=>r.checks[0].status='pass',r=>r.totals.openIssues=0,r=>r.routes[0].length+=2]) {
    const changed=structuredClone(report);mutate(changed);
    for(const fn of outputs)assert.throws(()=>fn(model,changed,opts));
  }
  const edited=structuredClone(model);edited.routes[0].points[0][0]+=.1;
  for(const fn of outputs)assert.throws(()=>fn(edited,report,opts));
  for(const fn of outputs.slice(1))assert.throws(()=>fn(model,report,{...opts,modelSha256:'b'.repeat(64)}),/snapshot changed/);
  const notes=structuredClone(model);notes.review.notes='A different reviewed snapshot';
  assert.notEqual(coordinationModelSha256(notes),opts.modelSha256);
});

test('BCF archive has explicit topic directories, valid version and IFC-matching component identities',async()=>{
  const model=await coordinationExample(),report=checkCoordination(model),opts=options(model),bytes=coordinationBCF(model,report,opts);
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),end=bytes.length-22,count=view.getUint16(end+10,true),names=[];
  let offset=view.getUint32(end+16,true);
  for(let n=0;n<count;n++) {
    assert.equal(view.getUint32(offset,true),0x02014b50);
    const length=view.getUint16(offset+28,true),name=decode(bytes.slice(offset+46,offset+46+length));
    if(name.endsWith('/'))assert.equal(view.getUint32(offset+38,true)&0x10,0x10);
    names.push(name);offset+=46+length+view.getUint16(offset+30,true)+view.getUint16(offset+32,true);
  }
  assert.equal(names.filter(n=>n.endsWith('/')).length,report.issues.length);
  assert.equal(new Set(names).size,names.length);
  const archive=await files(bytes),ifc=coordinationIFC(model,report,opts),guids=new Set([...ifc.matchAll(/=IFC[A-Z]+\('([0-3][A-Za-z0-9_$]{21})'/g)].map(m=>m[1]));
  assert.match(archive.get('bcf.version'),/<Version VersionId="2\.1"\/>/);
  for(const [name,text] of archive) {
    if(name.endsWith('/markup.bcf')) {
      assert.match(text,/<Title>[^]*<CreationDate>[^]*<CreationAuthor>/);
      assert.match(text,/TopicStatus="Open"/);assert.match(text,/trade-coordination\.ifc/);
    }
    if(name.endsWith('/viewpoint.bcfv')) {
      assert.match(text,/<Selection>[^]*<\/Selection><Visibility DefaultVisibility="true"\/>/);
      for(const match of text.matchAll(/IfcGuid="([^"]+)"/g))assert.ok(guids.has(match[1]),`Unresolvable IFC GUID ${match[1]}`);
      assert.match(text,/<OrthogonalCamera>/);assert.doesNotMatch(text,/<PerspectiveCamera>/);
    }
  }
});

test('BCF topics are stable across model review changes, while immutable viewpoints change',async()=>{
  const model=await coordinationExample(),first=await files(coordinationBCF(model,checkCoordination(model),options(model)));
  model.review.notes='Review issue with the mechanical designer';
  const second=await files(coordinationBCF(model,checkCoordination(model),options(model)));
  const name=[...first.keys()].find(n=>n.endsWith('/markup.bcf'));
  assert.ok(second.has(name));
  const viewA=first.get(name).match(/<Viewpoints Guid="([^"]+)"/)[1],viewB=second.get(name).match(/<Viewpoints Guid="([^"]+)"/)[1];
  assert.notEqual(viewA,viewB);
});

test('CSV keeps missing rates unpriced and neutralizes formula text; printable report escapes user markup',async()=>{
  const model=await coordinationExample();model.routes[0].name='=HYPERLINK("https://example.invalid","run")';model.routes[0].unitCost=0;model.routes[1].unitCost=12.5;
  model.name='MEP <script>alert(1)</script>';model.review.notes='<img src=x onerror=alert(1)> & reviewed';
  const report=checkCoordination(model),csv=reportCSV(model,report),html=reportHTML(model,report,options(model));
  assert.ok(csv.includes('"\'=HYPERLINK(""https://example.invalid"",""run"")"'));
  assert.match(csv,/"0","0","operator-supplied rate"/);assert.match(csv,/"CAD","","","unpriced"/);
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt; &amp; reviewed'));
  assert.doesNotMatch(html,/<script|<img/i);assert.match(html,/Known priced subtotal: CAD 75\.00/);assert.match(html,/1 route unpriced; this is a partial subtotal/);
  assert.match(html,/Code compliance<\/dt><dd>Not assessed/);assert.match(html,/style-src 'unsafe-inline'/);
});

test('IFC contains all supported typed route systems, source proxy identity and explicit qualifications',async()=>{
  const model=await coordinationExample(),template=model.routes[0];
  model.routes=['hvac','water','drainage','power','lighting','gas','pool','fire'].map((trade,i)=>({...structuredClone(template),id:'trade-'+trade,name:trade,trade,points:[[1,1+i*.25,1],[2,1+i*.25,1]],unitCost:i===0?0:null}));
  model.obstacles[0].ifcGlobalId='0111111111111111111111';
  const ifc=coordinationIFC(model,checkCoordination(model),options(model));
  assert.equal((ifc.match(/=IFCDUCTSEGMENT\(/g)||[]).length,1);
  assert.equal((ifc.match(/=IFCPIPESEGMENT\(/g)||[]).length,5);
  assert.equal((ifc.match(/=IFCCABLESEGMENT\(/g)||[]).length,2);
  assert.equal((ifc.match(/=IFCDISTRIBUTIONSYSTEM\(/g)||[]).length,8);
  assert.match(ifc,/FILE_SCHEMA\(\('IFC4'\)\)/);
  assert.match(ifc,/SourceIfcGlobalId/);assert.match(ifc,/IFCTEXT\('0111111111111111111111'\)/);
  assert.match(ifc,/'EngineeringDesignVerified',\$,IFCBOOLEAN\(\.F\.\)/);
  assert.match(ifc,/'CodeCompliance',\$,IFCTEXT\('not-assessed'\)/);
  assert.match(ifc,/'ClearanceIncludedInBody',\$,IFCBOOLEAN\(\.F\.\)/);
});

test('nonmetric frames, malformed geometry and illegal XML text cannot produce exchange files',async()=>{
  const original=await coordinationExample();
  for(const change of [m=>m.source.units='ft',m=>m.source.coordinateFrame='z-up',m=>m.routes[0].width=0,m=>m.routes[0].points[0][1]=NaN,m=>m.name+='\u0001',m=>m.review.notes='\ud800',m=>m.obstacles[0].ifcGlobalId='not-an-ifc-guid']) {
    const model=structuredClone(original);change(model);
    for(const fn of [reportCSV,reportHTML,coordinationIFC,coordinationBCF])assert.throws(()=>fn(model,checkCoordination(original),{}));
  }
});

test('a no-issue BCF contains only the explicit version and makes no compliance assertion',async()=>{
  const model=await coordinationExample();model.routes=[];
  const report=checkCoordination(model),archive=await files(coordinationBCF(model,report,options(model)));
  assert.deepEqual([...archive.keys()],['bcf.version']);
  assert.match(reportHTML(model,report,options(model)),/Add trade routes before checking geometry/);
});
