// Point membership is indexed into the exact ordered metric cloud used for fusion.
import {zipParts, unzip} from '../walk/walk-zip.mjs';
import {bimHash} from './bim-workbench.mjs';

const sha = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const label = s => typeof s === 'string' && s.trim().length > 0 && s.length <= 256;
const decisions = new Set(['candidate','accepted','dismissed']);
const maxReceiptBytes = 8 * 1024**2;
export const objectPalette = [[255,157,78],[83,219,191],[155,167,255],[253,118,139],[247,210,95],[94,196,249],[221,146,242],[143,215,122]];

export function validateInstances(report, source, points) {
  if (report?.schema !== 'brainsnn.semantic-instances.v1' || report.metricVerified !== false)
    throw Error('Choose a BrainSNN semantic instance receipt.');
  const bound = report.source;
  if (!source || !bound || !sha(bound.sourceSha256) || bound.sourceSha256 !== source.sourceSha256 ||
      !sha(bound.pointsSha256) || bound.pointsSha256 !== source.pointsSha256 || bound.pointCount !== points.length ||
      bound.units !== 'm' || bound.coordinateFrame !== 'right-handed-y-up')
    throw Error('This receipt belongs to a different source or point order.');
  if (!sha(bound.ledgerSha256) || !sha(bound.sourceArtifactSha256) ||
      !sha(report.maskInput?.sha256) || !label(report.maskInput.producer))
    throw Error('The receipt is missing its camera, mask or reconstruction provenance.');
  if (!Array.isArray(report.instances) || report.instances.length > 256) throw Error('Invalid object list.');
  const owners = new Int16Array(points.length).fill(-1), ids = new Set();
  let assigned = 0;
  for (const [i,object] of report.instances.entries()) {
    if (!label(object?.id) || ids.has(object.id) || !label(object.label)) throw Error('Invalid or repeated object identity.');
    ids.add(object.id);
    if (!Array.isArray(object.views) || object.views.length < 2 || object.views.length > 64) throw Error('An object needs two or more distinct camera views.');
    const frames = new Set();
    for (const view of object.views) {
      if (!label(view?.frameId) || !label(view.maskId) || !sha(view.imageSha256) || frames.has(view.frameId)) throw Error('Invalid camera or mask reference.');
      frames.add(view.frameId);
    }
    const indices = object.pointIndices;
    if (!Array.isArray(indices) || indices.length < 3 || indices.length > points.length) throw Error('Invalid object point membership.');
    const min = [Infinity,Infinity,Infinity], max = [-Infinity,-Infinity,-Infinity];
    for (const id of indices) {
      if (!Number.isSafeInteger(id) || id < 0 || id >= points.length || owners[id] !== -1) throw Error('Point assignments must be exclusive, valid original rows.');
      owners[id] = i;
      assigned++;
      for (let axis=0;axis<3;axis++) {
        min[axis] = Math.min(min[axis],points[id][axis]);
        max[axis] = Math.max(max[axis],points[id][axis]);
      }
    }
    for (const [key,values] of [['min',min],['max',max]]) {
      if (!Array.isArray(object.bounds?.[key]) || object.bounds[key].length !== 3 ||
          values.some((v,axis)=>!Number.isFinite(object.bounds[key][axis]) || Math.abs(v-object.bounds[key][axis])>1e-6))
        throw Error('Object bounds disagree with the original rows.');
    }
  }
  if (report.unassignedCount !== points.length-assigned) throw Error('Unassigned point count is inconsistent.');
  return owners;
}

export function semanticReview(receiptSha256, source, statuses) {
  return {schema:'brainsnn.semantic-review.v1',sourceSha256:source.sourceSha256,pointsSha256:source.pointsSha256,
    receiptSha256,metricVerified:false,decisions:[...statuses].map(([id,status])=>({id,status}))};
}

export function validateDecisions(review, receiptSha256, report) {
  if (review?.schema !== 'brainsnn.semantic-review.v1' || review.metricVerified !== false || review.receiptSha256 !== receiptSha256 ||
      review.sourceSha256 !== report.source.sourceSha256 || review.pointsSha256 !== report.source.pointsSha256 ||
      !Array.isArray(review.decisions) || review.decisions.length > report.instances.length) throw Error('Review decisions do not match this receipt.');
  const ids = new Set(report.instances.map(object=>object.id)), statuses = new Map();
  for (const decision of review.decisions) {
    if (!decision || !ids.has(decision.id) || statuses.has(decision.id) || !decisions.has(decision.status))
      throw Error('Invalid or repeated decision.');
    statuses.set(decision.id,decision.status);
  }
  return statuses;
}

