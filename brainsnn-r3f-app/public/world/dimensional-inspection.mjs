/** Source-bound preparation and review for the native dimensional-inspection CLI.
 * No browser point sample is fitted or promoted to full-resolution evidence here. */
export const INSPECTION_SCHEMAS = Object.freeze({manifest:'brainsnn.dimensional-inspection-manifest.v1',report:'brainsnn.dimensional-inspection.v1',review:'brainsnn.dimensional-inspection-review.v1',comparison:'brainsnn.dimensional-inspection-comparison.v1',advisory:'brainsnn.dimensional-inspection-advisory.v1'});
export const INSPECTION_ENGINE = 'brainsnn-dimensional-inspection-1';
export const INSPECTION_LIMITS = Object.freeze({features:32,measurements:64,previewPoints:64,featurePoints:100000,totalPoints:250000,rangesPerFeature:100000,totalRanges:250000,reportBytes:16*1024**2});
const SHA = /^[a-f0-9]{64}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const kinds = ['plane','circle','cylinder'];
const measurementKinds = ['diameter','center-distance','axis-angle','plane-separation'];
const MIN_POINTS = {plane:12,circle:16,cylinder:32};
const own = (value,key) => Object.prototype.hasOwnProperty.call(value,key);
const clone = value => JSON.parse(JSON.stringify(value));
const diff = (a,b) => a.map((value,i)=>value-b[i]);
const dot = (a,b) => a.reduce((sum,value,i)=>sum+value*b[i],0);
const norm = a => Math.hypot(...a);
const cross = (a,b) => [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const validatedReports=new WeakSet(),validatedComparisons=new WeakSet();

function fail(message) { throw Error(message); }
function finite(value,label,min=-1e12,max=1e12) {
  if (typeof value!=='number' || !Number.isFinite(value) || value<min || value>max) fail(`${label} must be a finite number between ${min} and ${max}.`);
  return value;
}
function integer(value,label,min=0,max=Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value<min || value>max) fail(`${label} must be a whole number between ${min} and ${max}.`);
  return value;
}
function label(value,name,max=256) {
  if (typeof value!=='string' || !value.trim() || value.length>max || /[\u0000-\u001f]/.test(value)) fail(`${name} is missing or too long.`);
  return value;
}
function identity(value,name) { if (typeof value!=='string' || !ID.test(value)) fail(`${name} needs 1–64 letters, numbers, dots, underscores or hyphens.`); return value; }
function sha(value,name) { if (typeof value!=='string' || !SHA.test(value)) fail(`${name} must be a lowercase SHA-256 fingerprint.`); return value; }
function vector(value,name) { if (!Array.isArray(value) || value.length!==3) fail(`${name} needs three coordinates.`); value.forEach((v,i)=>finite(v,`${name} ${'XYZ'[i]}`)); return value; }
function near(a,b,labelText,absolute=1e-9) {
  if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a-b)>Math.max(absolute,Math.abs(a)*Number.EPSILON*128,Math.abs(b)*Number.EPSILON*128)) fail(`${labelText} disagrees with the computed arithmetic.`);
}
function equal(a,b,name) { if (canonicalInspectionJSON(a)!==canonicalInspectionJSON(b)) fail(`${name} differs from the frozen inspection job.`); }
function deepFreeze(value) { if(value && typeof value==='object') {for(const child of Object.values(value)) deepFreeze(child);Object.freeze(value);} return value; }

/** Limit untrusted imported JSON before traversing or hashing it. */
export function checkInspectionJSON(value) {
  let nodes=0;
  function visit(item,depth) {
    if (++nodes>1800000 || depth>18) fail('The inspection JSON is too large or deeply nested.');
    if (item===null || typeof item==='boolean') return;
    if (typeof item==='number') {if(!Number.isFinite(item)) fail('Inspection JSON contains a non-finite number.');return;}
    if (typeof item==='string') {if(item.length>8192) fail('Inspection JSON contains an oversized string.');return;}
    if (Array.isArray(item)) {if(item.length>250000) fail('Inspection JSON contains an oversized array.');for(const child of item) visit(child,depth+1);return;}
    if (!item || typeof item!=='object' || ![Object.prototype,null].includes(Object.getPrototypeOf(item))) fail('Inspection JSON must contain only ordinary JSON values.');
    const entries=Object.entries(item);
    if (entries.length>100) fail('Inspection JSON contains too many object fields.');
    for(const [key,child] of entries) {
      if (key.length>128 || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(key) || ['__proto__','prototype','constructor'].includes(key)) fail('Inspection JSON contains a reserved or non-schema field.');
      if ((key==='physicalValidated' || key==='certified') && child!==false) fail('Inspection reports cannot claim physical validation or certification.');
      visit(child,depth+1);
    }
  }
  visit(value,0);return value;
}

/** Match the native reader's duplicate-key rejection before ordinary JSON parse
 * can discard an earlier source identity, tolerance or decision. */
