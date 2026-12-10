import {test} from 'node:test';
import assert from 'node:assert/strict';
import {pointsSHA256} from '../../brainsnn-r3f-app/public/world/dimension-review.mjs';
import {measureSurvey, prepareSurveyCloud, projectSurveyPoint, surveyFloorSupport, surveySection} from '../../brainsnn-r3f-app/public/world/survey-geometry.mjs';
import {surveySectionDXF, surveySectionRaster} from '../../brainsnn-r3f-app/public/world/survey-export.mjs';

const digest='1'.repeat(64);
const approx=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,`${a} != ${b}`);
function rawCloud(xyz) {
  return {units:'m',coordinateFrame:'right-handed-y-up',scale:{source:'user-measured',metresPerUnit:2,distance:4,spanUnits:2,selfReported:true,verified:false},points:xyz.map(p=>p.length===3 ? [...p,64,128,192] : p)};
}
const prepare=(points, options={})=>prepareSurveyCloud(rawCloud(points),{sourceSha256:digest,...options});
const points=[[300000,1,-280000],[300003,1,-280000],[300003,4,-279996],[300000,4,-279996]];

test('preserves a complete declared source frame for inspection binding and bounds its size',async()=>{
  const sourceFrame='registered-source-frame-'.repeat(12);
  const raw={...rawCloud(points),sourceFrame};
  const survey=await prepareSurveyCloud(raw,{sourceSha256:digest});
  assert.equal(survey.source.sourceFrame,sourceFrame);
  await assert.rejects(prepareSurveyCloud({...raw,sourceFrame:'x'.repeat(1025)},{sourceSha256:digest}),/Source frame/);
  await assert.rejects(prepareSurveyCloud({...raw,sourceFrame:{id:'invalid'}},{sourceSha256:digest}),/Source frame/);
});

test('measures tilted polygons in their own plane at survey offsets and preserves source vertex identity',async()=>{
  const s=await prepare(points,{sourceIndices:Uint32Array.from([10,30,42,81])});
  const area=measureSurvey(s,{kind:'area',indices:[0,1,2,3]});
  approx(area.areaM2,15);approx(area.perimeterM,16);approx(area.maxPlaneDeviationM,0);
  approx(measureSurvey(s,{kind:'distance',indices:[0,2]}).distanceM,Math.sqrt(34));
  approx(measureSurvey(s,{kind:'area',indices:[3,2,1,0]}).areaM2,15);
  assert.deepEqual(area.sourceIndices,[10,30,42,81]);
  assert.equal(s.source.pointsSha256,await pointsSHA256(rawCloud(points)));
  assert.equal(area.source.metresPerSourceUnit,2);assert.equal(area.source.metricVerified,false);
  // Rows are already in metres. The 2x scale provenance must not be applied a second time.
  assert.deepEqual(area.points[1],points[1]);
});

test('rejects degenerate, intersecting, overlapping, nonplanar and stale source evidence',async()=>{
  const s=await prepare([[0,0,0],[2,0,0],[2,0,2],[0,0,2],[0,.4,2],[1,0,0],[1,0,3]]);
  const area=indices=>measureSurvey(s,{kind:'area',indices});
  assert.throws(()=>area([0,1,0]),/distinct/);
  assert.throws(()=>area([0,1,5]),/degenerate/);
  assert.throws(()=>area([0,2,1,3]),/degenerate|intersect/);
  assert.throws(()=>area([0,2,1,6]),/intersect/);
  assert.throws(()=>area([0,1,5,3]),/overlapping|intersect/);
  assert.throws(()=>area([0,1,2,4]),/plane tolerance/);
  const ok=area([0,1,2,3]), section=surveySection(s,{resolutionM:.25});
  const other=await prepare(s.points,{sourceSha256:'2'.repeat(64)});
  assert.throws(()=>surveySectionDXF(surveySection(other),[ok]),/same source/);
  assert.throws(()=>surveySectionDXF(section,[{...ok,points:[...ok.points.slice(0,3),[5,5,5]]}]),/coordinates/);
  assert.throws(()=>measureSurvey(s,{kind:'distance',indices:[0,9]}),/valid source/);
});

test('sections average observed colours in metric cells, preserve gaps and place raster centres in CAD coordinates',async()=>{
  const s=await prepare([[2,1,-5,10,20,30],[2.01,1.01,-5.02,20,30,40],[2.5,2,-6],[3,1,-6]]);
  const slice=surveySection(s,{axis:'y',offsetM:1,thicknessM:.1,resolutionM:.25});
  assert.deepEqual(slice.pointIndices,[0,1,3]);assert.deepEqual(slice.originUV,[2,5]);
  assert.deepEqual(projectSurveyPoint([2,3,5],'z'),[2,3]);assert.deepEqual(projectSurveyPoint([2,3,5],'x'),[-5,3]);
  assert.equal(surveySection(s,{axis:'x',offsetM:2,thicknessM:.001,resolutionM:.25}).pointIndices.length,1);
  const raster=surveySectionRaster(slice), at=(row,col)=>(row*raster.width+col)*4;
  assert.deepEqual([...raster.rgba.slice(at(4,0),at(4,0)+4)],[15,25,35,255]);
  assert.equal(raster.rgba[at(1,3)+3],0);
  assert.deepEqual(raster.worldFile.trim().split('\n').map(Number),[.25,0,0,-.25,2.125,6.125]);
  assert.deepEqual(raster.placement.insertionUV,[2,5]);approx(raster.placement.widthM,1.25);
  const dxf=surveySectionDXF(slice,[measureSurvey(s,{kind:'distance',indices:[0,2]})]);
  assert.match(dxf,/\$INSUNITS\n70\n6/);
  assert.match(dxf,/8\nPICKED_LENGTH\n100\nAcDbLine\n10\n2\n20\n5\n30\n0\n11\n2.5\n21\n6\n31\n1/);
  assert.match(dxf,/8\nSECTION_COVERAGE\n100\nAcDbLine/);
  const empty=surveySection(s,{axis:'z',offsetM:200,thicknessM:.05,resolutionM:.1});
  assert.equal(empty.pointIndices.length,0);assert.ok(surveySectionRaster(empty).rgba.every(x=>x===0));
});

