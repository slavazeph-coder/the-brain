/** Survey operations use ordered, right-handed Y-up points already expressed in metres. */
import {pointsSHA256} from './dimension-review.mjs';
import {sectionWallRuns, WALL_RUN_CRITERIA} from './survey-wall-runs.mjs';

import {axesFor, cellFor, gridFor} from './survey-grid.mjs';
export {projectSurveyPoint} from './survey-grid.mjs';

const sectionSurveys = new WeakMap();

const SHA = /^[a-f0-9]{64}$/;
function finite(value, min, max, label) {
  if (!Number.isFinite(value) || value < min || value > max) throw Error(`${label} must be between ${min} and ${max}.`);
  return value;
}
const delta = (a, b) => [a[0]-b[0], a[1]-b[1], a[2]-b[2]];
const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const cross = (a, b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
const unit = vector => vector.map(v => v / Math.hypot(...vector));

/** sourceIndices optionally maps prepared rows to their retained source-file vertex IDs. */
export async function prepareSurveyCloud(raw, {name = 'Metric point cloud', sourceSha256, sourceIndices} = {}) {
  if (typeof sourceSha256 !== 'string' || !SHA.test(sourceSha256) || typeof name !== 'string' || !name.trim() || name.length > 256) throw Error('Supply the source filename and SHA-256 hash.');
  if (raw?.units !== 'm' || raw.coordinateFrame !== 'right-handed-y-up' || !Array.isArray(raw.points) || raw.points.length > 100000) throw Error('Use an ordered metric XYZ/RGB cloud in the right-handed Y-up frame (up to 100,000 points).');
  const scale = raw.scale;
  if (!['user-measured', 'scan-file', 'authored-example'].includes(scale?.source) || !Number.isFinite(scale.metresPerUnit) || scale.metresPerUnit <= 0 || scale.verified !== false || (scale.source !== 'authored-example' && scale.selfReported !== true)) throw Error('The cloud must declare a measured scale, scan-file units or authored sample dimensions.');
  for (const value of [scale.distance, scale.spanUnits]) if (value != null && (!Number.isFinite(value) || value <= 0)) throw Error('The scale reference must be positive and finite.');
  if (scale.distance != null && scale.spanUnits != null && Math.abs(scale.distance / scale.spanUnits / scale.metresPerUnit - 1) > 1e-5) throw Error('The scale metadata disagrees with the calibration span.');
  if (sourceIndices != null && (!(Array.isArray(sourceIndices) || sourceIndices instanceof Uint32Array) || sourceIndices.length !== raw.points.length)) throw Error('Original vertex IDs must match all retained rows.');
  // Copy before the asynchronous hash so that later edits cannot inherit the previous source binding.
  const points = Object.freeze(raw.points.map(row => {
    if (!Array.isArray(row) || row.length !== 6) throw Error('Each point needs six XYZ and RGB values.');
    return Object.freeze(row.slice());
  }));
  const indices = Object.freeze(points.map((_, i) => {
    if (sourceIndices == null) return i;
    const id = sourceIndices[i];
    if (!Number.isSafeInteger(id) || id < 0 || id > 0xffffffff || (i && id <= sourceIndices[i-1])) throw Error('Original vertex IDs must be unique and ascending.');
    return id;
  }));
  const fromSource = raw.fromSource;
  if (fromSource != null && (!Array.isArray(fromSource) || fromSource.length !== 3 || fromSource.some(row => !Array.isArray(row) || row.length !== 4 || row.some(x => !Number.isFinite(x))))) throw Error('Invalid source-to-cloud transform.');
  if (raw.sourceFrame != null && (typeof raw.sourceFrame !== 'string' || raw.sourceFrame.length > 1024)) throw Error('Source frame must be a string of at most 1,024 characters.');
  const sourceInfo = {name, sourceSha256, scaleSource: scale.source, metresPerSourceUnit: scale.metresPerUnit,
    calibrationDistanceM: scale.distance ?? null, calibrationSpanUnits: scale.spanUnits ?? null,
    coordinateFrame: 'right-handed-y-up', units: 'm', metricVerified: false,
    sourceFrame: raw.sourceFrame ?? null,
    fromSource: fromSource ? Object.freeze(fromSource.map(row => Object.freeze(row.slice()))) : null,
    pointCount: points.length};
  const idBytes = new DataView(new ArrayBuffer(indices.length*4));
  indices.forEach((id, i) => idBytes.setUint32(i*4,id,true));
  const [pointsSha256, idDigest] = await Promise.all([pointsSHA256({points, units:'m', coordinateFrame:'right-handed-y-up'}, {maxPoints:100000}), crypto.subtle.digest('SHA-256', idBytes)]);
  const sourceIndicesSha256 = Array.from(new Uint8Array(idDigest), b => b.toString(16).padStart(2,'0')).join('');
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const point of points) for (let axis = 0; axis < 3; axis++) {
    min[axis] = Math.min(min[axis], point[axis]); max[axis] = Math.max(max[axis], point[axis]);
  }
  return Object.freeze({points, sourceIndices: indices, source: Object.freeze({...sourceInfo, pointsSha256, sourceIndicesSha256}),
    bounds: Object.freeze({min: Object.freeze(min), max: Object.freeze(max)})});
}