export function parseInspectionJSON(text) {
  if(typeof text!=='string' || text.length>INSPECTION_LIMITS.reportBytes || new TextEncoder().encode(text).length>INSPECTION_LIMITS.reportBytes) fail('Choose an inspection JSON file of up to 16 MiB.');
  const value=JSON.parse(text);let index=0;
  const whitespace=()=>{while(/\s/.test(text[index]??'') && index<text.length) index++;};
  function stringToken() {
    const start=index++;
    while(index<text.length) {const char=text[index++];if(char==='\\') index++;else if(char==='"') return JSON.parse(text.slice(start,index));}
    fail('Incomplete JSON string.');
  }
  function visit(depth) {
    if(depth>18) fail('The inspection JSON is too deeply nested.');whitespace();
    if(text[index]==='"') {stringToken();return;}
    if(text[index]==='{') {
      index++;whitespace();const names=new Set();if(text[index]==='}') {index++;return;}
      while(index<text.length) {
        whitespace();const name=stringToken();if(names.has(name)) fail(`Duplicate inspection JSON field: ${name}.`);names.add(name);whitespace();index++;visit(depth+1);whitespace();
        if(text[index++]==='}') return;
      }
    } else if(text[index]==='[') {
      index++;whitespace();if(text[index]===']') {index++;return;}
      while(index<text.length) {visit(depth+1);whitespace();if(text[index++]===']') return;}
    } else {while(index<text.length && !/[\s,\]}]/.test(text[index])) index++;}
  }
  visit(0);checkInspectionJSON(value);return value;
}

/** Shared with Python: finite numbers are encoded as big-endian IEEE754 for hashing only.
 * JSON export retains ordinary numbers. This avoids 1/1.0 and exponent-format drift. */
export function canonicalInspectionJSON(value) {
  function encode(item) {
    if (typeof item==='number') {
      if (!Number.isFinite(item)) fail('Cannot hash a non-finite inspection value.');
      const bytes=new Uint8Array(8);new DataView(bytes.buffer).setFloat64(0,Object.is(item,-0)?0:item,false);
      return `{"$f64":"${Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('')}"}`;
    }
    if (item===null || typeof item==='boolean' || typeof item==='string') return JSON.stringify(item);
    if (Array.isArray(item)) return `[${item.map(encode).join(',')}]`;
    if (item && typeof item==='object') return `{${Object.keys(item).sort().map(key=>`${JSON.stringify(key)}:${encode(item[key])}`).join(',')}}`;
    fail('Cannot hash a value outside JSON.');
  }
  return encode(value);
}
export async function inspectionHash(value) {
  checkInspectionJSON(value);
  return inspectionBytesHash(new TextEncoder().encode(canonicalInspectionJSON(value)));
}
export async function inspectionBytesHash(bytes) {
  const digest=await crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
}

/** PLY declarations describe a direct axis/scale conversion. JSON rows already use
 * the canonical frame: its historical fromSource is never applied a second time. */
export function inspectionSourceFromSurvey(context,path) {
  const source=context?.source, prep=context?.preparation;
  if(!source) fail('Open the original source cloud before preparing an inspection.');
  sha(source.sourceSha256,'Original-file fingerprint');
  if(source.units!=='m' || source.coordinateFrame!=='right-handed-y-up') fail('The Survey source must use metres in its declared right-handed Y-up frame.');
  const name=label(source.name,'Source filename');
  const ply=/\.ply$/i.test(name);
  if(!ply && !/\.json$/i.test(name)) fail('The Survey source must be the original PLY or metric JSON file.');
  if(ply && (!['y','z'].includes(prep?.inputUpAxis) || !Number.isFinite(prep?.declaredMetresPerUnit) || prep.declaredMetresPerUnit<=0)) fail('The original PLY axis and unit declaration is missing.');
  return {path:label(path || name,'Original source path',2048),sha256:source.sourceSha256,units:'m',coordinateFrame:source.coordinateFrame,registered:true,
    inputUpAxis:ply?prep.inputUpAxis:'y',metresPerUnit:ply?prep.declaredMetresPerUnit:1};
}

export function boundsFromInspectionPicks(points,indices,paddingMetres=0) {
  if(!Array.isArray(points) || !Array.isArray(indices) || indices.length<2 || indices.length>128 || new Set(indices).size!==indices.length) fail('Choose 2–128 different original preview rows to bound a region.');
  finite(paddingMetres,'Region padding (m)',0,1e6);
  const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
  for(const row of indices) {
    integer(row,'Selected row',0,points.length-1);
    const xyz=points[row]?.slice(0,3);vector(xyz,'Picked coordinate');
    xyz.forEach((value,axis)=>{min[axis]=Math.min(min[axis],value-paddingMetres);max[axis]=Math.max(max[axis],value+paddingMetres);});
  }
  if(min.some((value,i)=>value>=max[i])) fail('The region needs positive width on every axis. Add padding for planar picks.');
  return {min,max};
}