test('floor support requires spatially separated noncollinear in-band observations and distinguishes unknown cells',async()=>{
  const s=await prepare([[0,0,0],[.1,.005,-.1],[.8,0,-.1],[.1,.02,-.8],
    [1.1,.01,-.1],[1.1,.01,-.1],[1.1,.01,-.1], [2.2,1.2,-.2], [3.1,.6,-1.8]]);
  const o=surveyFloorSupport(s,{floorYM:0,bandM:.1,resolutionM:1});
  const cell=(x,y)=>(o.height-1-y)*o.width+x;
  assert.equal(o.cells[cell(0,0)],2);assert.equal(o.cells[cell(1,0)],1);assert.equal(o.cells[cell(2,0)],3);
  assert.equal(o.cells[cell(0,1)],0);assert.equal(o.summary.supported,1);assert.equal(o.totalCounts[cell(1,0)],3);
  assert.deepEqual(o.criteria,{minQuadrants:3,minTriangleAreaFraction:.05,bandConvention:'full-width'});
  const straight=await prepare([[0,0,0],[.1,0,-.25],[.4,0,-.5],[.7,0,-.75],[1,0,-1]]);
  // The isolated sample at the origin could add a genuine off-line support, so test the cell to its right independently.
  const lineOnly=await prepare([[0,2,0],...straight.points.slice(1).map(p=>[p[0]+1.1,0,p[2]])]);
  const r=surveyFloorSupport(lineOnly,{floorYM:0,bandM:.1,resolutionM:1});
  assert.equal(r.summary.supported,0);
});

test('plan wall runs retain real multi-height evidence, handle oblique lines, split at a gap and reject flat rows',async()=>{
  const xyz=[];
  for(let k=0;k<18;k++) if(k!==8&&k!==9) for(const y of [0,.5,1]) xyz.push([.02+k*.12,y,-.02]);
  // A diagonal solid face separate from the doorway, plus a floor-only edge.
  for(let k=0;k<13;k++) for(const y of [0,.5,1]) xyz.push([.02+k*.12,y,-1.2-k*.12]);
  for(let k=0;k<16;k++) xyz.push([.02+k*.12,.5,-4]);
  const s=await prepare(xyz), sec=surveySection(s,{axis:'y',offsetM:.5,thicknessM:.04,resolutionM:.12});
  const flat=sec.wallCandidates.filter(w=>Math.max(Math.abs(w.startUV[1]),Math.abs(w.endUV[1]))<.12);
  assert.equal(flat.length,2);
  assert.ok(flat.every(w=>!(Math.min(w.startUV[0],w.endUV[0])<.86 && Math.max(w.startUV[0],w.endUV[0])>1.18)));
  assert.ok(sec.wallCandidates.some(w=>Math.abs(w.startUV[1]-w.endUV[1])>.6));
  assert.ok(sec.wallCandidates.every(w=>Math.max(w.startUV[1],w.endUV[1])<3.95 && w.supportCells>=4 && w.pointIndices.length>=12));
  assert.match(surveySectionDXF(sec),/8\nWALL_CANDIDATES\n100\nAcDbLine/);
  assert.equal(surveySection(s,{axis:'x',offsetM:.02,thicknessM:.04,resolutionM:.12}).wallCandidates.length,0);
});

test('source validation rejects estimated scale, unbounded grids and mismatched row provenance',async()=>{
  const raw=rawCloud([[0,0,0],[300,2,300]]);
  await assert.rejects(prepareSurveyCloud({...raw,scale:{...raw.scale,source:'model-estimate'}},{sourceSha256:digest}),/scale/);
  await assert.rejects(prepareSurveyCloud({...raw,coordinateFrame:'z-up'},{sourceSha256:digest}),/Y-up/);
  await assert.rejects(prepare(raw.points,{sourceIndices:[2,2]}),/ascending/);
  await assert.rejects(prepare(raw.points,{sourceSha256:'f'}),/SHA-256/);
  await assert.rejects(prepare([[0,NaN,0]]),/finite/);
  const s=await prepare(raw.points);
  assert.throws(()=>surveySection(s,{resolutionM:.01}),/raster budget/);
  assert.throws(()=>surveySection(s,{thicknessM:-1}),/thickness/);
  assert.throws(()=>surveySection(s,{axis:'east'}),/section/);
  assert.throws(()=>surveyFloorSupport(s,{bandM:Infinity}),/floor band/);
});
