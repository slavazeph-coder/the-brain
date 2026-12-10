import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {INSPECTION_SCHEMAS,canonicalInspectionJSON,inspectionHash,inspectionSettings,parseInspectionJSON,
  inspectionSourceFromSurvey,boundsFromInspectionPicks,validateInspectionManifest,validateInspectionReport,
  inspectionMeasurementValue,inspectionToleranceStatus,inspectionUncertainty,compareInspectionReports,
  inspectionAdvisory,createInspectionReview} from '../../brainsnn-r3f-app/public/world/dimensional-inspection.mjs';

// Authored points fitted by the real native kernel. This fixture checks software
// interchange and arithmetic; it is deliberately not physical validation evidence.
const fixture=JSON.parse(await readFile(new URL('../../brainsnn-r3f-app/public/world/examples/dimensional-inspection/report.json',import.meta.url),'utf8'));
const clone=value=>JSON.parse(JSON.stringify(value));
const manifest=()=>clone(fixture.frozenManifest);
async function resign(report) {
  report.manifestSha256=await inspectionHash(report.frozenManifest);
  report.settingsSha256=await inspectionHash(inspectionSettings(report.frozenManifest));
  const unsigned={...report};delete unsigned.reportSha256;report.reportSha256=await inspectionHash(unsigned);return report;
}
function reviewSource() {return {name:'scan.json',sourceSha256:fixture.source.sha256,units:'m',coordinateFrame:'right-handed-y-up',metresPerSourceUnit:17,fromSource:[[17,0,0,4],[0,17,0,5],[0,0,17,6]],sourceFrame:'retained-exact-ancestral-frame'};}

test('cross-language canonical digest uses identical f64 tokens for integers, decimals and negative zero',async()=>{
  assert.equal(canonicalInspectionJSON({z:-0,a:[1,1e-7]}),'{"a":[{"$f64":"3ff0000000000000"},{"$f64":"3e7ad7f29abcaf48"}],"z":{"$f64":"0000000000000000"}}');
  assert.equal(await inspectionHash({value:1}),await inspectionHash({value:1.0}));
  assert.equal(await inspectionHash({a:1,z:2}),await inspectionHash({z:2,a:1}));
  await assert.rejects(()=>inspectionHash({value:Infinity}),/non-finite/);
  await assert.rejects(()=>inspectionHash({value:{$f64:'3ff0000000000000'}}),/reserved/);
});

test('strict import rejects duplicate and escaped duplicate keys before an earlier source can disappear',()=>{
  assert.throws(()=>parseInspectionJSON('{"source":{"sha256":"first","sha256":"last"}}'),/Duplicate/);
  assert.throws(()=>parseInspectionJSON('{"source":{"sha256":"first","sha\\u003256":"last"}}'),/Duplicate/);
  assert.throws(()=>parseInspectionJSON('{"x":1e999}'),/non-finite/);
  assert.throws(()=>parseInspectionJSON('['.repeat(25)+'0'+']'.repeat(25)),/deeply nested/);
  const expected={value:[null,'escaped " quote',false,0]};assert.deepEqual(parseInspectionJSON(JSON.stringify(expected)),expected);
});

test('Survey JSON coordinates remain canonical without reapplying historical source transforms',()=>{
  const source=inspectionSourceFromSurvey({source:reviewSource(),preparation:{method:'source-json-ordered-rows'}});
  assert.equal(source.metresPerUnit,1);assert.equal(source.inputUpAxis,'y');
  assert.equal(source.sha256,fixture.source.sha256);assert.equal(source.coordinateFrame,'right-handed-y-up');
  assert.equal(source.path,'scan.json');assert.equal(source.fromSource,undefined);
});

test('PLY axis and original unit conversion are declared without converting picked bounds again',()=>{
  const source={...reviewSource(),name:'millimetre-z-up.ply'},preparation={inputUpAxis:'z',declaredMetresPerUnit:.001};
  const result=inspectionSourceFromSurvey({source,preparation},'/operator/original-scan.ply');
  assert.equal(result.metresPerUnit,.001);assert.equal(result.inputUpAxis,'z');assert.equal(result.path,'/operator/original-scan.ply');
  assert.throws(()=>inspectionSourceFromSurvey({source}),/axis and unit/);
  const bounds=boundsFromInspectionPicks([[10,20,30,255,0,0],[11,22,33,255,0,0]],[0,1],.01);
  assert.deepEqual(bounds,{min:[9.99,19.99,29.99],max:[11.01,22.01,33.01]});
  assert.throws(()=>boundsFromInspectionPicks([[0,0,0],[1,0,1]],[0,1],0),/padding/);
  assert.throws(()=>boundsFromInspectionPicks([[0,0,0],[1,1,1]],[0,0],.01),/different/);
});