export function validateInspectionManifest(input) {
  checkInspectionJSON(input);
  if(input?.schema!==INSPECTION_SCHEMAS.manifest) fail('Choose a dimensional inspection manifest v1.');
  const m=clone(input),source=m.source;
  label(source?.path,'Original source path',2048);sha(source?.sha256,'Original-file fingerprint');
  if(source.units!=='m' || source.coordinateFrame!=='right-handed-y-up' || source.registered!==true || !['y','z'].includes(source.inputUpAxis)) fail('The source must declare registered canonical metre/Y-up coordinates and its original input axis.');
  finite(source.metresPerUnit,'Declared metres per source unit',1e-12,1e6);
  const ref=m.reference;
  label(ref?.id,'Reference identity',128);label(ref?.revision,'Reference revision',128);sha(ref?.sha256,'Frozen reference fingerprint');
  if(ref.sha256===source.sha256) fail('The frozen reference must have an identity distinct from the measured source scan.');
  if(ref.frozen!==true) fail('Freeze the supplied reference before creating an inspection job.');
  if(ref.path!=null) label(ref.path,'Reference path',2048);
  if(!Array.isArray(m.features) || m.features.length<1 || m.features.length>INSPECTION_LIMITS.features) fail('Define 1–32 named feature regions.');
  if(!Array.isArray(m.measurements) || m.measurements.length<1 || m.measurements.length>INSPECTION_LIMITS.measurements) fail('Define 1–64 dimensions to inspect.');
  const ids=new Map();
  for(const f of m.features) {
    identity(f?.id,'Feature name');if(ids.has(f.id)) fail('Feature names must be unique.');
    if(!kinds.includes(f.kind)) fail('Choose a plane, circle or cylinder feature.');
    vector(f.roi?.min,'Region minimum');vector(f.roi?.max,'Region maximum');
    if(f.roi.min.some((value,i)=>value>f.roi.max[i])) fail('Each region maximum must be at least its minimum on every axis.');
    const s=f.settings;
    finite(s?.maxRmsResidualMetres,'Maximum RMS residual (m)',0,1e6);
    finite(s?.maxP95ResidualMetres,'Maximum P95 residual (m)',0,1e6);
    if(s.minSpanMetres!=null) finite(s.minSpanMetres,'Minimum feature span (m)',1e-12,1e6);
    if(s.minCoverageDegrees!=null) finite(s.minCoverageDegrees,'Minimum angular coverage (degrees)',180,360);
    if(s.minAxialSpanMetres!=null) finite(s.minAxialSpanMetres,'Minimum cylinder axial span (m)',1e-12,1e6);
    ids.set(f.id,f);
  }
  const measurementIds=new Set();
  for(const measurement of m.measurements) {
    identity(measurement?.id,'Dimension name');if(measurementIds.has(measurement.id)) fail('Dimension names must be unique.');measurementIds.add(measurement.id);
    if(!measurementKinds.includes(measurement.kind)) fail('Choose a supported dimension kind.');
    const count=measurement.kind==='diameter'?1:2;
    if(!Array.isArray(measurement.features) || measurement.features.length!==count || new Set(measurement.features).size!==count || measurement.features.some(id=>!ids.has(id))) fail('Each dimension must reference the required distinct named features.');
    const selected=measurement.features.map(id=>ids.get(id));
    if(measurement.kind==='diameter' && !['circle','cylinder'].includes(selected[0].kind)) fail('Diameter requires a circle or cylinder.');
    if(measurement.kind==='center-distance' && selected.some(f=>f.kind!=='circle')) fail('Center distance requires two circles; a cylinder midpoint depends on sampled axial coverage.');
    if(measurement.kind==='plane-separation' && selected.some(f=>f.kind!=='plane')) fail('Plane separation requires two planes.');
    const angular=measurement.kind==='axis-angle';
    finite(measurement.nominal,'Nominal dimension',0,angular?90:1e12);
    finite(measurement.tolerance?.lower,'Lower tolerance offset',-1e12,0);finite(measurement.tolerance?.upper,'Upper tolerance offset',0,1e12);
    if(measurement.parallelismToleranceDegrees!=null) finite(measurement.parallelismToleranceDegrees,'Plane parallelism tolerance (degrees)',0,1);
    inspectionUncertainty(measurement.uncertainty);
  }
  return deepFreeze(m);
}

export function createInspectionManifest({source,reference,features,measurements,evidenceBasis}) {
  return validateInspectionManifest({schema:INSPECTION_SCHEMAS.manifest,source,reference,features,measurements,...(evidenceBasis?{evidenceBasis}:{})});
}
export function inspectionSettings(manifest) {return {engine:INSPECTION_ENGINE,features:manifest.features,measurements:manifest.measurements,reference:manifest.reference};}

