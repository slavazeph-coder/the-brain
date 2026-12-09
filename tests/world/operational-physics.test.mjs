import test from 'node:test';
import assert from 'node:assert/strict';
import {interactiveRoomExample} from '../../brainsnn-r3f-app/public/world/operational-twin-interactive-example.mjs';
import {reviewInteractiveScene,exportInteractiveMJCF} from '../../brainsnn-r3f-app/public/world/operational-twin-physics.mjs';
import {validateTwin,createTwin,sha256,componentPoses,sceneInventory,componentRestMatrix,multiply} from '../../brainsnn-r3f-app/public/world/operational-twin.mjs';
const base=await interactiveRoomExample();
const fresh=()=>structuredClone(base);
const check=f=>validateTwin(f.twin,f.scene,f.sceneSha);
const review=f=>reviewInteractiveScene(f.twin,f.scene,f.sceneSha);
const record=(f,name)=>f.twin.physics.parts.find(p=>p.componentId===f.ids[name]);
async function rebind(f){f.scene.componentGraph.contentSha256=await sha256(JSON.stringify(f.scene.objects));f.sceneSha=await sha256(JSON.stringify(f.scene));f.twin.source.sceneSha256=f.sceneSha;f.twin.source.contentSha256=f.scene.componentGraph.contentSha256;return f;}

test('authored drawer/door/free-box executes full source-bound physical review without a qualification upgrade',async()=>{
  const f=fresh(),before=structuredClone(f.scene),r=await review(f);
  assert.equal(r.partCount,7);assert.equal(r.jointCount,2);assert.equal(r.exportReady,true);assert.equal(r.proxyReviewClear,true);
  assert.deepEqual(r.missing,[]);assert.equal(r.rest.total,0);assert.ok(r.sweeps.every(s=>s.samples.length===17&&s.collidingSamples===0));
  assert.equal(r.supports[0].assemblyMassKg,1);assert.deepEqual(r.supports[0].uniformProxyCenterOfMass,[1,.2,0]);
  assert.equal(r.dynamicsExecuted,false);assert.equal(r.continuousSweepValidated,false);assert.deepEqual(f.scene,before);
  assert.ok(Object.values(f.twin.validation).every(v=>v===false));
});

test('imported compiler geometry starts with unknown physical values; omitted mass never defaults',async()=>{
  const f=fresh();f.twin=createTwin(f.scene,f.sceneSha);const r=await review(f);
  assert.equal(r.exportReady,false);assert.equal(r.missing.filter(m=>m.field==='physicalRecord').length,7);
  await assert.rejects(exportInteractiveMJCF(f.twin,f.scene,f.sceneSha),/missing physical inputs/);
  const g=fresh();record(g,'box').mass={value:null,unit:'kg',evidence:null};const missing=await review(g);
  assert.ok(missing.missing.some(m=>m.componentId===g.ids.box&&m.field==='mass'));
  await assert.rejects(exportInteractiveMJCF(g.twin,g.scene,g.sceneSha),/missing physical inputs/);
});

test('unit, source-text, evidence-link, finite-value and mass tampering fail before geometry evaluation',async()=>{
  for(const change of [
    f=>record(f,'box').mass.value=-1,
    f=>record(f,'box').mass.unit='lb',
    f=>record(f,'box').friction.value[0]=Infinity,
    f=>record(f,'box').mass.evidence.documentId='missing',
    f=>f.twin.assets.find(a=>a.componentId===f.ids.box).documentIds=[],
    f=>f.twin.documents[0].body+=' Altered source.',
    f=>f.twin.physics.scaleEvidence.locator='',
    f=>f.twin.source.revision++,
  ]){const f=fresh();change(f);await assert.rejects(check(f));}
});

test('free bodies, floor anchors, support cycles and assembly/joint mismatches are explicit',async()=>{
  for(const change of [
    f=>record(f,'floor_observed').mode='free',
    f=>record(f,'drawer').mode='fixed',
    f=>record(f,'cabinet-top').mode='free',
    f=>f.twin.physics.supports.push({componentId:f.ids.floor_observed,supportComponentId:f.ids.box,evidence:structuredClone(f.twin.physics.supports[0].evidence)}),
    f=>f.twin.physics.parts.push(structuredClone(record(f,'box'))),
  ]){const f=fresh();change(f);await assert.rejects(check(f));}
});