test('the authored native fixture passes cross-language hashes, bound row IDs and four geometric checks',async()=>{
  const report=await validateInspectionReport(fixture,{source:fixture.source,manifest:fixture.frozenManifest});
  assert.equal(report.evidenceBasis,'authored-regression-fixture');assert.equal(report.features.length,6);
  assert.deepEqual(report.measurements.map(m=>m.status),['pass','pass','fail','indeterminate']);
  assert.equal(report.overallStatus,'fail');assert.equal(report.physicalValidated,false);assert.equal(report.certified,false);
  assert.ok(Object.isFrozen(report));assert.ok(Object.isFrozen(report.features[0].fit.center));
  assert.ok(Math.abs(inspectionMeasurementValue(report.frozenManifest.measurements[0],report.features).measured-.15)<1e-12);
  assert.ok(Math.abs(inspectionMeasurementValue(report.frozenManifest.measurements[1],report.features).measured-.7)<1e-12);
  assert.ok(Math.abs(inspectionMeasurementValue(report.frozenManifest.measurements[2],report.features).measured-2)<1e-10);
  assert.ok(Math.abs(inspectionMeasurementValue(report.frozenManifest.measurements[3],report.features).measured-.15)<1e-12);
});

test('validated report snapshots cannot inherit an edit during asynchronous hashing',async()=>{
  const input=clone(fixture),pending=validateInspectionReport(input);input.source.sha256='b'.repeat(64);input.features[0].fit.radiusMetres=500;
  const report=await pending;assert.equal(report.source.sha256,fixture.source.sha256);assert.equal(report.features[0].fit.radiusMetres,.075);
});

test('source bytes, frame, unit declaration and ancestral frame must match the current Survey source',async()=>{
  for(const source of [
    {...fixture.source,sha256:'f'.repeat(64)}, {...fixture.source,inputUpAxis:'z'},
    {...fixture.source,metresPerUnit:.001}, {...fixture.source,coordinateFrame:'other-site'},
    {...fixture.source,sourceFrame:'different-ancestry'}, {...fixture.source,fromSource:[[1,0,0,1],[0,1,0,0],[0,0,1,0]]}
  ]) await assert.rejects(()=>validateInspectionReport(fixture,{source}),/source|Source|frame|frozen/i);
});

test('a new source-bound job cannot import a report from changed regions, uncertainty or references',async()=>{
  for(const mutate of [m=>m.features[0].roi.min[0]-=.01,m=>m.features[0].settings.maxRmsResidualMetres*=2,
    m=>m.measurements[0].nominal+=.001,m=>m.measurements[0].uncertainty.expanded*=2,
    m=>m.reference.revision='later',m=>m.reference.sha256='f'.repeat(64)]) {
    const m=manifest();mutate(m);await assert.rejects(()=>validateInspectionReport(fixture,{manifest:m}),/frozen inspection job/);
  }
});

test('invalid manifest identities, nonfinite regions and unsupported measurement geometry are refused',()=>{
  for(const mutate of [
    m=>m.features[0].id='bad/name',m=>m.features[1].id=m.features[0].id,
    m=>m.features[0].roi.min[0]=NaN,m=>m.features[0].roi.max[0]=m.features[0].roi.min[0]-1,
    m=>m.features[0].settings.maxP95ResidualMetres=-1,m=>m.features[0].settings.minCoverageDegrees=120,
    m=>m.source.registered=false,m=>m.source.units='mm',m=>m.reference.frozen=false,
    m=>m.measurements[1].features=['bore-a','bore-b'],m=>m.measurements[0].features=['face-a'],
    m=>m.measurements[3].features=['bore-a','bore-b'],m=>m.measurements[0].tolerance.lower=1,
    m=>m.measurements[0].uncertainty.coverageFactor=.5,m=>m.measurements[0].uncertainty.basis='',
    m=>m.features=Array.from({length:33},()=>m.features[0])
  ]) {const m=manifest();mutate(m);assert.throws(()=>validateInspectionManifest(m));}
});

test('report editing fails the receipt hash before its results can be displayed',async()=>{
  const report=clone(fixture);report.measurements[0].measured=999;
  await assert.rejects(()=>validateInspectionReport(report),/fingerprint/);
});

test('rehashing an edited radius, distance, angle, deviation or interval cannot bypass arithmetic checks',async()=>{
  for(const mutate of [
    r=>r.features.find(f=>f.id==='circle-a').fit.radiusMetres+=.01,
    r=>r.features.find(f=>f.id==='circle-b').fit.center[0]+=.01,
    r=>r.measurements[2].measured+=.001,
    r=>r.measurements[0].deviation+=.001,
    r=>r.measurements[0].interval[0]+=.001,
    r=>r.measurements[0].deviationInterval[1]+=.001,
    r=>r.measurements[0].uncertainty.expanded*=2,
    r=>r.measurements[3].parallelismDegrees=.5
  ]) {const report=clone(fixture);mutate(report);await resign(report);await assert.rejects(()=>validateInspectionReport(report),/arithmetic|uncertainty/);}
});