export function inspectionMeasurementValue(measurement,features) {
  const map=features instanceof Map?features:new Map(features.map(f=>[f.id,f]));
  const selected=measurement.features.map(id=>map.get(id));
  if(selected.some(f=>!f?.fit)) return {measured:null,parallelismDegrees:null};
  const [a,b]=selected.map(f=>f.fit);
  if(measurement.kind==='diameter') return {measured:2*a.radiusMetres,parallelismDegrees:null};
  if(measurement.kind==='center-distance') return {measured:norm(diff(a.center,b.center)),parallelismDegrees:null};
  const va=a.normal || a.axis,vb=b.normal || b.axis;
  const cosine=Math.max(-1,Math.min(1,dot(va,vb))),angle=Math.atan2(norm(cross(va,vb)),Math.abs(cosine))*180/Math.PI;
  if(measurement.kind==='axis-angle') return {measured:angle,parallelismDegrees:null};
  const bisector=va.map((value,i)=>value+vb[i]*(cosine<0?-1:1));
  const length=norm(bisector);
  if(length<1e-12) return {measured:null,parallelismDegrees:angle};
  return {measured:Math.abs(dot(diff(b.center,a.center),bisector.map(v=>v/length))),parallelismDegrees:angle};
}

/** Guard-banded classification uses the supplied expanded uncertainty. It does not
 * derive metrology uncertainty from a geometric residual or infer certification. */
export function inspectionToleranceStatus({measured,nominal,tolerance,uncertainty,fitAccepted=true,parallelAccepted=true}) {
  if(!Number.isFinite(measured) || !fitAccepted || !parallelAccepted || !uncertainty || uncertainty.available===false || !Number.isFinite(uncertainty.expanded)) return 'indeterminate';
  const low=measured-uncertainty.expanded,high=measured+uncertainty.expanded,allowedLow=nominal+tolerance.lower,allowedHigh=nominal+tolerance.upper;
  if(low>=allowedLow && high<=allowedHigh) return 'pass';
  if(high<allowedLow || low>allowedHigh) return 'fail';
  return 'indeterminate';
}

/** Reproduce only supplied uncertainty arithmetic. The browser never invents a
 * scanner uncertainty from fit residuals or assumes component independence. */
export function inspectionUncertainty(declared) {
  if(declared==null) return {available:false,expanded:null,basis:null,source:'not-supplied'};
  if(!declared || typeof declared!=='object' || Array.isArray(declared)) fail('Uncertainty must be an object.');
  finite(declared.coverageFactor,'Uncertainty coverage factor',1,10);label(declared.basis,'Uncertainty basis',1000);
  if(own(declared,'expanded') && own(declared,'components')) fail('Choose expanded uncertainty or standard uncertainty components, not both.');
  if(own(declared,'expanded')) {
    finite(declared.expanded,'Supplied expanded uncertainty',0,1e12);
    return {available:true,expanded:declared.expanded,coverageFactor:declared.coverageFactor,basis:declared.basis,source:'operator-supplied-expanded',independentlyVerified:false};
  }
  if(!Array.isArray(declared.components) || declared.components.length<1 || declared.components.length>16) fail('An uncertainty budget needs 1–16 named standard components.');
  const names=new Set();let sum=0;
  for(const component of declared.components) {
    label(component?.name,'Uncertainty component name',128);if(names.has(component.name)) fail('Uncertainty component names must be unique.');names.add(component.name);
    finite(component.standard,'Standard uncertainty component',0,1e12);sum+=component.standard**2;
  }
  const available=declared.independenceDeclared===true && !own(declared,'correlations');
  return {available,expanded:available?declared.coverageFactor*Math.sqrt(sum):null,coverageFactor:declared.coverageFactor,basis:declared.basis,source:'operator-supplied-components',components:clone(declared.components),independenceDeclared:declared.independenceDeclared===true,independentlyVerified:false};
}

