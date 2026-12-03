import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {parsePLY,parseSplat} from '../../brainsnn-r3f-app/public/world/visual-geometry.mjs';
import {createGaussianMaterialContext,loadGaussianMaterials,reviewGaussianMaterials,exportGaussianMaterialReview,makeAuthoredGaussianMaterials,gaussianMaterialSha256,evaluateDirectGGX,displayDirectGGX,linearToSRGB,MIN_GGX_ROUGHNESS} from '../../brainsnn-r3f-app/public/world/gaussian-material-data.mjs';

const encoder=new TextEncoder(),decoder=new TextDecoder();
const example=await makeAuthoredGaussianMaterials();
const context=await createGaussianMaterialContext({buffer:example.sourceBytes,name:example.sourceName});
const original=JSON.parse(decoder.decode(example.sidecarBytes));
const encode=value=>encoder.encode(JSON.stringify(value));
const copy=()=>structuredClone(original);
const close=(a,b,tolerance=1e-10)=>assert.ok(Math.abs(a-b)<=tolerance,`${a} != ${b}`);
const baseOptions={normal:[0,0,1],viewDirection:[0,0,1],lightDirection:[0,0,1],albedo:[.5,.25,.125],roughness:1,metallic:0};

test('authored source and sidecar are complete, distinct from baked DC colour and use exact source rows',async()=>{
  assert.equal(context.source.totalRows,598);
  assert.equal(context.source.sha256,await gaussianMaterialSha256(example.sourceBytes));
  const bundle=await loadGaussianMaterials(context,example.sidecarBytes),review=reviewGaussianMaterials(bundle);
  assert.equal(review.diagnostics.coveredRows,598);assert.equal(review.diagnostics.acceptedRows,0);
  assert.deepEqual([...new Set(review.coverage)],[1]);assert.deepEqual(review.acceptedProposalIds,[]);
  const source=parsePLY(example.sourceBytes);
  assert.notEqual(source.points[6],review.linearAlbedo[0]);
  assert.equal(bundle.provenance.find(p=>p.id==='authored-estimate').kind,'estimated');
  assert.equal(review.diagnostics.physicalValidation,false);
});

test('source snapshots and frozen declarations cannot be changed after binding',async()=>{
  const bytes=new Uint8Array(example.sourceBytes.slice(0)),ctx=await createGaussianMaterialContext({buffer:bytes,name:example.sourceName});
  bytes.fill(0);assert.equal(ctx.source.sha256,context.source.sha256);
  const input=example.sidecarBytes.slice(),bundle=await loadGaussianMaterials(ctx,input);input.fill(0);
  assert.throws(()=>{bundle.materials[0].albedo[0]=1;},TypeError);
  const exposed=bundle.originalSidecarBytes;exposed.fill(0);
  assert.deepEqual(bundle.originalSidecarBytes,example.sidecarBytes);
  ctx.sourceIndices[0]=999;
  assert.equal(reviewGaussianMaterials(bundle).sourceIndices[0],0);
});

test('exact source bytes, length and row count are all required',async()=>{
  for(const [key,value] of [['sha256','a'.repeat(64)],['bytes',original.source.bytes+1],['totalRows',597]]){
    const doc=copy();doc.source[key]=value;await assert.rejects(loadGaussianMaterials(context,encode(doc)),/does not match/);
  }
  const changed=encoder.encode(decoder.decode(example.sourceBytes).replace('authored material review room','authored material review ROOM'));
  const ctx=await createGaussianMaterialContext({buffer:changed,name:example.sourceName});
  await assert.rejects(loadGaussianMaterials(ctx,example.sidecarBytes),/does not match/);
});

test('edited geometry and retained row substitutions cannot reuse a source context',async()=>{
  const parsed=parsePLY(example.sourceBytes);parsed.points[0]+=.1;
  await assert.rejects(createGaussianMaterialContext({buffer:example.sourceBytes,name:example.sourceName,parsed}),/geometry or appearance was edited/);
  const relabeled=parsePLY(example.sourceBytes);relabeled.sourceIndices[1]=0;
  await assert.rejects(createGaussianMaterialContext({buffer:example.sourceBytes,name:example.sourceName,parsed:relabeled}),/row identities changed/);
});