test('quality acceptance cannot bypass residual, coverage, span, conditioning or numeric-resolution gates',async()=>{
  for(const mutate of [
    r=>r.features[0].quality.rmsResidualMetres=1,
    r=>r.features[0].quality.p95ResidualMetres=1,
    r=>r.features[0].quality.angularCoverageDegrees=100,
    r=>r.features[0].quality.angularBinsOccupied=4,
    r=>r.features[0].quality.axialSpanMetres=0,
    r=>r.features[0].quality.spanMetres[1]=0,
    r=>r.features[0].quality.conditionNumber=1000001,
    r=>r.features.find(f=>f.kind==='plane').quality.normalConditionNumber=11,
    r=>r.features.find(f=>f.kind==='plane').quality.normalIdentifiabilityRatio=.09,
    r=>{delete r.features.find(f=>f.kind==='plane').quality.normalConditionNumber;},
    r=>r.features[0].quality.numericResolutionMetres=1,
    r=>r.features[0].fit.axis=[0,2,0],
    r=>r.features[0].quality.reasons=['Rejected in authored adversarial fixture']
  ]) {const report=clone(fixture);mutate(report);await resign(report);await assert.rejects(()=>validateInspectionReport(report));}
});

test('retained-source row ranges, their count, fingerprint and tiny preview are mutually checked',async()=>{
  for(const mutate of [
    r=>r.features[0].sourceRows.count++,
    r=>r.features[0].sourceRows.ranges=[[0,r.source.pointCount+1]],
    r=>r.features[0].sourceRows.ranges[0][1]--,
    r=>r.features[0].preview.rowIds[0]=r.source.pointCount,
    r=>r.features[0].preview.points[0][0]=1e9,
    r=>r.features[0].preview.displayOnly=false,
    r=>r.features[0].sourceRows.sha256='e'.repeat(64),
    r=>r.features[0].sourceRows.geometrySha256='missing',
    r=>r.features[0].preview.points.push(...r.features[0].preview.points)
  ]) {const report=clone(fixture);mutate(report);await resign(report);await assert.rejects(()=>validateInspectionReport(report));}
});

test('tampered conformance statuses, certification and native-processing claims are refused',async()=>{
  for(const mutate of [r=>r.measurements[0].status='fail',r=>r.overallStatus='pass',r=>r.producer.thinningApplied=true,
    r=>r.producer.execution='browser',r=>r.producer.automaticAlignmentApplied=true,
    r=>r.source.registrationVerified=true,r=>r.source.evidenceBasis='field-verified',
    r=>r.reference.independentlyAuthenticated=true]) {
    const report=clone(fixture);mutate(report);await resign(report);await assert.rejects(()=>validateInspectionReport(report));
  }
  for(const mutate of [r=>r.certified=true,r=>r.physicalValidated=true,r=>r.source.certified=true]) {const report=clone(fixture);mutate(report);await assert.rejects(()=>validateInspectionReport(report),/validation|certification/);}
});

test('guard bands make missing or partial-overlap uncertainty indeterminate, with inclusive boundaries',()=>{
  const input={nominal:10,tolerance:{lower:-1,upper:1},uncertainty:{expanded:.2}};
  assert.equal(inspectionToleranceStatus({...input,measured:10}),'pass');
  assert.equal(inspectionToleranceStatus({...input,measured:10.8}),'pass');
  assert.equal(inspectionToleranceStatus({...input,measured:10.9}),'indeterminate');
  assert.equal(inspectionToleranceStatus({...input,measured:11.2}),'indeterminate');
  assert.equal(inspectionToleranceStatus({...input,measured:11.3}),'fail');
  assert.equal(inspectionToleranceStatus({...input,measured:10,uncertainty:null}),'indeterminate');
  assert.equal(inspectionToleranceStatus({...input,measured:10,fitAccepted:false}),'indeterminate');
  assert.equal(inspectionToleranceStatus({...input,measured:10,parallelAccepted:false}),'indeterminate');
});