function strings(value,name,max=64) {if(!Array.isArray(value) || value.length>max || value.some(v=>typeof v!=='string' || !v.trim() || v.length>2048)) fail(`${name} must be a bounded list of explanations.`);}
function validateDirection(value,name) {vector(value,name);near(norm(value),1,`${name} length`,1e-7);}
function optionalStatistic(value,name) {if(value!=null) finite(value,name,0,1e12);}
function validateFeature(result,spec,source) {
  if(!result || result.id!==spec.id || result.kind!==spec.kind) fail('A report feature does not match the frozen region.');
  const rows=result.sourceRows,q=result.quality;
  integer(rows?.count,'Selected source-row count',0,Math.min(source.pointCount,INSPECTION_LIMITS.featurePoints));sha(rows?.sha256,'Selected source-row fingerprint');sha(rows?.geometrySha256,'Selected geometry fingerprint');
  if(rows.rowConvention!=='zero-based-decoded-source-row') fail('Selected source rows must retain the decoded source ordering.');
  equal(result.roi,spec.roi,'Feature region');equal(result.settings,spec.settings,'Feature settings');
  if(!Array.isArray(rows.ranges) || rows.ranges.length>INSPECTION_LIMITS.rangesPerFeature) fail('The selected source-row ranges are too large.');
  let count=0,previous=-1;
  for(const range of rows.ranges) {
    if(!Array.isArray(range) || range.length!==2) fail('Each source-row range needs a start and exclusive end.');
    integer(range[0],'Source-row range start',0,source.pointCount);
    integer(range[1],'Source-row range end',1,source.pointCount);
    if(range[0]>=range[1] || range[0]<previous) fail('Source-row ranges must be ascending and non-overlapping.');
    count+=range[1]-range[0];previous=range[1];
  }
  if(count!==rows.count) fail('Selected source-row count disagrees with its ranges.');
  const preview=result.preview;
  if(preview?.displayOnly!==true || !Array.isArray(preview?.points) || !Array.isArray(preview?.rowIds) || preview.points.length!==preview.rowIds.length || preview.points.length>INSPECTION_LIMITS.previewPoints || new Set(preview.rowIds).size!==preview.rowIds.length) fail('A display-only feature preview must contain at most 64 distinct source rows.');
  preview.points.forEach((p,i)=>{
    vector(p,'Feature preview point');integer(preview.rowIds[i],'Preview source row',0,source.pointCount-1);
    if(!rows.ranges.some(([start,end])=>preview.rowIds[i]>=start && preview.rowIds[i]<end)) fail('A preview row falls outside the selected source ranges.');
    if(p.some((v,axis)=>v<spec.roi.min[axis]-1e-8 || v>spec.roi.max[axis]+1e-8)) fail('A preview point falls outside the frozen source region.');
  });
  if(typeof q?.accepted!=='boolean') fail('A feature needs an explicit quality decision.');
  strings(q.reasons,'Feature-quality reasons');integer(q.pointCount,'Feature-quality point count',0,source.pointCount);
  if(q.pointCount!==rows.count) fail('Feature quality and selected source-row counts disagree.');
  for(const key of ['rmsResidualMetres','p95ResidualMetres','maxResidualMetres']) optionalStatistic(q[key],`Feature ${key}`);
  if(q.conditionNumber!=null) finite(q.conditionNumber,'Feature condition number',0,Number.MAX_VALUE);
  optionalStatistic(q.numericResolutionMetres,'Coordinate numeric resolution (m)');
  if(spec.kind!=='cylinder') {
    if(q.normalConditionNumber!=null) finite(q.normalConditionNumber,'Normal condition number',0,Number.MAX_VALUE);
    if(q.normalIdentifiabilityRatio!=null) finite(q.normalIdentifiabilityRatio,'Normal identifiability ratio',0,1);
    if(q.normalConditionNumber!=null && q.normalIdentifiabilityRatio!=null) near(q.normalConditionNumber*q.normalIdentifiabilityRatio,1,'Normal identifiability arithmetic');
  }
  if(q.spanMetres!==null) {vector(q.spanMetres,'Feature span');if(q.spanMetres.some(v=>v<0)) fail('Feature spans cannot be negative.');}
  if(q.maxResidualMetres!==null && q.rmsResidualMetres!==null && q.rmsResidualMetres>q.maxResidualMetres+1e-9) fail('RMS residual cannot exceed maximum residual.');
  if(q.maxResidualMetres!==null && q.p95ResidualMetres!==null && q.p95ResidualMetres>q.maxResidualMetres+1e-9) fail('P95 residual cannot exceed maximum residual.');
  if(result.fit!==null) {
    vector(result.fit?.center,'Fitted center');
    validateDirection(result.fit[spec.kind==='cylinder'?'axis':'normal'],'Fitted direction');
    if(spec.kind!=='plane') finite(result.fit.radiusMetres,'Fitted radius (m)',Number.MIN_VALUE,1e12);
  }
  if(spec.kind!=='plane') {
    if(q.angularCoverageDegrees!=null) finite(q.angularCoverageDegrees,'Angular coverage',0,360);
    if(q.angularBinsOccupied!=null) integer(q.angularBinsOccupied,'Occupied angular bins',0,24);
    if(result.fit && q.angularBinsTotal!==24) fail('Feature angular coverage must use the declared 24-bin diagnostic.');
  }
  if(spec.kind==='cylinder') optionalStatistic(q.axialSpanMetres,'Axial span (m)');
  if(q.accepted) {
    if(!result.fit || q.reasons.length || q.pointCount<MIN_POINTS[spec.kind] || q.rmsResidualMetres==null || q.p95ResidualMetres==null || q.conditionNumber==null || q.spanMetres==null) fail('Accepted feature has insufficient fit evidence.');
    const s=spec.settings;
    if(q.rmsResidualMetres>s.maxRmsResidualMetres || q.p95ResidualMetres>s.maxP95ResidualMetres || q.conditionNumber>1e6 || q.spanMetres[1]<(s.minSpanMetres??.001) || (q.numericResolutionMetres!=null && Math.min(s.maxRmsResidualMetres,s.maxP95ResidualMetres)<q.numericResolutionMetres)) fail('Accepted feature exceeds its frozen quality limits.');
    if(spec.kind!=='cylinder' && (q.normalConditionNumber==null || q.normalConditionNumber>10 || q.normalIdentifiabilityRatio==null || q.normalIdentifiabilityRatio<.1)) fail('Accepted plane or circle lacks an identifiable normal direction.');
    if(spec.kind!=='plane' && (q.angularCoverageDegrees==null || q.angularCoverageDegrees<(s.minCoverageDegrees??210) || q.angularBinsOccupied==null || q.angularBinsOccupied<Math.max(12,Math.ceil((s.minCoverageDegrees??210)/360*24)-1) || result.fit.radiusMetres*2<(s.minSpanMetres??.001))) fail('Accepted curved feature lacks the required angular coverage or diameter span.');
    if(spec.kind==='cylinder' && (q.axialSpanMetres==null || q.axialSpanMetres<(s.minAxialSpanMetres??.01))) fail('Accepted cylinder lacks the required axial span.');
  } else if(!q.reasons.length) fail('A rejected feature needs a recorded reason.');
  const bytes=new Uint8Array(rows.count*8),view=new DataView(bytes.buffer);let offset=0;
  for(const [start,end] of rows.ranges) for(let row=start;row<end;row++) {view.setBigUint64(offset,BigInt(row),true);offset+=8;}
  return bytes;
}

