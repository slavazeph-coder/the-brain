import {parsePLY, MAX_FILE_BYTES, STRIDE} from './visual-geometry.mjs';
import {bimHash, bimPlyFloat32Spacing, BIM_MAX_FLOAT32_SPACING_METRES} from './bim-workbench.mjs';
import {prepareSurveyCloud, measureSurvey, surveySection, surveyFloorSupport} from './survey-geometry.mjs';
import {surveySectionDXF, surveySectionRaster} from './survey-export.mjs';

let current, section, sectionId;

async function openSource({file, up, metresPerUnit, binding}) {
  if (!file?.size || file.size > MAX_FILE_BYTES) throw Error('Choose a cloud of up to 64 MiB.');
  const bytes = await file.arrayBuffer();
  const sourceSha256 = await bimHash(bytes);
  if (binding) {
    if (sourceSha256 !== binding.sha256) throw Error('The file changed after the worker produced its manifest.');
    if (binding.kind==='semantic-room') {
      if (file.name !== 'arena-cloud.json' || !/^[a-f0-9]{64}$/.test(binding.semanticSha256)) throw Error('Expected the registered metric handoff and its semantic receipt.');
    } else if (file.name !== 'observed-points.ply' || up !== 'y' || metresPerUnit !== 1) throw Error('The registered fusion result declares metres and a Y-up frame.');
  }
  let cloud, sourceIndices, preparation;
  if (/\.json$/i.test(file.name)) {
    if (file.size > 24 * 1024 ** 2) throw Error('Metric cloud JSON is limited to 24 MiB.');
    cloud = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
    preparation = {method:'source-json-ordered-rows'};
  } else if (/\.ply$/i.test(file.name)) {
    if (!['y','z'].includes(up) || !Number.isFinite(metresPerUnit) || metresPerUnit <= 0) throw Error('Declare PLY units and up axis.');
    const parsed = parsePLY(bytes,{maxPoints:100000});
    if (parsed.kind !== 'point-cloud') throw Error('Choose an XYZ point cloud for measurement. Gaussian appearance is reviewed in the asset viewer.');
    const float32SpacingMetres=bimPlyFloat32Spacing(parsed.points,metresPerUnit);
    if (float32SpacingMetres > BIM_MAX_FLOAT32_SPACING_METRES * (1+1e-12)) throw Error('PLY coordinates exceed the browser’s 1 mm numeric spacing limit. Rebase the scan or use double-precision local metric JSON.');
    sourceIndices = parsed.sourceIndices;
    const points = Array.from(sourceIndices, (_, index) => {
      const i = index * STRIDE, p = parsed.points;
      const xyz = up === 'y' ? [p[i],p[i+1],p[i+2]] : [p[i],p[i+2],-p[i+1]];
      return [...xyz.map(value => value * metresPerUnit), ...[6,7,8].map(j => Math.round(p[i+j]*255))];
    });
    preparation = {method:'source-index-sampling-and-axis-conversion', inputUpAxis:up, declaredMetresPerUnit:metresPerUnit,
      originalRows:parsed.total, retainedRows:points.length, parserSampleStep:parsed.parserMetadata.sampleStep, skipped:parsed.skipped, float32SpacingMetres};
    cloud = {version:1, kind:'survey-scan-point-cloud', units:'m', coordinateFrame:'right-handed-y-up', sourceFrame:`source-ply-${up}-up`,
      fromSource: up === 'y' ? [[metresPerUnit,0,0,0],[0,metresPerUnit,0,0],[0,0,metresPerUnit,0]] : [[metresPerUnit,0,0,0],[0,0,metresPerUnit,0],[0,-metresPerUnit,0,0]],
      source:file.name, points, scale:{source:'scan-file', metresPerUnit, selfReported:true, verified:false}, provenance:preparation};
  } else throw Error('Choose a metric cloud JSON or XYZ PLY file.');
  if (cloud?.denoise || cloud?.kind === 'survey-denoised-preview') throw Error('Use the original cloud for survey measurements and sections.');
  const survey = await prepareSurveyCloud(cloud,{name:file.name,sourceSha256,sourceIndices});
  if (!binding || binding.kind==='semantic-room') return {survey,cloud,preparation};
  const source = Object.freeze({...survey.source, depthBasis:binding.depthBasis, scaleBasis:binding.scaleBasis,
    jobId:binding.jobId, qualitySha256:binding.qualitySha256, metricVerified:false});
  return {survey:Object.freeze({...survey,source}),cloud,preparation:{...preparation,declaredBy:'registered-fusion-receipt'}};
}

self.onmessage = async ({data}) => {
  const {id,action} = data;
  try {
    if (action === 'load') {
      const {survey,cloud,preparation} = await openSource(data);
      current = survey;
      const indices = Uint32Array.from(survey.sourceIndices);
      self.postMessage({id,action,cloud,source:survey.source,bounds:survey.bounds,preparation,sourceIndices:indices},[indices.buffer]);
    } else if (action === 'measure') {
      self.postMessage({id,action,measurement:measureSurvey(current, data.parameters)});
    } else if (action === 'section') {
      section = surveySection(current,data.parameters);
      sectionId = id;
      const {rgba,width,height,placement,worldFile} = surveySectionRaster(section);
      self.postMessage({id,action,rgba,width,height,placement,worldFile,pointCount:section.pointIndices.length,wallCandidates:section.wallCandidates,wallCriteria:section.wallCriteria},[rgba.buffer]);
    } else if (action === 'support') {
      const result = surveyFloorSupport(current,data.parameters);
      const {width,height,summary,cells,originUV,resolutionM,criteria} = result;
      self.postMessage({id,action,width,height,summary,cells,originUV,resolutionM,criteria},[cells.buffer]);
    } else if (action === 'dxf') {
      if (!section || data.sectionId !== sectionId) throw Error('Build the current section before exporting it.');
      const dxf = surveySectionDXF(section,data.measurements);
      self.postMessage({id,action,dxf});
    } else throw Error('Unknown survey operation.');
  } catch (error) { self.postMessage({id,action,error:error.message || 'The survey operation failed.'}); }
};