test('material records require unique source row IDs and explicit provenance',async()=>{
  for(const mutate of [doc=>{doc.materials[1].sourceRow=doc.materials[0].sourceRow;},doc=>{doc.materials[1].sourceRow=598;},doc=>{doc.materials[1].sourceRow=-1;},doc=>{doc.materials[1].materialProvenanceId='absent';},doc=>{doc.materials[1].partId='absent';}]){
    const doc=copy();mutate(doc);await assert.rejects(loadGaussianMaterials(context,encode(doc)));
  }
  const doc=copy();doc.materials[0].materialProvenanceId='authored-estimate';
  await assert.rejects(loadGaussianMaterials(context,encode(doc)),/belong in proposals/);
});

test('reject nonfinite or unbounded material inputs, unsupported conventions and duplicate JSON keys',async()=>{
  for(const mutate of [d=>{d.materials[0].normal=[0,0,0];},d=>{d.materials[0].normal=[0,0,2];},d=>{d.materials[0].roughness=-.1;},d=>{d.materials[0].metallic=1.1;},d=>{d.materials[0].albedo[0]='0.3';},d=>{d.materials[0].albedo[0]=null;},d=>{d.conventions.albedoColorSpace='srgb';},d=>{d.materials[0].measured=true;}]){
    const doc=copy();mutate(doc);await assert.rejects(loadGaussianMaterials(context,encode(doc)));
  }
  const text=JSON.stringify(original).replace('"roughness":0.82','"roughness":0.82,"roughness":0.2');
  await assert.rejects(loadGaussianMaterials(context,encoder.encode(text)),/Duplicate/);
  const huge=JSON.stringify(original).replace('"roughness":0.82','"roughness":1e999');
  await assert.rejects(loadGaussianMaterials(context,encoder.encode(huge)),/finite/);
  await assert.rejects(loadGaussianMaterials(context,new Uint8Array([0xff,0xfe])),/UTF-8/);
});

test('pending proposals never modify baseline and only explicitly accepted consistent views fuse',async()=>{
  const doc=copy();doc.proposals[0].rows.forEach(r=>r.confidence=.25);doc.proposals[1].rows.forEach(r=>r.confidence=.75);
  const bundle=await loadGaussianMaterials(context,encode(doc)),row=doc.proposals[0].rows[0].sourceRow;
  const pending=reviewGaussianMaterials(bundle);close(pending.roughness[row],.42,1e-7);assert.equal(pending.coverage[row],1);
  const reviewed=reviewGaussianMaterials(bundle,{acceptedProposalIds:['authored-view-B','authored-view-A']});
  close(reviewed.roughness[row],.43,1e-7);assert.equal(reviewed.coverage[row],2);assert.equal(reviewed.diagnostics.acceptedRows,56);assert.equal(reviewed.diagnostics.conflictRows,0);
  assert.deepEqual(reviewed.acceptedProposalIds,['authored-view-A','authored-view-B']);
  assert.throws(()=>reviewGaussianMaterials(bundle,{acceptedProposalIds:['absent']}),/Unknown/);
  assert.throws(()=>reviewGaussianMaterials(bundle,{acceptedProposalIds:['authored-view-A','authored-view-A']}),/unique/);
});

test('conflicting accepted estimates retain baseline; without baseline they remain unknown',async()=>{
  const bundle=await loadGaussianMaterials(context,example.sidecarBytes),row=original.proposals[0].rows[0].sourceRow;
  const conflict=reviewGaussianMaterials(bundle,{acceptedProposalIds:['authored-view-A','authored-view-C-conflict']});
  assert.equal(conflict.diagnostics.conflictRows,56);assert.equal(conflict.diagnostics.acceptedRows,0);assert.equal(conflict.coverage[row],1);close(conflict.roughness[row],.42,1e-7);
  const doc=copy();doc.materials=doc.materials.filter(r=>r.partId!=='paint');
  const missing=reviewGaussianMaterials(await loadGaussianMaterials(context,encode(doc)),{acceptedProposalIds:['authored-view-A','authored-view-C-conflict']});
  assert.equal(missing.diagnostics.missingRows,56);assert.equal(missing.coverage[row],0);assert.equal(missing.partIndex[row],-1);
  assert.deepEqual([...missing.normals.slice(row*3,row*3+3)],[0,0,0]);
});