function polygonMeasure(points, tolerance) {
  finite(tolerance, 0, 1, 'Plane tolerance (m)');
  const local = points.map(point => delta(point, points[0]));
  const radius = Math.max(...local.map(p => Math.hypot(...p)));
  const eps = Math.max(1e-10, radius * Number.EPSILON * 128);
  const areaEps = eps * Math.max(radius, eps);
  const centroid = [0,1,2].map(k => local.reduce((sum,p) => sum + p[k], 0) / local.length);
  const normalSum = [0,0,0];
  let perimeterM = 0;
  for (let i = 0; i < local.length; i++) {
    const a = local[i], b = local[(i+1)%local.length];
    for (let j = 0; j < i; j++) if (Math.hypot(...delta(a,local[j])) <= eps) throw Error('Polygon vertices must occupy distinct positions.');
    const term = cross(a,b);
    for (let k = 0; k < 3; k++) normalSum[k] += term[k];
    perimeterM += Math.hypot(...delta(b,a));
  }
  const twiceArea = Math.hypot(...normalSum);
  if (twiceArea <= areaEps) throw Error('The polygon is degenerate or self-intersecting.');
  const normal = unit(normalSum);
  const maxPlaneDeviationM = Math.max(...local.map(p => Math.abs(dot(delta(p,centroid),normal))));
  if (maxPlaneDeviationM > tolerance + eps) throw Error('The selected points exceed the plane tolerance.');
  const helper = Math.abs(normal[0]) < .8 ? [1,0,0] : [0,1,0];
  const u = unit(cross(helper,normal)), v = cross(normal,u);
  const projected = local.map(p => [dot(p,u),dot(p,v)]);
  const orient = (a,b,c) => (b[0]-a[0])*(c[1]-a[1]) - (b[1]-a[1])*(c[0]-a[0]);
  const side = n => n < -areaEps ? -1 : n > areaEps ? 1 : 0;
  const contains = (a,b,p) => [0,1].every(k => p[k] >= Math.min(a[k],b[k])-eps && p[k] <= Math.max(a[k],b[k])+eps);
  for (let i = 0; i < projected.length; i++) {
    const a = projected[i], b = projected[(i+1)%projected.length], prev = projected[(i+projected.length-1)%projected.length];
    if (Math.hypot(a[0]-b[0],a[1]-b[1]) <= eps || (side(orient(prev,a,b)) === 0 && (contains(prev,a,b) || contains(a,b,prev)))) throw Error('The polygon has an overlapping or collapsed edge.');
    for (let j = i+2; j < projected.length; j++) {
      if (i === 0 && j === projected.length-1) continue;
      const c = projected[j], d = projected[(j+1)%projected.length];
      const abC = side(orient(a,b,c)), abD = side(orient(a,b,d)), cdA = side(orient(c,d,a)), cdB = side(orient(c,d,b));
      if ((abC*abD<0 && cdA*cdB<0) || (!abC && contains(a,b,c)) || (!abD && contains(a,b,d)) || (!cdA && contains(c,d,a)) || (!cdB && contains(c,d,b))) throw Error('Polygon edges intersect. Pick the perimeter in order.');
    }
  }
  return {areaM2:twiceArea/2, perimeterM, normal, planarityToleranceM:tolerance, maxPlaneDeviationM};
}

export function measureSurvey(survey, {kind, indices, planarityToleranceM = .01}) {
  if (!['distance','area'].includes(kind) || !Array.isArray(indices) || (kind==='distance' ? indices.length!==2 : indices.length<3 || indices.length>128)) throw Error('Pick two points for distance or 3–128 perimeter points for area.');
  if (new Set(indices).size !== indices.length || indices.some(i => !Number.isSafeInteger(i) || i<0 || i>=survey.points.length)) throw Error('Pick distinct, valid source rows.');
  const points = indices.map(i => survey.points[i].slice(0,3));
  const result = {kind, indices:indices.slice(), sourceIndices:indices.map(i=>survey.sourceIndices[i]), points, source:survey.source};
  if (kind === 'area') return {...result, ...polygonMeasure(points,planarityToleranceM)};
  const distanceM = Math.hypot(...delta(points[1],points[0]));
  if (!distanceM) throw Error('The two points coincide.');
  return {...result,distanceM};
}