function sameSource(actual,expected) {
  if(!expected) return;
  const expectedHash=expected.sha256 || expected.sourceSha256;
  if(actual.sha256!==expectedHash) fail('The report belongs to different original source bytes.');
  for(const key of ['units','coordinateFrame','inputUpAxis','metresPerUnit']) if(expected[key]!=null && actual[key]!==expected[key]) fail(`The report source ${key} differs from the current source declaration.`);
  for(const key of ['fromSource','sourceFrame']) if(own(expected,key)) equal(actual[key]??null,expected[key]??null,`Source ${key}`);
}

export async function validateInspectionReport(input,{source,manifest}={}) {
  checkInspectionJSON(input);
  const report=clone(input);
  if(report.schema!==INSPECTION_SCHEMAS.report) fail('Choose a native dimensional inspection report v1.');
  if(report.physicalValidated!==false || report.certified!==false) fail('An inspection receipt must keep physicalValidated and certified false.');
  if(report.producer?.engine!==INSPECTION_ENGINE || report.producer?.execution!=='native-local' || report.producer?.pointSelection!=='all-rows-in-roi' || report.producer?.numericType!=='float64' || report.producer?.thinningApplied!==false || report.producer?.automaticAlignmentApplied!==false) fail('The receipt must declare native Float64 processing of all original source rows inside each region without thinning or automatic alignment.');
  const frozen=validateInspectionManifest(report.frozenManifest);
  if(manifest) equal(frozen,validateInspectionManifest(manifest),'Manifest/settings');
  sha(report.manifestSha256,'Manifest fingerprint');sha(report.settingsSha256,'Settings fingerprint');sha(report.reportSha256,'Report fingerprint');
  const unsigned={...report};delete unsigned.reportSha256;
  const [manifestHash,settingsHash,reportHash]=await Promise.all([inspectionHash(frozen),inspectionHash(inspectionSettings(frozen)),inspectionHash(unsigned)]);
  if(manifestHash!==report.manifestSha256 || settingsHash!==report.settingsSha256 || reportHash!==report.reportSha256) fail('The report fingerprint check failed. The report or its frozen job was edited.');
  const actual=report.source;
  label(actual?.path,'Reported source path',2048);label(actual?.name,'Reported source name');sha(actual?.sha256,'Reported source fingerprint');
  integer(actual.bytes,'Reported source byte length',1,16*1024**3);integer(actual.pointCount,'Source point count',1,2**40);integer(actual.nonFiniteRows,'Non-finite source rows',0,actual.pointCount);
  if(actual.registered!==true || actual.registrationVerified!==false || actual.units!=='m' || actual.coordinateFrame!=='right-handed-y-up' || !['ply','las','laz','e57','json'].includes(actual.format) || actual.rowConvention!=='zero-based-decoded-source-row') fail('The report is missing its declared source frame, registration limits or row convention.');
  sameSource(actual,frozen.source);sameSource(actual,source);
  if(actual.evidenceBasis!==(frozen.source.evidenceBasis??'operator-supplied-scan') || report.evidenceBasis!==actual.evidenceBasis) fail('The source evidence basis differs from the frozen declaration.');
  if(report.reference?.independentlyAuthenticated!==false || !['verified-local-file-bytes','operator-declared-reference-identity'].includes(report.reference.binding)) fail('The report must declare how its frozen reference was bound.');
  for(const [key,value] of Object.entries(frozen.reference)) equal(report.reference[key],value,`Reference ${key}`);
  if(!Array.isArray(report.features) || report.features.length!==frozen.features.length || new Set(report.features.map(f=>f?.id)).size!==report.features.length) fail('Report features must exactly match the frozen named regions.');
  const features=new Map(report.features.map(f=>[f.id,f]));
  let totalRanges=0,totalPoints=0;const rowPayloads=[];
  for(const spec of frozen.features) {const result=features.get(spec.id),bytes=validateFeature(result,spec,actual);totalRanges+=result.sourceRows.ranges.length;totalPoints+=result.sourceRows.count;rowPayloads.push({bytes,expected:result.sourceRows.sha256});}
  if(totalRanges>INSPECTION_LIMITS.totalRanges) fail('The report contains too many source-row ranges.');
  if(totalPoints>INSPECTION_LIMITS.totalPoints) fail('The report selects too many aggregate feature points.');
  await Promise.all(rowPayloads.map(async({bytes,expected})=>{if(await inspectionBytesHash(bytes)!==expected) fail('Selected source-row ranges disagree with their fingerprint.');}));
  if(!Array.isArray(report.measurements) || report.measurements.length!==frozen.measurements.length || new Set(report.measurements.map(m=>m?.id)).size!==report.measurements.length) fail('Report dimensions must exactly match the frozen job.');
  const measurements=new Map(report.measurements.map(m=>[m.id,m]));
  for(const spec of frozen.measurements) {
    const result=measurements.get(spec.id);
    if(!result || result.kind!==spec.kind) fail('A report dimension differs from the frozen job.');
    for(const key of ['features','nominal','tolerance']) equal(result[key],spec[key],`Dimension ${key}`);
    const uncertainty=inspectionUncertainty(spec.uncertainty);
    // RSS may differ by the final floating-point rounding across native and JS runtimes.
    equal({...result.uncertainty,expanded:null},{...uncertainty,expanded:null},'Dimension uncertainty');
    if(uncertainty.expanded===null) {if(result.uncertainty.expanded!==null) fail('Unavailable uncertainty cannot supply an expanded interval.');}
    else near(result.uncertainty.expanded,uncertainty.expanded,'Expanded uncertainty');
    if(result.units!==(spec.kind==='axis-angle'?'degrees':'m')) fail('A dimension has incorrect units.');
    strings(result.reasons,'Dimension decision reasons');
    const expected=inspectionMeasurementValue(spec,features),fitAccepted=spec.features.every(id=>features.get(id).quality.accepted);
    const parallelAccepted=spec.kind!=='plane-separation' || result.parallelismDegrees!=null && result.parallelismDegrees<=(spec.parallelismToleranceDegrees??.1);
    if(expected.measured===null) {
      if(result.measured!==null || result.deviation!==null || result.interval!==null || result.deviationInterval!==null) fail('A dimension with unavailable geometry must remain unmeasured.');
    } else {
      finite(result.measured,'Measured dimension',0,1e12);finite(result.deviation,'Dimension deviation');
      near(result.measured,expected.measured,'Measured dimension');near(result.deviation,result.measured-spec.nominal,'Dimension deviation');
      if(uncertainty.available) {
        for(const [key,center] of [['interval',result.measured],['deviationInterval',result.deviation]]) {
          if(!Array.isArray(result[key]) || result[key].length!==2) fail('A supplied uncertainty needs both interval bounds.');
          near(result[key][0],center-uncertainty.expanded,`${key} lower bound`);near(result[key][1],center+uncertainty.expanded,`${key} upper bound`);
        }
      } else if(result.interval!==null || result.deviationInterval!==null) fail('A dimension cannot infer uncertainty from its fit residual.');
    }
    if(spec.kind==='plane-separation') {
      if(expected.parallelismDegrees===null) {if(result.parallelismDegrees!=null) fail('Plane parallelism cannot be inferred without both planes.');}
      else {near(result.parallelismDegrees,expected.parallelismDegrees,'Plane parallelism');equal(result.parallelismToleranceDegrees,spec.parallelismToleranceDegrees??.1,'Plane parallelism tolerance');}
    }
    const status=inspectionToleranceStatus({...spec,uncertainty,measured:result.measured,fitAccepted,parallelAccepted});
    if(result.status!==status) fail('The reported tolerance decision disagrees with its geometry, uncertainty or fit quality.');
    if(status==='indeterminate' && !result.reasons.length) fail('An indeterminate dimension needs a recorded reason.');
  }
  const statuses=report.measurements.map(m=>m.status),overall=statuses.includes('fail')?'fail':statuses.every(s=>s==='pass')?'pass':'indeterminate';
  if(report.overallStatus!==overall) fail('The overall decision disagrees with the individual dimensions.');
  const result=deepFreeze(report);validatedReports.add(result);return result;
}