test('normal disagreement and part boundaries also withhold fusion',async()=>{
  for(const mutate of [r=>{r.normal=[0,1,0];},r=>{r.partId='metal';},r=>{r.albedo=[.9,.9,.9];},r=>{r.metallic=1;}]){
    const doc=copy();doc.proposals[1].rows.forEach(mutate);
    const result=reviewGaussianMaterials(await loadGaussianMaterials(context,encode(doc)),{acceptedProposalIds:['authored-view-A','authored-view-B']});
    assert.equal(result.diagnostics.conflictRows,56);assert.equal(result.diagnostics.acceptedRows,0);
  }
});

test('a view cannot inflate its weight with duplicate rows across multiple proposals',async()=>{
  const doc=copy();doc.proposals[1].viewId=doc.proposals[0].viewId;
  await assert.rejects(loadGaussianMaterials(context,encode(doc)),/one proposal per view/);
  for(const value of [0,-1,2,true]){const next=copy();next.proposals[0].rows[0].confidence=value;await assert.rejects(loadGaussianMaterials(context,encode(next)),/confidence/);}
});

test('review export is hash-bound, reproduces accepted material values and retains estimated provenance',async()=>{
  const bundle=await loadGaussianMaterials(context,example.sidecarBytes),review=reviewGaussianMaterials(bundle,{acceptedProposalIds:['authored-view-A','authored-view-B']});
  const lighting={model:'lambert-ggx-direct-v1',mode:'lit',direction:[1,1,1],color:[1,.9,.8],intensity:1,ambient:.1,display:'linear-clamp-srgb',minimumRoughness:MIN_GGX_ROUGHNESS};
  const out=await exportGaussianMaterialReview(bundle,review,{lighting});
  assert.equal(out.receipt.review.sha256,await gaussianMaterialSha256(out.sidecarBytes));assert.equal(out.receipt.source.sha256,context.source.sha256);
  assert.equal(out.receipt.geometryChanged,false);assert.equal(out.receipt.materialModelExecuted,false);assert.equal(out.receipt.albedoRecovered,false);assert.equal(out.receipt.shadowRaysTraced,false);
  const renamed=await createGaussianMaterialContext({buffer:example.sourceBytes,name:'source.ply'}),reopened=await loadGaussianMaterials(renamed,out.sidecarBytes);
  assert.deepEqual(reopened.savedAcceptedProposalIds,review.acceptedProposalIds);
  // Importing a saved decision does not silently accept it; the caller explicitly reapplies the saved selection.
  assert.equal(reviewGaussianMaterials(reopened).diagnostics.acceptedRows,0);
  const replay=reviewGaussianMaterials(reopened,{acceptedProposalIds:reopened.savedAcceptedProposalIds});
  assert.deepEqual(replay.linearAlbedo,review.linearAlbedo);assert.deepEqual(replay.roughness,review.roughness);assert.equal(reopened.provenance.find(p=>p.id==='authored-estimate').kind,'estimated');
  const damaged=structuredClone(out.sidecar);damaged.materials.at(-1).roughness=.999;
  await assert.rejects(loadGaussianMaterials(renamed,encode(damaged)),/do not reproduce/);
  const changed=structuredClone(out.sidecar);changed.diagnostics.coveredRows=1;
  await assert.rejects(loadGaussianMaterials(renamed,encode(changed)),/do not reproduce/);
});