export function surveySection(survey, {axis='y',offsetM=0,thicknessM=.1,resolutionM=.05} = {}) {
  const a = axesFor(axis);
  finite(offsetM,-1e7,1e7,'Slice position (m)'); finite(thicknessM,.0001,1e5,'Slice thickness (m)');
  const grid = gridFor(survey,axis,resolutionM), n = grid.width*grid.height;
  const counts = new Uint32Array(n), sums = new Float64Array(n*3);
  const pointIndices = [], sampleUVW = [];
  for (let i=0;i<survey.points.length;i++) {
    const point = survey.points[i], depth = point[a.normal]-offsetM;
    if (Math.abs(depth)>thicknessM/2) continue;
    const {u,v,cell} = cellFor(point,grid);
    counts[cell]++;
    for(let k=0;k<3;k++) sums[3*cell+k] += point[3+k];
    pointIndices.push(i); sampleUVW.push(u,v,depth);
  }
  const colors = new Uint8ClampedArray(n*3);
  for(let cell=0;cell<n;cell++) if(counts[cell]) for(let k=0;k<3;k++) colors[3*cell+k]=Math.round(sums[3*cell+k]/counts[cell]);
  const section = {...grid,offsetM,thicknessM,counts,colors,pointIndices,sampleUVW:new Float64Array(sampleUVW)};
  section.wallCriteria = WALL_RUN_CRITERIA;
  section.wallCandidates = sectionWallRuns(survey,section);
  sectionSurveys.set(section,survey);
  return section;
}

export function surveyFloorSupport(survey, {floorYM=0,bandM=.10,resolutionM=.2}={}) {
  finite(floorYM,-1e7,1e7,'Floor elevation (m)'); finite(bandM,.0001,100,'Full floor band (m)');
  const grid=gridFor(survey,'y',resolutionM), n=grid.width*grid.height;
  const counts=new Uint32Array(n), totalCounts=new Uint32Array(n), representatives = new Map();
  for(const point of survey.points){
    const {cell,subX,subY}=cellFor(point,grid);
    totalCounts[cell]++;
    if(Math.abs(point[1]-floorYM)<=bandM/2){
      counts[cell]++;
      const quadrant = (subX >= .5 ? 1 : 0)+(subY >= .5 ? 2 : 0);
      let samples = representatives.get(cell);
      if (!samples) { samples = []; representatives.set(cell,samples); }
      const radius = (subX-.5)**2 + (subY-.5)**2, old = samples[quadrant];
      if (!old || radius > old.radius || (radius === old.radius && (subX < old.x || (subX === old.x && subY < old.y)))) {
        samples[quadrant] = {x:subX,y:subY,radius};
      }
    }
  }
  const cells=new Uint8Array(n), summary={totalCells:n,unseen:0,limited:0,supported:0,outsideBand:0};
  const labels=['unseen','limited','supported','outsideBand'];
  for(let cell=0;cell<n;cell++){
    // Three occupied quadrants must also span at least 5% of the cell area.
    // Repeated returns and lines of wall points can never establish planar support.
    const samples = representatives.get(cell)?.filter(Boolean);
    let spread = false;
    if (samples && samples.length >= 3) {
      for (let i=0;i<samples.length-2;i++) for (let j=i+1;j<samples.length-1;j++) for (let k=j+1;k<samples.length;k++) {
        const [a,b,c] = [samples[i],samples[j],samples[k]];
        if (Math.abs((b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x)) >= .1) spread=true;
      }
    }
    const code=spread ? 2 : counts[cell] ? 1 : totalCounts[cell] ? 3 : 0;
    cells[cell]=code; summary[labels[code]]++;
  }
  return {...grid,floorYM,bandM,counts,totalCounts,cells,summary,criteria:{minQuadrants:3,minTriangleAreaFraction:.05,bandConvention:'full-width'}};
}

/** Recompute handoffs from the retained survey, including the original vertex IDs. */
export function sectionMeasurement(section, measurement) {
  const survey=sectionSurveys.get(section);
  if (!survey || ['pointsSha256','sourceSha256','sourceIndicesSha256'].some(key=>measurement?.source?.[key]!==survey.source[key])) throw Error('Measurements and section must use the same source and ordered points.');
  const fresh=measureSurvey(survey,{kind:measurement.kind,indices:measurement.indices,planarityToleranceM:measurement.planarityToleranceM});
  if (JSON.stringify(measurement.points)!==JSON.stringify(fresh.points) || JSON.stringify(measurement.sourceIndices)!==JSON.stringify(fresh.sourceIndices)) throw Error('Measurement coordinates or source vertex IDs changed.');
  return fresh;
}
