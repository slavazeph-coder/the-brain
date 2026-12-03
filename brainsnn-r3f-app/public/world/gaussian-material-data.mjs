/* Independent source-bound Gaussian material review; no upstream model or inferred albedo. */
import {parsePLY, parseSplat, STRIDE, VISUAL_PARSER_VERSION} from './visual-geometry.mjs';

export const MAX_GAUSSIAN_SOURCE_ROWS = 200000;
export const MAX_GAUSSIAN_RENDER_ROWS = 100000;
export const MAX_GAUSSIAN_SOURCE_BYTES = 64 * 1024 ** 2;
export const MAX_GAUSSIAN_MATERIAL_BYTES = 64 * 1024 ** 2;
export const MAX_GAUSSIAN_MATERIAL_RECORDS = 400000;
export const MIN_GGX_ROUGHNESS = .045;
export const GAUSSIAN_MATERIAL_SCHEMA = 'brainsnn.gaussian-materials.v1';
export const GAUSSIAN_MATERIAL_CONVENTIONS = Object.freeze({coordinateFrame:'source', normalConvention:'outward-unit', albedoColorSpace:'linear-srgb', roughnessConvention:'perceptual-ggx'});

const encoder = new TextEncoder(), decoder = new TextDecoder('utf-8', {fatal:true});
const CONTEXTS = new WeakMap(), BUNDLES = new WeakMap(), REVIEWS = new WeakMap();
const HASH = /^[a-f0-9]{64}$/, ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const scalar = {float:[4,'getFloat32'],float32:[4,'getFloat32'],double:[8,'getFloat64'],float64:[8,'getFloat64'],char:[1,'getInt8'],int8:[1,'getInt8'],uchar:[1,'getUint8'],uint8:[1,'getUint8'],short:[2,'getInt16'],int16:[2,'getInt16'],ushort:[2,'getUint16'],uint16:[2,'getUint16'],int:[4,'getInt32'],int32:[4,'getInt32'],uint:[4,'getUint32'],uint32:[4,'getUint32']};
const requiredGaussian = ['x','y','z','scale_0','scale_1','scale_2','rot_0','rot_1','rot_2','rot_3','opacity','f_dc_0','f_dc_1','f_dc_2'];
const clamp = (v,lo=0,hi=1) => Math.max(lo,Math.min(hi,v));
function check(condition,message) {if(!condition)throw Error(message);}
function finite(v,name,lo=-Infinity,hi=Infinity) {check(typeof v==='number'&&Number.isFinite(v)&&v>=lo&&v<=hi,`${name} must be finite in [${lo}, ${hi}].`);return v;}
function text(v,name,limit=160) {check(typeof v==='string'&&v.length>0&&v.length<=limit&&!/[\x00-\x1f\x7f]/.test(v),`${name} must be bounded text.`);return v;}
function id(v,name) {check(typeof v==='string'&&ID.test(v),`${name} must be a stable ASCII identifier.`);return v;}
function record(v,name,required,optional=[]) {check(v&&typeof v==='object'&&!Array.isArray(v),`${name} must be an object.`);check(required.every(k=>Object.hasOwn(v,k))&&Object.keys(v).every(k=>required.includes(k)||optional.includes(k)),`${name} has missing or unsupported fields.`);return v;}
function vector(v,name,lo=-Infinity,hi=Infinity) {check(Array.isArray(v)&&v.length===3,`${name} must have three components.`);return v.map(x=>finite(x,name,lo,hi));}
function unit(v,name) {const a=vector(v,name,-1.001,1.001),length=Math.hypot(...a);check(Math.abs(length-1)<=.001,`${name} must be a supplied unit normal.`);return a;}
function freeze(v) {if(v&&typeof v==='object'&&!Object.isFrozen(v)){for(const x of Object.values(v))freeze(x);Object.freeze(v);}return v;}
function snapshot(value,max,name) {const v=value instanceof ArrayBuffer?new Uint8Array(value):value;check(v instanceof Uint8Array&&v.byteLength>0&&v.byteLength<=max,`${name} is empty or exceeds ${max/1024**2} MiB.`);return new Uint8Array(v);}
export async function gaussianMaterialSha256(value) {check(globalThis.crypto?.subtle,'SHA-256 requires a secure context.');return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',value)),n=>n.toString(16).padStart(2,'0')).join('');}
function strictJSON(bytes) {
  let source;try{source=decoder.decode(bytes);}catch{throw Error('Material sidecar must be UTF-8 JSON.');}
  // Bound nesting and reject duplicate object keys before native parsing. All values are still validated below.
  const stack=[];
  for(let i=0;i<source.length;i++){
    const c=source[i];
    if(c==='{'||c==='['){stack.push(c==='{'?new Set():null);check(stack.length<=32,'Material JSON nesting exceeds 32 levels.');}
    else if(c==='}'||c===']')stack.pop();
    else if(c==='"'){
      const begin=i++;for(;i<source.length;i++){if(source[i]==='\\'){i++;continue;}if(source[i]==='"')break;}
      let next=i+1;while(/\s/.test(source[next]||'')&&next<source.length)next++;
      if(source[next]===':'&&stack.at(-1) instanceof Set){let key;try{key=JSON.parse(source.slice(begin,i+1));}catch{throw Error('Material sidecar must be valid JSON.');}check(!stack.at(-1).has(key),'Duplicate material JSON keys are not allowed.');stack.at(-1).add(key);}
    }
  }
  try{return JSON.parse(source);}catch{throw Error('Material sidecar must be valid JSON.');}
}

function strictSource(bytes,name){
  const buffer=bytes.buffer,ext=String(name).toLowerCase().split('.').pop();
  check(ext==='ply'||ext==='splat','Material review requires a Gaussian .ply or .splat source.');
  if(ext==='splat'){
    check(bytes.byteLength%32===0,'The .splat source has incomplete records.');
    const total=bytes.byteLength/32;check(total<=MAX_GAUSSIAN_SOURCE_ROWS,'Material sources are limited to 200,000 rows.');
    const dv=new DataView(buffer);
    for(let i=0;i<total;i++){
      const b=i*32;
      for(let j=0;j<6;j++)finite(dv.getFloat32(b+4*j,true),'Source Gaussian',j<3?-1e7:Number.MIN_VALUE,j<3?1e7:1e5);
      check([0,1,2,3].some(j=>dv.getUint8(b+28+j)!==128),'A source Gaussian has zero rotation quaternion.');
    }
    return parseSplat(buffer);
  }
  const header=new TextDecoder('ascii').decode(bytes.subarray(0,65536)),end=/^end_header\r?$/m.exec(header);
  check(end&&bytes[end.index+end[0].length]===10,'Missing or oversized PLY header.');
  const start=end.index+end[0].length+1;check(!bytes.subarray(0,start).some(b=>b>127),'PLY header must be ASCII.');
  let active=false,total=0,format='',stride=0;const props=[];
  for(const line of header.slice(0,end.index).split(/\r?\n/)){
    const w=line.trim().split(/\s+/);
    if(w[0]==='format')format=w[1];
    if(w[0]==='element'){active=w[1]==='vertex';if(active){check(/^\d+$/.test(w[2]),'Invalid source row count.');total=Number(w[2]);}}
    if(active&&w[0]==='property'){check(w.length===3&&Object.hasOwn(scalar,w[1]),'Material source vertices need scalar properties.');const spec=scalar[w[1]];props.push({name:w[2],offset:stride,spec});stride+=spec[0];}
  }
  check(Number.isInteger(total)&&total>0&&total<=MAX_GAUSSIAN_SOURCE_ROWS,'Material sources are limited to 200,000 rows.');
  check(requiredGaussian.every(k=>props.some(p=>p.name===k)),'Materials require complete Gaussian source properties.');
  // Existing parser validates the complete header. maxPoints=total prevents unvalidated sampled-out source rows.
  const full=parsePLY(buffer,{maxPoints:total});
  check(full.kind==='gaussian-splat'&&full.skipped===0&&full.points.length/STRIDE===total,'Every source Gaussian must be finite and usable.');
  const ascii=format==='ascii',source=ascii?decoder.decode(bytes.subarray(start)):null,dv=new DataView(buffer);let cursor=0;
  for(let i=0;i<total;i++){
    let values;
    if(ascii){const next=source.indexOf('\n',cursor),finish=next<0?source.length:next;values=source.slice(cursor,finish).trim().split(/\s+/);cursor=finish+1;}
    const row=Object.create(null);
    for(let j=0;j<props.length;j++){const p=props[j],value=ascii?Number(values[j]):dv[p.spec[1]](start+i*stride+p.offset,format==='binary_little_endian');finite(value,'Source property');row[p.name]=value;}
    check(Math.hypot(row.rot_0,row.rot_1,row.rot_2,row.rot_3)>1e-8,'A source Gaussian has zero rotation quaternion.');
    check([0,1,2].every(j=>row[`scale_${j}`]>=-12&&row[`scale_${j}`]<=8),'Source scales exceed the supported unclamped range.');
  }
  return parsePLY(buffer);
}

/** Hash the exact immutable source snapshot and verify that retained geometry is its original parser output. */
export async function createGaussianMaterialContext({buffer,name,parsed}={}){
  text(name,'Source name',240);const bytes=snapshot(buffer,MAX_GAUSSIAN_SOURCE_BYTES,'Gaussian source'),expected=strictSource(bytes,name);
  const displayed=parsed||expected;
  check(displayed.kind==='gaussian-splat'&&displayed.total===expected.total&&displayed.parserMetadata?.version===VISUAL_PARSER_VERSION,'The retained preview does not match the Gaussian source.');
  check(displayed.points instanceof Float32Array&&displayed.sourceIndices instanceof Uint32Array&&displayed.sourceIndices.length<=MAX_GAUSSIAN_RENDER_ROWS,'Invalid or oversized retained preview.');
  check(displayed.points.length===expected.points.length&&displayed.sourceIndices.length===expected.sourceIndices.length,'The retained preview count differs from the source.');
  for(let i=0;i<expected.points.length;i++)check(displayed.points[i]===expected.points[i],'The source geometry or appearance was edited; reopen the original source.');
  for(let i=0;i<expected.sourceIndices.length;i++)check(displayed.sourceIndices[i]===expected.sourceIndices[i],'The retained source row identities changed.');
  const source=freeze({name,bytes:bytes.byteLength,sha256:await gaussianMaterialSha256(bytes),totalRows:expected.total});
  const context=Object.freeze({source,renderedRows:expected.sourceIndices.length,sourceIndices:expected.sourceIndices.slice()});
  CONTEXTS.set(context,{source,bytes,indices:expected.sourceIndices.slice()});return context;
}

function validateDocument(doc,source){
  record(doc,'Material sidecar',['schema','source','conventions','parts','provenance','materials','proposals'],['name']);
  check(doc.schema===GAUSSIAN_MATERIAL_SCHEMA,'Unsupported Gaussian material schema.');
  record(doc.source,'Material source',['sha256','bytes','totalRows']);
  check(HASH.test(doc.source.sha256)&&doc.source.sha256===source.sha256&&doc.source.bytes===source.bytes&&doc.source.totalRows===source.totalRows,'Material sidecar source hash, byte length or row count does not match.');
  record(doc.conventions,'Material conventions',Object.keys(GAUSSIAN_MATERIAL_CONVENTIONS));
  check(Object.entries(GAUSSIAN_MATERIAL_CONVENTIONS).every(([k,v])=>doc.conventions[k]===v),'Material coordinate, normal, colour or roughness conventions are unsupported.');
  if(doc.name!==undefined)text(doc.name,'Material name');
  check(Array.isArray(doc.parts)&&doc.parts.length>0&&doc.parts.length<=512,'Provide 1–512 material parts.');
  const partIds=new Set();for(const part of doc.parts){record(part,'Material part',['id','label']);id(part.id,'Part id');text(part.label,'Part label');check(!partIds.has(part.id),'Duplicate part id.');partIds.add(part.id);}
  check(Array.isArray(doc.provenance)&&doc.provenance.length>0&&doc.provenance.length<=256,'Provide 1–256 provenance records.');
  const provenance=new Map();for(const p of doc.provenance){record(p,'Provenance',['id','kind','description'],['evidenceSha256']);id(p.id,'Provenance id');text(p.description,'Provenance description',600);check(['authored','provided','estimated'].includes(p.kind),'Unsupported provenance kind.');if(p.evidenceSha256!==undefined)check(HASH.test(p.evidenceSha256),'Invalid declared evidence hash.');check(!provenance.has(p.id),'Duplicate provenance id.');provenance.set(p.id,p);}
  const validateRows=(rows,proposal)=>{
    check(Array.isArray(rows)&&rows.length<=source.totalRows,'Material rows exceed the source count.');const seen=new Set();
    for(const row of rows){
      record(row,'Material row',['sourceRow','partId','normal','albedo','roughness','metallic','normalProvenanceId','materialProvenanceId'],proposal?['confidence']:[]);
      check(Number.isInteger(row.sourceRow)&&row.sourceRow>=0&&row.sourceRow<source.totalRows&&!seen.has(row.sourceRow),'Material source row IDs must be unique and inside the original source.');seen.add(row.sourceRow);
      check(partIds.has(row.partId),'Material row references an unknown part.');row.normal=unit(row.normal,'Material normal');vector(row.albedo,'Linear albedo',0,1);finite(row.roughness,'Perceptual roughness',0,1);finite(row.metallic,'Metallicity',0,1);
      check(provenance.has(row.normalProvenanceId)&&provenance.has(row.materialProvenanceId),'Every normal and material requires explicit provenance.');
      if(!proposal)check(provenance.get(row.materialProvenanceId).kind!=='estimated','Estimated material rows belong in proposals until explicitly accepted.');
      if(proposal){check(Object.hasOwn(row,'confidence'),'A proposal needs a confidence weight.');finite(row.confidence,'Proposal confidence',Number.MIN_VALUE,1);}
    }
  };
  validateRows(doc.materials,false);
  check(Array.isArray(doc.proposals)&&doc.proposals.length<=32,'At most 32 material proposals are supported.');
  let records=doc.materials.length;const ids=new Set(),viewRows=new Set();
  for(const p of doc.proposals){record(p,'Material proposal',['id','viewId','label','evidenceSha256','rows']);id(p.id,'Proposal id');id(p.viewId,'View id');text(p.label,'Proposal label');check(HASH.test(p.evidenceSha256),'Proposals need a declared view evidence SHA-256.');check(!ids.has(p.id),'Duplicate proposal id.');ids.add(p.id);validateRows(p.rows,true);records+=p.rows.length;check(records<=MAX_GAUSSIAN_MATERIAL_RECORDS,'Combined material/proposal records exceed 400,000.');for(const row of p.rows){const key=p.viewId+':'+row.sourceRow;check(!viewRows.has(key),'A source row may have only one proposal per view.');viewRows.add(key);}}
  return doc;
}

export async function loadGaussianMaterials(context,sidecarBytes){
  const state=CONTEXTS.get(context);check(state,'Create a verified Gaussian material source first.');
  const bytes=snapshot(sidecarBytes,MAX_GAUSSIAN_MATERIAL_BYTES,'Material sidecar'),input=strictJSON(bytes);
  let saved=null;
  if(input.schema==='brainsnn.gaussian-material-review.v1'){
    record(input,'Saved material review',['schema','source','originalSidecar','conventions','parts','provenance','acceptedProposalIds','materials','diagnostics','inputDocument']);
    record(input.source,'Saved review source',['name','bytes','sha256','totalRows']);
    check(input.source.sha256===state.source.sha256&&input.source.bytes===state.source.bytes&&input.source.totalRows===state.source.totalRows,'Saved review source does not match.');
    record(input.originalSidecar,'Saved input digest',['sha256','bytes']);check(HASH.test(input.originalSidecar.sha256)&&Number.isInteger(input.originalSidecar.bytes)&&input.originalSidecar.bytes>0&&input.originalSidecar.bytes<=MAX_GAUSSIAN_MATERIAL_BYTES,'Invalid saved input digest.');
    check(Array.isArray(input.acceptedProposalIds)&&input.acceptedProposalIds.length<=32,'Saved material acceptance must be a bounded list.');
    saved=input;
  }
  const doc=freeze(validateDocument(saved?saved.inputDocument:input,state.source));
  const sidecar=freeze({bytes:bytes.byteLength,sha256:await gaussianMaterialSha256(bytes)});
  const bundle={context,source:state.source,sidecar,parts:doc.parts,proposals:doc.proposals,materials:doc.materials,provenance:doc.provenance,name:doc.name||'Gaussian materials',savedAcceptedProposalIds:Object.freeze(saved?[...saved.acceptedProposalIds]:[])};
  Object.defineProperty(bundle,'originalSidecarBytes',{enumerable:false,get:()=>bytes.slice()});Object.freeze(bundle);
  BUNDLES.set(bundle,{...state,doc,sidecarBytes:bytes,sidecar});
  if(saved){
    const reconstructed=reviewGaussianMaterials(bundle,{acceptedProposalIds:saved.acceptedProposalIds}),expected=REVIEWS.get(reconstructed).rows.filter(Boolean);
    // This validates every supplied derived row, not just the rows selected for display.
    check(canonical(saved.materials)===canonical(expected)&&canonical(saved.diagnostics)===canonical(reconstructed.diagnostics),'Saved material fusion or diagnostics do not reproduce from its input proposals.');
    check(canonical(saved.conventions)===canonical(GAUSSIAN_MATERIAL_CONVENTIONS)&&canonical(saved.parts)===canonical(doc.parts)&&canonical(saved.provenance)===canonical(doc.provenance),'Saved material review metadata changed.');
  }
  return bundle;
}

function conflicting(rows){
  if(rows.length<2)return false;
  const part=rows[0].partId;
  if(rows.some(r=>r.partId!==part))return true;
  for(const field of ['roughness','metallic'])if(Math.max(...rows.map(r=>r[field]))-Math.min(...rows.map(r=>r[field]))>.25+1e-12)return true;
  for(let k=0;k<3;k++)if(Math.max(...rows.map(r=>r.albedo[k]))-Math.min(...rows.map(r=>r.albedo[k]))>.25+1e-12)return true;
  for(let i=0;i<rows.length;i++)for(let j=i+1;j<rows.length;j++)if(rows[i].normal.reduce((s,v,k)=>s+v*rows[j].normal[k],0)/(Math.hypot(...rows[i].normal)*Math.hypot(...rows[j].normal))<Math.cos(Math.PI/6)-1e-12)return true;
  return false;
}
function fuse(rows){
  const weight=rows.reduce((s,r)=>s+r.confidence,0),normal=[0,0,0],albedo=[0,0,0];let roughness=0,metallic=0;
  for(const row of rows){const w=row.confidence/weight,length=Math.hypot(...row.normal);for(let k=0;k<3;k++){normal[k]+=row.normal[k]/length*w;albedo[k]+=row.albedo[k]*w;}roughness+=row.roughness*w;metallic+=row.metallic*w;}
  const n=Math.hypot(...normal);return{sourceRow:rows[0].sourceRow,partId:rows[0].partId,normal:normal.map(v=>v/n),albedo,roughness,metallic};
}

/** Accept selected proposals, fuse only consistent observations, and withhold conflicting estimates. */
export function reviewGaussianMaterials(bundle,{acceptedProposalIds=[]}={}){
  const state=BUNDLES.get(bundle);check(state,'Load a source-bound material sidecar first.');
  check(Array.isArray(acceptedProposalIds)&&acceptedProposalIds.length<=32&&new Set(acceptedProposalIds).size===acceptedProposalIds.length,'Accepted proposal IDs must be a unique bounded list.');
  const byId=new Map(state.doc.proposals.map(p=>[p.id,p]));for(const value of acceptedProposalIds)check(byId.has(value),'Unknown accepted proposal id.');
  const accepted=[...acceptedProposalIds].sort(),rows=new Array(state.source.totalRows).fill(null),acceptedRows=new Map(),allProposalRows=new Set(),provenance=new Map(state.doc.provenance.map(p=>[p.id,p]));
  for(const row of state.doc.materials)rows[row.sourceRow]={...row,state:1,normalEstimated:provenance.get(row.normalProvenanceId).kind==='estimated',observations:[]};
  for(const proposal of state.doc.proposals)for(const row of proposal.rows)allProposalRows.add(row.sourceRow);
  for(const proposalId of accepted)for(const row of byId.get(proposalId).rows){if(!acceptedRows.has(row.sourceRow))acceptedRows.set(row.sourceRow,[]);acceptedRows.get(row.sourceRow).push({...row,proposalId,viewId:byId.get(proposalId).viewId});}
  const conflicts=[];let acceptedCount=0;
  for(const [sourceRow,observations] of acceptedRows){
    if(conflicting(observations)){conflicts.push(sourceRow);continue;}
    rows[sourceRow]={...fuse(observations),state:2,normalEstimated:observations.some(r=>provenance.get(r.normalProvenanceId).kind==='estimated'),observations:observations.map(r=>({proposalId:r.proposalId,viewId:r.viewId,confidence:r.confidence,normalProvenanceId:r.normalProvenanceId,materialProvenanceId:r.materialProvenanceId}))};acceptedCount++;
  }
  const n=state.indices.length,normals=new Float32Array(n*3),linearAlbedo=new Float32Array(n*3),roughness=new Float32Array(n),metallic=new Float32Array(n),partIndex=new Float32Array(n),coverage=new Uint8Array(n),partIndices=new Map(state.doc.parts.map((p,i)=>[p.id,i]));partIndex.fill(-1);
  let covered=0,normalEstimatedRows=0,renderedCoveredRows=0;
  for(const row of rows)if(row){covered++;if(row.normalEstimated)normalEstimatedRows++;}
  for(let i=0;i<n;i++){const row=rows[state.indices[i]];if(!row)continue;normals.set(row.normal,i*3);linearAlbedo.set(row.albedo,i*3);roughness[i]=row.roughness;metallic[i]=row.metallic;partIndex[i]=partIndices.get(row.partId);coverage[i]=row.state;renderedCoveredRows++;}
  const diagnostics=freeze({totalRows:rows.length,renderedRows:n,baselineRows:state.doc.materials.length,coveredRows:covered,missingRows:rows.length-covered,proposalRows:allProposalRows.size,acceptedRows:acceptedCount,conflictRows:conflicts.length,conflictSourceRows:conflicts.sort((a,b)=>a-b).slice(0,1000),conflictListTruncated:conflicts.length>1000,renderedCoveredRows,coverageFraction:covered/rows.length,normalEstimatedRows,evidenceVerified:false,physicalValidation:false});
  const review={normals,linearAlbedo,roughness,metallic,partIndex,coverage,sourceIndices:state.indices.slice(),diagnostics,acceptedProposalIds:Object.freeze(accepted),source:state.source,sidecar:state.sidecar};
  REVIEWS.set(review,{bundle,accepted,rows});return review;
}

function sameArray(a,b){return a?.constructor===b.constructor&&a.length===b.length&&a.every((v,i)=>v===b[i]);}
function canonical(value){if(Array.isArray(value))return'['+value.map(canonical).join(',')+']';if(value&&typeof value==='object')return'{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}';return JSON.stringify(value);}
function lightingRecord(value){
  if(value===undefined)return null;
  record(value,'Lighting receipt',['model','mode','direction','color','intensity','ambient','display','minimumRoughness']);
  check(value.model==='lambert-ggx-direct-v1'&&value.display==='linear-clamp-srgb'&&value.minimumRoughness===MIN_GGX_ROUGHNESS,'Unsupported lighting convention.');
  check(['original','lit','albedo','roughness','metallic','normals','parts','coverage'].includes(value.mode),'Unsupported material display mode.');
  const direction=vector(value.direction,'Light direction',-1e6,1e6);check(Math.hypot(...direction)>1e-8,'Light direction is zero.');vector(value.color,'Linear light colour',0,1);finite(value.intensity,'Light intensity',0,32);finite(value.ambient,'Ambient fill',0,1);
  return JSON.parse(JSON.stringify(value));
}
export async function exportGaussianMaterialReview(bundle,review,{lighting}={}){
  const state=BUNDLES.get(bundle),saved=REVIEWS.get(review);check(state&&saved?.bundle===bundle,'Export requires this source’s current material review.');
  const recordedLighting=lightingRecord(lighting);
  const current=reviewGaussianMaterials(bundle,{acceptedProposalIds:saved.accepted});
  for(const key of ['normals','linearAlbedo','roughness','metallic','partIndex','coverage','sourceIndices'])check(sameArray(review[key],current[key]),'Material review buffers changed after evaluation. Recompute the review.');
  check(JSON.stringify(review.acceptedProposalIds)===JSON.stringify(saved.accepted),'Material acceptance changed after evaluation.');
  // Export newly recomputed rows; exposing a caller-editable JSON object must not expose the saved review's private rows.
  const sidecar={schema:'brainsnn.gaussian-material-review.v1',source:state.source,originalSidecar:state.sidecar,conventions:GAUSSIAN_MATERIAL_CONVENTIONS,parts:state.doc.parts,provenance:state.doc.provenance,acceptedProposalIds:saved.accepted,materials:REVIEWS.get(current).rows.filter(Boolean),diagnostics:current.diagnostics,inputDocument:state.doc};
  const sidecarBytes=encoder.encode(JSON.stringify(sidecar,null,2)+'\n');check(sidecarBytes.length<=MAX_GAUSSIAN_MATERIAL_BYTES,'Material review export exceeds its reopenable 64 MiB limit. Reduce the material record count.');
  const receipt={schema:'brainsnn.gaussian-material-receipt.v1',source:state.source,originalSidecar:state.sidecar,review:{sha256:await gaussianMaterialSha256(sidecarBytes),bytes:sidecarBytes.length},retainedRowIdsSha256:await gaussianMaterialSha256(encoder.encode(JSON.stringify(Array.from(state.indices)))),acceptedProposalIds:saved.accepted,diagnostics:current.diagnostics,lighting:recordedLighting,geometryChanged:false,materialModelExecuted:false,albedoRecovered:false,originalLightingRecovered:false,shadowRaysTraced:false,indirectLighting:false,physicalValidation:false,evidenceVerified:false,notes:['Authored and provided provenance are declarations, not independently authenticated measurements.','Material source SHA binds exact input bytes; sourceRow is the original zero-based Gaussian row.','Accepted consistent proposals are confidence-weighted per source row; conflicts retain baseline materials or remain unknown.','Light comparison uses direct Lambert/GGX with an optional constant diffuse fill, not environment lighting or path tracing.']};
  return {receipt,sidecar,receiptBytes:encoder.encode(JSON.stringify(receipt,null,2)+'\n'),sidecarBytes};
}

function direction(v,name){const a=vector(v,name,-1e12,1e12),n=Math.hypot(...a);check(n>1e-12,`${name} must be nonzero.`);return a.map(x=>x/n);}
export function linearToSRGB(value){finite(value,'Linear display channel');const x=clamp(value);return x<=.0031308?12.92*x:1.055*x**(1/2.4)-.055;}
/** Independent reference: one-sided Lambert + GGX, exact separable Smith and Schlick Fresnel. */
export function evaluateDirectGGX({normal,viewDirection,lightDirection,albedo,roughness,metallic,lightColor=[1,1,1],intensity=1,ambient=0}={}){
  const N=direction(normal,'Normal'),V=direction(viewDirection,'View direction'),L=direction(lightDirection,'Light direction'),base=vector(albedo,'Linear albedo',0,1),light=vector(lightColor,'Linear light colour',0,1);
  finite(roughness,'Perceptual roughness',0,1);finite(metallic,'Metallicity',0,1);finite(intensity,'Light intensity',0,32);finite(ambient,'Ambient fill',0,1);
  const dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0),nv=Math.max(0,dot(N,V)),nl=Math.max(0,dot(N,L));
  const result=base.map(x=>ambient*x*(1-metallic));if(nv<=0||nl<=0)return result;
  const sum=L.map((x,i)=>x+V[i]),hLength=Math.hypot(...sum);if(hLength<1e-12)return result;
  const H=sum.map(x=>x/hLength),nh=clamp(dot(N,H)),vh=clamp(dot(V,H));
  const alpha=Math.max(roughness,MIN_GGX_ROUGHNESS)**2,a2=alpha*alpha,denom=nh*nh*(a2-1)+1,D=a2/(Math.PI*denom*denom);
  const g1=x=>2*x/(x+Math.sqrt(a2+(1-a2)*x*x)),G=g1(nv)*g1(nl);
  for(let i=0;i<3;i++){const f0=.04*(1-metallic)+base[i]*metallic,F=f0+(1-f0)*(1-vh)**5,diffuse=(1-F)*(1-metallic)*base[i]/Math.PI,specular=D*G*F/Math.max(4*nv*nl,1e-8);result[i]+=(diffuse+specular)*light[i]*intensity*nl;}
  return result;
}
export const displayDirectGGX = options => evaluateDirectGGX(options).map(linearToSRGB);