test('a genuine swept obstruction is found between clear endpoints and retained for native diagnosis',async()=>{
  const f=fresh();f.scene.objects.find(p=>p.name==='door').size[1]=.65;await rebind(f);
  const r=await review(f),drawer=r.sweeps.find(s=>s.jointId==='drawer-slide');
  assert.equal(r.rest.total,0);assert.equal(r.exportReady,true);assert.equal(r.proxyReviewClear,false);
  assert.equal(drawer.collidingSamples,12);assert.ok(drawer.samples.some(s=>s.value>.13&&s.collisions===1));
  const pack=await exportInteractiveMJCF(f.twin,f.scene,f.sceneSha);assert.equal(pack.review.proxyReviewClear,false);
  // A reviewed range correction fixes the actual input; no repair is silently applied.
  f.twin.joints.find(j=>j.id==='drawer-slide').max=.1;
  assert.equal((await review(f)).proxyReviewClear,true);
});

test('rest overlap, unsupported placement and gaps remain findings instead of forced corrections',async()=>{
  for(const [centre,expected] of [[[1,-.1,0],'penetration'],[[4,.2,0],'outside'],[[1,.5,0],'gap']]){
    const f=fresh();f.scene.objects.find(p=>p.name==='box').centre=centre;await rebind(f);const r=await review(f);
    assert.equal(r.proxyReviewClear,false);assert.equal(r.supports[0].status,'review-required');
    if(expected==='penetration')assert.ok(r.rest.total>0);
    if(expected==='outside')assert.equal(r.supports[0].centerAboveSupport,false);
    assert.deepEqual(f.scene.objects.find(p=>p.name==='box').centre,centre);
  }
});

test('proxy SAT respects yaw: a gap between rotated slender objects is not an AABB overlap finding',async()=>{
  const f=fresh(),door=f.scene.objects.find(p=>p.name==='door'),drawer=f.scene.objects.find(p=>p.name==='drawer');
  // Move both far from cabinet and floor so only their independently separated OBBs matter.
  door.centre=[5,2,5];door.size=[2,.1,.1];door.yaw_degrees=45;
  drawer.centre=[5,2,5.3];drawer.size=[2,.1,.1];drawer.yaw_degrees=45;
  f.twin.joints=[];f.twin.assets.forEach(a=>a.parentComponentId=null);record(f,'door').mode='fixed';record(f,'drawer').mode='fixed';await rebind(f);
  const r=await review(f);assert.ok(!r.rest.rows.some(p=>[p.a,p.b].includes(f.ids.drawer)&&[p.a,p.b].includes(f.ids.door)));
});

test('MJCF retains nested transforms, mass/friction provenance, units and a nonzero-home range',async()=>{
  const f=fresh();f.twin.joints.find(j=>j.id==='door-hinge').home=15;
  f.scene.objects.find(p=>p.name==='box').yaw_degrees=27;await rebind(f);
  const pack=await exportInteractiveMJCF(f.twin,f.scene,f.sceneSha);
  assert.equal(await sha256(pack.xml),pack.xmlSha256);assert.equal(await sha256(pack.overlayJson),pack.overlaySha256);
  assert.equal(await sha256(pack.sceneJson),pack.canonicalSceneSha256);assert.deepEqual(JSON.parse(pack.overlayJson).physics,f.twin.physics);
  assert.match(pack.xml,/gravity="0 -9.81 0"/);assert.match(pack.xml,/range="-15 75" ref="0"/);
  assert.match(pack.xml,/type="box"/);assert.match(pack.xml,/friction="0.6 0.005 0.0001"/);assert.match(pack.xml,/mass="2"/);
  assert.ok(!pack.xml.includes('<actuator'));assert.equal(pack.physicalRobotValidated,false);assert.equal(pack.metricVerified,false);
  // Rest positions in the shared operational preview stay unchanged even at a nonzero joint home.
  const part=sceneInventory(f.scene).find(p=>p.componentId===f.ids.door),matrix=multiply(componentPoses(f.twin)[f.ids.door],componentRestMatrix(part));
  assert.deepEqual(matrix.slice(12,15),part.centre);
});

test('individual joint checks use bounded sample counts and never claim continuous clearance',async()=>{
  for(const samples of [0,2,34,1.5,NaN])await assert.rejects(reviewInteractiveScene(base.twin,base.scene,base.sceneSha,{samples}),/3 to 33/);
  const r=await reviewInteractiveScene(base.twin,base.scene,base.sceneSha,{samples:5});assert.equal(r.sweeps[0].samples.length,5);assert.equal(r.continuousSweepValidated,false);
});

test('async document hashing cannot mix a changed caller scene into a previous binding',async()=>{
  const f=fresh(),pending=exportInteractiveMJCF(f.twin,f.scene,f.sceneSha);
  f.scene.objects.find(p=>p.name==='box').centre[0]=5;
  record(f,'box').mass.value=77;
  const pack=await pending;
  assert.deepEqual(JSON.parse(pack.sceneJson).objects.find(p=>p.name==='box').centre,[1,.2,0]);
  assert.equal(JSON.parse(pack.overlayJson).physics.parts.find(p=>p.componentId===f.ids.box).mass.value,1);
  assert.ok(pack.xml.includes('pos="1 0.2 0"'));
});