test('uncertainty budgets require explicit independence and never infer uncertainty from residuals',()=>{
  const declared={coverageFactor:2,basis:'Authored uncertainty arithmetic fixture',components:[{name:'calibration',standard:3},{name:'repeatability',standard:4}]};
  assert.equal(inspectionUncertainty(declared).available,false);
  assert.equal(inspectionUncertainty({...declared,independenceDeclared:true}).expanded,10);
  assert.equal(inspectionUncertainty({...declared,independenceDeclared:true,correlations:[[1,0],[0,1]]}).available,false);
  assert.equal(inspectionUncertainty(null).expanded,null);
  assert.throws(()=>inspectionUncertainty({...declared,expanded:1}),/not both/);
  assert.throws(()=>inspectionUncertainty({...declared,components:[{name:'same',standard:1},{name:'same',standard:2}]}),/unique/);
});

test('an unavailable circle fit retains only an indeterminate diagnostic, with no invented angular stats',async()=>{
  const input=clone(fixture),feature=input.features.find(f=>f.id==='circle-a');feature.fit=null;
  feature.quality={accepted:false,reasons:['Authored unavailable-fit regression'],pointCount:feature.sourceRows.count,rmsResidualMetres:null,p95ResidualMetres:null,maxResidualMetres:null,spanMetres:[0,0,0],conditionNumber:null};
  for(const measurement of input.measurements.filter(m=>m.features.includes(feature.id))) Object.assign(measurement,{measured:null,deviation:null,interval:null,deviationInterval:null,status:'indeterminate',reasons:['Required feature unavailable in authored regression']});
  const report=await validateInspectionReport(await resign(input));assert.equal(report.features.find(f=>f.id===feature.id).quality.accepted,false);assert.equal(report.measurements[0].status,'indeterminate');
});

test('small near-parallel angles retain atan2 resolution, and plane normals are undirected',()=>{
  const angle=1e-8,features=[{id:'a',fit:{center:[0,0,0],normal:[0,1,0]}},{id:'b',fit:{center:[0,2,0],normal:[Math.sin(angle),-Math.cos(angle),0]}}];
  const result=inspectionMeasurementValue({kind:'axis-angle',features:['a','b']},features);
  assert.ok(Math.abs(result.measured-angle*180/Math.PI)<1e-12);
  const separation=inspectionMeasurementValue({kind:'plane-separation',features:['a','b']},features);assert.ok(Math.abs(separation.measured-2)<1e-12);
});

test('repeat comparison requires validated reports, different source bytes and an explicit common-frame declaration',async()=>{
  const current=await validateInspectionReport(fixture),input=clone(fixture);input.source.sha256=input.frozenManifest.source.sha256='b'.repeat(64);
  const baseline=await validateInspectionReport(await resign(input));
  assert.throws(()=>compareInspectionReports(current,baseline),/Confirm/);
  assert.throws(()=>compareInspectionReports(current,current,{registrationConfirmed:true}),/different original/);
  assert.throws(()=>compareInspectionReports(clone(current),baseline,{registrationConfirmed:true}),/Validate/);
  const compared=compareInspectionReports(current,baseline,{registrationConfirmed:true});
  assert.equal(compared.dimensions[0].delta,0);assert.equal(compared.dimensions[0].expandedBound,.0004);assert.equal(compared.dimensions[0].status,'overlaps-zero');
  assert.equal(compared.dimensions[3].status,'indeterminate');assert.equal(compared.physicalValidated,false);assert.equal(compared.certified,false);
  const changed=clone(input);changed.frozenManifest.reference.revision='different';changed.reference.revision='different';const other=await validateInspectionReport(await resign(changed));
  assert.throws(()=>compareInspectionReports(current,other,{registrationConfirmed:true}),/reference/);
});

test('source-bound draft and Grace handoff contain the validated report and a bounded typed aggregate',async()=>{
  const report=await validateInspectionReport(fixture),advisory=inspectionAdvisory(report);
  assert.deepEqual(advisory.dimensionCounts,{pass:2,fail:1,indeterminate:1});assert.equal(advisory.advisoryOnly,true);assert.equal(advisory.physicalCommandsAllowed,false);
  for(const key of ['source','features','commands','notes','path','geometry','scope','measurements']) assert.equal(advisory[key],undefined);
  assert.equal(advisory.sourceSha256,fixture.source.sha256);assert.equal(advisory.reportSha256,fixture.reportSha256);
  const review=createInspectionReview({report,reviewer:'Authored fixture reviewer',note:'Software regression; no physical survey validation.',decision:'needs-follow-up'});
  assert.equal(review.schema,INSPECTION_SCHEMAS.review);assert.equal(review.status,'draft-review');assert.equal(review.reportSha256,report.reportSha256);assert.equal(review.physicalValidated,false);
  assert.throws(()=>inspectionAdvisory(fixture),/Validate/);
  assert.throws(()=>inspectionAdvisory(report,{currentReportSha256:report.reportSha256}),/not bound/);
  assert.throws(()=>createInspectionReview({report,decision:'certified'}),/draft review/);
});