export function compareInspectionReports(current,baseline,{registrationConfirmed=false}={}) {
  if(!validatedReports.has(current) || !validatedReports.has(baseline)) fail('Validate both native reports before comparing scans.');
  if(!registrationConfirmed) fail('Confirm that both scans are registered to the same physical reference frame before comparing positions.');
  if(current.source.sha256===baseline.source.sha256) fail('A repeat-scan comparison requires different original source bytes.');
  equal(current.frozenManifest.reference,baseline.frozenManifest.reference,'Repeat-scan frozen reference');
  equal(inspectionSettings(current.frozenManifest),inspectionSettings(baseline.frozenManifest),'Repeat-scan feature, dimension and quality settings');
  if(current.source.coordinateFrame!==baseline.source.coordinateFrame || current.source.units!==baseline.source.units) fail('Repeat scans must share the declared coordinate frame and units.');
  const previous=new Map(baseline.measurements.map(m=>[m.id,m]));
  const usableGeometry=(measurement,receipt)=>measurement.features.every(id=>receipt.features.find(f=>f.id===id)?.quality.accepted) &&
    (measurement.kind!=='plane-separation' || Number.isFinite(measurement.parallelismDegrees) && measurement.parallelismDegrees<=(receipt.frozenManifest.measurements.find(m=>m.id===measurement.id).parallelismToleranceDegrees??.1));
  const dimensions=current.measurements.map(measurement=>{
    const before=previous.get(measurement.id),delta=measurement.measured===null || before.measured===null?null:measurement.measured-before.measured;
    const usable=delta!==null && measurement.uncertainty?.available && before.uncertainty?.available && usableGeometry(measurement,current) && usableGeometry(before,baseline);
    const expandedBound=usable?measurement.uncertainty.expanded+before.uncertainty.expanded:null;
    const interval=usable?[delta-expandedBound,delta+expandedBound]:null;
    return {id:measurement.id,kind:measurement.kind,units:measurement.units,baseline:before.measured,current:measurement.measured,delta,expandedBound,interval,status:!interval?'indeterminate':interval[0]>0 || interval[1]<0?'change-indicated':'overlaps-zero',baselineStatus:before.status,currentStatus:measurement.status};
  });
  const result=deepFreeze({schema:INSPECTION_SCHEMAS.comparison,baselineReportSha256:baseline.reportSha256,currentReportSha256:current.reportSha256,baselineSourceSha256:baseline.source.sha256,currentSourceSha256:current.source.sha256,reference:clone(current.frozenManifest.reference),registration:'operator-confirmed-common-frame',uncertaintyCombination:'sum-of-supplied-expanded-bounds',dimensions,physicalValidated:false,certified:false});
  validatedComparisons.add(result);return result;
}

