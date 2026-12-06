import test from 'node:test';
import assert from 'node:assert/strict';
import {placeSurveyPlan} from '../../brainsnn-r3f-app/public/world/survey-control.mjs';

const fixture=()=>({placement:{axis:'y',uAxis:'+X',vAxis:'-Z',units:'m',source:{sourceSha256:'a'.repeat(64)}},
  worldFile:'.5\n0\n0\n-.5\n2.25\n3.75\n',gridName:'Site grid A',toleranceM:.01,
  controls:[{row:3,xyz:[2,6,-3],easting:100,northing:200},{row:8,xyz:[7,-3,-3],easting:100,northing:205}]});

test('a rigid 90 degree rotation places pixel centres in the supplied site grid',()=>{
  const {record,worldFile}=placeSurveyPlan(fixture());
  const [a,d,b,e,c,f]=worldFile.trim().split('\n').map(Number);
  assert.deepEqual([c,f],[99.25,200.25]);
  assert.deepEqual([c+a+2*b,f+d+2*e],[100.25,200.75]);
  assert.equal(record.siteSpanM,5);assert.equal(record.metricVerified,false);
  assert.deepEqual(record.residualsM,[0,0]);
});
test('control residuals reveal scale mismatch without resizing the raster',()=>{
  const params=fixture();params.controls[1].northing+=.01;
  const result=placeSurveyPlan(params);
  assert.ok(Math.abs(result.record.residualsM[0]-.005)<1e-10);
  assert.equal(Math.hypot(...result.record.pixelToSite.slice(0,2)),.5);
  params.controls[1].northing+=.5;assert.throws(()=>placeSurveyPlan(params),/exceeds tolerance/);
});
test('vertical cuts, identical rows, short baselines and missing site coordinates fail',()=>{
  for(const mutate of [
    params=>params.placement.axis='x',params=>params.controls[1].row=3,
    params=>params.controls[1].xyz=[2,7,-3],params=>params.controls[1].northing=NaN,
    params=>params.worldFile='0\n',params=>params.gridName='',
  ]){
    const params=fixture();mutate(params);assert.throws(()=>placeSurveyPlan(params));
  }
});