test('saved arbitrary unit normals round trip without cumulative normalization drift',async()=>{
  const doc=copy(),normal=[.1,.2,Math.sqrt(.95)];for(const r of doc.materials)r.normal=normal;
  const bundle=await loadGaussianMaterials(context,encode(doc)),review=reviewGaussianMaterials(bundle),out=await exportGaussianMaterialReview(bundle,review);
  const reopened=await loadGaussianMaterials(context,out.sidecarBytes);assert.deepEqual(reviewGaussianMaterials(reopened).normals,review.normals);
});

test('modified render buffers or foreign reviews cannot be exported as their old result',async()=>{
  const bundle=await loadGaussianMaterials(context,example.sidecarBytes),review=reviewGaussianMaterials(bundle);review.roughness[0]=.01;
  await assert.rejects(exportGaussianMaterialReview(bundle,review),/buffers changed/);
  const other=await loadGaussianMaterials(context,example.sidecarBytes);
  await assert.rejects(exportGaussianMaterialReview(other,reviewGaussianMaterials(bundle)),/current material review/);
});

test('lighting settings are snapshotted before asynchronous export hashes',async()=>{
  const bundle=await loadGaussianMaterials(context,example.sidecarBytes),review=reviewGaussianMaterials(bundle);
  const lighting={model:'lambert-ggx-direct-v1',mode:'lit',direction:[0,0,1],color:[1,.7,.4],intensity:2,ambient:.03,display:'linear-clamp-srgb',minimumRoughness:.045},expected=structuredClone(lighting);
  const pending=exportGaussianMaterialReview(bundle,review,{lighting});
  lighting.direction[0]=1;lighting.intensity=0;lighting.mode='original';
  const result=await pending;
  assert.deepEqual(result.receipt.lighting,expected);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(result.receiptBytes)).lighting,expected);
});

test('changing a returned export JSON object cannot poison a later export of the same review',async()=>{
  const bundle=await loadGaussianMaterials(context,example.sidecarBytes),review=reviewGaussianMaterials(bundle,{acceptedProposalIds:['authored-view-A']});
  const first=await exportGaussianMaterialReview(bundle,review),row=first.sidecar.materials.find(r=>r.state===2),expected=row.roughness;
  row.roughness=.001;row.albedo[0]=.999;
  const second=await exportGaussianMaterialReview(bundle,review),again=second.sidecar.materials.find(r=>r.sourceRow===row.sourceRow);
  assert.equal(again.roughness,expected);assert.notEqual(again.albedo[0],.999);
  await loadGaussianMaterials(context,second.sidecarBytes);
});

function largeSplat(total=100002){
  const buffer=new ArrayBuffer(total*32),dv=new DataView(buffer);
  for(let i=0;i<total;i++){const b=i*32;dv.setFloat32(b,i*.00001,true);for(let j=3;j<6;j++)dv.setFloat32(b+4*j,.01,true);for(let j=0;j<4;j++)dv.setUint8(b+24+j,255);dv.setUint8(b+28,255);for(let j=1;j<4;j++)dv.setUint8(b+28+j,128);}
  return buffer;
}
const largeBuffer=largeSplat();
const largeContext=await createGaussianMaterialContext({buffer:largeBuffer,name:'authored-large.splat',parsed:parseSplat(largeBuffer)});

test('all source rows are checked even when the viewer samples them out',async()=>{
  assert.equal(largeContext.renderedRows,50001);assert.equal(largeContext.sourceIndices.includes(1),false);
  const invalid=largeBuffer.slice(0);new DataView(invalid).setFloat32(32,NaN,true);
  await assert.rejects(createGaussianMaterialContext({buffer:invalid,name:'bad-hidden-row.splat'}),/finite/);
  const tooMany=largeSplat(200001);await assert.rejects(createGaussianMaterialContext({buffer:tooMany,name:'oversized.splat'}),/200,000/);
});