const parse = bytes => JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
export async function readSemanticFile(file, source, points) {
  if (!file?.size || file.size > maxReceiptBytes + 128*1024) throw Error('Choose an instance file or review ZIP of up to 8 MiB.');
  let bytes = new Uint8Array(await file.arrayBuffer()), reviewBytes;
  if (/\.zip$/i.test(file.name)) {
    const entries = await unzip(bytes,{maxBytes:maxReceiptBytes+128*1024,maxEntries:2});
    const files = new Map(entries.map(({name,data})=>[name,data]));
    bytes=files.get('instances.json'); reviewBytes=files.get('review.json');
    if (!bytes || !reviewBytes || reviewBytes.byteLength>128*1024) throw Error('Review ZIP needs instances.json and review.json.');
  }
  if (bytes.byteLength>maxReceiptBytes) throw Error('Semantic instance receipt exceeds the 8 MiB import limit.');
  const report = parse(bytes), owners = validateInstances(report,source,points);
  const receiptSha256 = await bimHash(bytes);
  const statuses = reviewBytes ? validateDecisions(parse(reviewBytes),receiptSha256,report) : new Map();
  return {report,owners,receiptSha256,bytes,statuses};
}

export function semanticArchive(data, source) {
  const review = semanticReview(data.receiptSha256,source,data.statuses);
  return new Blob(zipParts([{name:'instances.json',data:data.bytes},{name:'review.json',data:JSON.stringify(review,null,2)}]),{type:'application/zip'});
}

export async function readSemanticMasks(file, report) {
  if (!file || file.size > 16*1024**2) throw Error('Choose the original frame masks JSON of up to 16 MiB.');
  const bytes = await file.arrayBuffer();
  if (await bimHash(bytes)!==report.maskInput.sha256) throw Error('The mask file differs from the input used for this fusion.');
  const value=parse(bytes);
  if (value?.schema!=='brainsnn.frame-masks.v1' || value.ledgerSha256!==report.source.ledgerSha256 ||
      value.producer!==report.maskInput.producer || !Array.isArray(value.frames) || value.frames.length>64)
    throw Error('Invalid mask input or camera ledger identity.');
  const frames=new Map();
  for (const frame of value.frames) {
    if (!label(frame?.frameId) || !sha(frame.imageSha256) || frames.has(frame.frameId) ||
        !Number.isInteger(frame.width) || !Number.isInteger(frame.height) || Math.min(frame.width,frame.height)<1 ||
        frame.width*frame.height>24_000_000 || !Array.isArray(frame.instances)) throw Error('Invalid mask frame.');
    frames.set(frame.frameId,frame);
  }
  return frames;
}

// Write only the referenced instance's original flattened RLE spans into a transparent plane.
export function maskPixels(frames, view, size, rgb) {
  const frame=frames?.get(view.frameId);
  const mask=frame?.instances.find(m=>m.id===view.maskId);
  if (!mask || frame.imageSha256!==view.imageSha256 || frame.width!==size[0] || frame.height!==size[1] ||
      !Array.isArray(mask.runs) || mask.runs.length>frame.width*frame.height) throw Error('The mask does not match this camera image.');
  const pixelCount=frame.width*frame.height;
  const rgba=new Uint8ClampedArray(pixelCount*4);
  let end=0;
  for (const run of mask.runs) {
    if (!Array.isArray(run) || run.length!==2 || !run.every(Number.isSafeInteger) ||
        run[0]<end || run[1]<=0 || run[0]+run[1]>pixelCount) throw Error('Invalid pixel run in the source mask.');
    end=run[0]+run[1];
    for(let i=run[0]*4;i<end*4;i+=4) {
      rgba[i]=rgb[0];rgba[i+1]=rgb[1];rgba[i+2]=rgb[2];rgba[i+3]=135;
    }
  }
  return rgba;
}