/** Typed aggregate only: no geometry arrays, paths, commands or arbitrary report text. */
export function inspectionAdvisory(report,comparison=null) {
  if(!validatedReports.has(report)) fail('Validate the native report before preparing an advisory.');
  if(comparison && (!validatedComparisons.has(comparison) || comparison.currentReportSha256!==report.reportSha256)) fail('The repeat-scan comparison is not bound to this report.');
  const counts={pass:0,fail:0,indeterminate:0};for(const m of report.measurements) counts[m.status]++;
  return deepFreeze({schema:INSPECTION_SCHEMAS.advisory,sourceSha256:report.source.sha256,reportSha256:report.reportSha256,manifestSha256:report.manifestSha256,referenceSha256:report.frozenManifest.reference.sha256,
    featureCount:report.features.length,acceptedFeatureCount:report.features.filter(f=>f.quality.accepted).length,dimensionCounts:counts,overallStatus:report.overallStatus,
    repeatScan:comparison?{dimensionCount:comparison.dimensions.length,changeIndicated:comparison.dimensions.filter(d=>d.status==='change-indicated').length,indeterminate:comparison.dimensions.filter(d=>d.status==='indeterminate').length}:null,
    advisoryOnly:true,physicalCommandsAllowed:false,physicalValidated:false,certified:false});
}

export function createInspectionReview({report,comparison=null,decision='draft',note='',reviewer=''}) {
  if(!['draft','reviewed','needs-follow-up'].includes(decision)) fail('Choose a draft review decision.');
  if(typeof note!=='string' || note.length>4000 || typeof reviewer!=='string' || reviewer.length>128) fail('The review note or reviewer name is too long.');
  return deepFreeze({schema:INSPECTION_SCHEMAS.review,status:'draft-review',decision,reviewer,note,source:clone(report.source),manifestSha256:report.manifestSha256,reportSha256:report.reportSha256,reference:clone(report.frozenManifest.reference),report:clone(report),comparison:comparison?clone(comparison):null,advisory:inspectionAdvisory(report,comparison),physicalValidated:false,certified:false});
}