test('invalid undisplayed material rows fail and valid undisplayed coverage is counted',async()=>{
  const doc=copy();doc.source={sha256:largeContext.source.sha256,bytes:largeContext.source.bytes,totalRows:largeContext.source.totalRows};doc.materials=[{...doc.materials[0],sourceRow:1}];doc.proposals=[];
  const bundle=await loadGaussianMaterials(largeContext,encode(doc)),review=reviewGaussianMaterials(bundle);
  assert.equal(review.diagnostics.coveredRows,1);assert.equal(review.diagnostics.renderedCoveredRows,0);assert.equal(review.diagnostics.missingRows,100001);
  doc.materials[0].normal=[0,0,2];await assert.rejects(loadGaussianMaterials(largeContext,encode(doc)),/Material normal/);
});

test('GGX normal-incidence cases match closed-form independent values',()=>{
  const dielectric=evaluateDirectGGX(baseOptions);
  for(let i=0;i<3;i++)close(dielectric[i],(.96*baseOptions.albedo[i]+.01)/Math.PI);
  const metal=evaluateDirectGGX({...baseOptions,metallic:1});for(let i=0;i<3;i++)close(metal[i],baseOptions.albedo[i]/(4*Math.PI));
  const black=evaluateDirectGGX({...baseOptions,albedo:[0,0,0]});for(const v of black)close(v,.01/Math.PI); // dielectric still reflects at its surface
});

test('direct BRDF is reciprocal, scales with incident radiance and preserves light colour',()=>{
  const V=[.6,0,.8],L=[0,.8,.6],base={...baseOptions,roughness:.45,viewDirection:V,lightDirection:L,metallic:.3};
  const a=evaluateDirectGGX(base),b=evaluateDirectGGX({...base,viewDirection:L,lightDirection:V});
  for(let i=0;i<3;i++)close(a[i]/.6,b[i]/.8);
  const twice=evaluateDirectGGX({...base,intensity:2}),red=evaluateDirectGGX({...base,lightColor:[1,0,0]});
  for(let i=0;i<3;i++)close(twice[i],a[i]*2);close(red[0],a[0]);assert.equal(red[1],0);assert.equal(red[2],0);
});

test('back faces and lights below the surface have no direct term; ambient is explicit diffuse fill',()=>{
  assert.deepEqual(evaluateDirectGGX({...baseOptions,lightDirection:[0,0,-1]}),[0,0,0]);
  assert.deepEqual(evaluateDirectGGX({...baseOptions,viewDirection:[0,0,-1]}),[0,0,0]);
  const fill=evaluateDirectGGX({...baseOptions,intensity:0,ambient:.2});for(let i=0;i<3;i++)close(fill[i],.2*baseOptions.albedo[i]);
  assert.deepEqual(evaluateDirectGGX({...baseOptions,intensity:0,ambient:.2,metallic:1}),[0,0,0]);
});

test('roughness floor, sharp highlight and linear-clamp-sRGB convention are stable',()=>{
  assert.deepEqual(evaluateDirectGGX({...baseOptions,roughness:0}),evaluateDirectGGX({...baseOptions,roughness:MIN_GGX_ROUGHNESS}));
  assert.ok(evaluateDirectGGX({...baseOptions,roughness:.2})[0]>evaluateDirectGGX({...baseOptions,roughness:.8})[0]);
  close(linearToSRGB(.0031308),.040449936);close(linearToSRGB(.5),.7353569830524495);assert.equal(linearToSRGB(-1),0);close(linearToSRGB(2),1);
  for(const v of displayDirectGGX({...baseOptions,roughness:0}))close(v,1);
  assert.throws(()=>evaluateDirectGGX({...baseOptions,normal:[0,0,0]}),/nonzero/);
  assert.throws(()=>evaluateDirectGGX({...baseOptions,roughness:NaN}),/finite/);
});

test('committed authored pair exactly matches the generator and remains importable',async()=>{
  const source=await readFile(new URL('../../examples/gaussian-materials/authored-material-room.ply',import.meta.url));
  const sidecar=await readFile(new URL('../../examples/gaussian-materials/authored-material-room.materials.json',import.meta.url));
  assert.deepEqual(new Uint8Array(source),new Uint8Array(example.sourceBytes));assert.deepEqual(new Uint8Array(sidecar),example.sidecarBytes);
});