/** Entirely authored fixed-geometry room: these values are not estimated from its baked DC colours. */
export async function makeAuthoredGaussianMaterials(){
  const parts=[{id:'floor',label:'Authored matte floor'},{id:'wall',label:'Authored plaster wall'},{id:'paint',label:'Authored painted panel'},{id:'metal',label:'Authored brass panel'}],rows=[],points=[];
  const add=(partId,position,normal,albedo,roughness,metallic)=>{const sourceRow=rows.length;rows.push({sourceRow,partId,normal,albedo,roughness,metallic,normalProvenanceId:'authored-normal',materialProvenanceId:'authored-material'});points.push([...position,Math.log(.075),Math.log(.075),Math.log(.03),1,0,0,0,3,...albedo.map(c=>(Math.min(1,c*.55+.12)-.5)/.28209479177387814)]);};
  for(let ix=0;ix<18;ix++)for(let iz=0;iz<15;iz++)add('floor',[-1.3+ix*.15,-.7,-.8+iz*.15],[0,1,0],[.30,.22,.13],.82,0);
  for(let ix=0;ix<18;ix++)for(let iy=0;iy<12;iy++)add('wall',[-1.3+ix*.15,-.6+iy*.15,-.9],[0,0,1],[.65,.67,.70],.9,0);
  for(let ix=0;ix<7;ix++)for(let iy=0;iy<8;iy++)add('paint',[-1.08+ix*.12,-.44+iy*.12,-.68],[0,0,1],[.12,.33,.42],.42,0);
  for(let ix=0;ix<7;ix++)for(let iy=0;iy<8;iy++)add('metal',[.25+ix*.12,-.44+iy*.12,-.66],[0,0,1],[.83,.56,.22],.2,1);
  const properties=['x','y','z','scale_0','scale_1','scale_2','rot_0','rot_1','rot_2','rot_3','opacity','f_dc_0','f_dc_1','f_dc_2'];
  const ply=['ply','format ascii 1.0','comment Independently authored material review room; no measured scale or recovered reflectance',`element vertex ${points.length}`,...properties.map(p=>'property float '+p),'end_header',...points.map(p=>p.join(' ')),''].join('\n');
  const sourceBytes=encoder.encode(ply),sourceName='authored-material-room.ply',sha256=await gaussianMaterialSha256(sourceBytes),observed=rows.filter(r=>r.partId==='paint');
  const proposal=(suffix,roughness)=>({id:'authored-view-'+suffix,viewId:'authored-view-'+suffix,label:'Authored material observation '+suffix,evidenceSha256:sha256,rows:observed.map(r=>({...r,roughness,materialProvenanceId:'authored-estimate',confidence:.8}))});
  const document={schema:GAUSSIAN_MATERIAL_SCHEMA,name:'Authored material room',source:{sha256,bytes:sourceBytes.byteLength,totalRows:rows.length},conventions:GAUSSIAN_MATERIAL_CONVENTIONS,parts,provenance:[{id:'authored-normal',kind:'authored',description:'Normals were explicitly assigned while authoring these surfaces; no covariance or model estimation.'},{id:'authored-material',kind:'authored',description:'Linear albedo and perceptual-roughness/metallicity are manually authored values independent of the baked DC display colours.'},{id:'authored-estimate',kind:'estimated',description:'Manually authored proposal fixtures for review and fusion. No VLM or image estimator ran; evidence hash refers to the authored source, not a camera observation.'}],materials:rows,proposals:[proposal('A',.40),proposal('B',.44),proposal('C-conflict',.95)]};
  return {sourceName,sourceBytes:sourceBytes.buffer,sidecarBytes:encoder.encode(JSON.stringify(document,null,2)+'\n')};
}
