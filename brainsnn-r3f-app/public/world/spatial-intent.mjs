/** Spatial instructions are drafts, not robot commands. All geometry is in the source map's Y-up metre frame. */
import {normalizeWorld, planningGate, routeWorld, RouteUnavailableError, numeric, clone, LIMITS} from './core.mjs';

export const INTENT_SCHEMA = 'brainsnn.spatial-intent.v1';
export const PREVIEW_SCHEMA = 'brainsnn.spatial-intent-preview.v1';
export const MAX_INTENT_BYTES = 64 * 1024;
const shaPattern = /^[a-f0-9]{64}$/;
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
function exact(v, keys, label) {
  if (!object(v) || Object.keys(v).length !== keys.length || keys.some(k=>!Object.hasOwn(v,k))) throw Error('Invalid '+label+' fields.');
}
function canonical(v) {
  if (Array.isArray(v)) return '['+v.map(canonical).join(',')+']';
  if (object(v)) return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';
  return JSON.stringify(v);
}
const bytes = value => new TextEncoder().encode(canonical(value));
async function digest(value) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes(value))), x=>x.toString(16).padStart(2,'0')).join('');
}
export async function spatialSourceSHA(world) { return digest(normalizeWorld(world)); }
export function spatialRobot(value) {
  if (!object(value)) throw Error('Choose a robot envelope.');
  return {width:numeric(value.width,.1,5,'Robot width'),depth:numeric(value.depth,.1,5,'Robot depth'),
    speed:numeric(value.speed,.01,3,'Robot speed'),margin:numeric(value.margin??.1,0,2,'Robot margin')};
}
function point(v, world) {
  exact(v,['x','z'],'floor point');
  return {x:numeric(v.x,0,world.width,'Point X'),z:numeric(v.z,0,world.depth,'Point Z')};
}
function instruction(v) {
  if (typeof v!=='string'||!v.trim()||v.length>2000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(v)) throw Error('Enter an instruction of 1–2,000 characters.');
  return v.trim();
}
function requireObject(world,id) {
  if (typeof id!=='string'||!id||id.length>160) throw Error('Select a source object.');
  const found=world.objects.find(o=>o.id===id);
  if (!found) throw Error('That object is absent from this map.');
  return found;
}
/** The external agent schema is intentionally closed: it cannot change source truth, review flags, or command hardware. */
export async function validateSpatialIntent(input, rawWorld) {
  const world=normalizeWorld(rawWorld);
  exact(input,['schema','sourceSha256','instruction','action','sketch'],'spatial intent');
  if (input.schema!==INTENT_SCHEMA||typeof input.sourceSha256!=='string'||!shaPattern.test(input.sourceSha256)) throw Error('Unknown spatial intent or source digest.');
  if (input.sourceSha256!==await spatialSourceSHA(world)) throw Error('This instruction belongs to another map revision.');
  if (!Array.isArray(input.sketch)||input.sketch.length>256) throw Error('Use at most 256 sketch points.');
  const sketch=input.sketch.map(p=>point(p,world));
  const a=input.action;
  if (!object(a)) throw Error('Choose a supported action.');
  let action;
  if (a.kind==='move-object') {
    exact(a,['kind','objectId','target'],'move action');
    const o=requireObject(world,a.objectId);
    if (o.kind!=='obstacle') throw Error('Unknown or keep-out regions cannot be moved.');
    action={kind:a.kind,objectId:o.id,target:point(a.target,world)};
  } else if(a.kind==='add-box') {
    exact(a,['kind','objectId','name','target','width','depth','height'],'box action');
    if(typeof a.objectId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(a.objectId))throw Error('Use a unique box ID with letters, numbers, underscore or dash.');
    if(world.objects.some(o=>o.id===a.objectId))throw Error('The box ID already exists.');
    if(world.objects.length>=LIMITS.objects)throw Error('The map has reached its object limit.');
    if(typeof a.name!=='string'||!a.name.trim()||a.name.length>80||/[\u0000-\u001f\u007f]/u.test(a.name))throw Error('Enter a box name of 1–80 characters.');
    action={kind:a.kind,objectId:a.objectId,name:a.name.trim(),target:point(a.target,world),
      width:numeric(a.width,.02,world.width,'Box width'),depth:numeric(a.depth,.02,world.depth,'Box depth'),height:numeric(a.height,.02,20,'Box height')};
  } else if (a.kind==='note-object') {
    exact(a,['kind','objectId'],'object annotation');
    action={kind:a.kind,objectId:requireObject(world,a.objectId).id};
  } else if (a.kind==='note-location') {
    exact(a,['kind','target'],'location annotation');
    action={kind:a.kind,target:point(a.target,world)};
  } else throw Error('Unsupported action. Only move, add-box and spatial annotations are accepted.');
  const valid={schema:INTENT_SCHEMA,sourceSha256:input.sourceSha256,instruction:instruction(input.instruction),action,sketch};
  if(bytes(valid).length>MAX_INTENT_BYTES) throw Error('Spatial intent exceeds the size limit.');
  return valid;
}
function overlap(a,b) {
  return a.x<b.x+b.w-1e-8&&a.x+a.w>b.x+1e-8&&a.z<b.z+b.d-1e-8&&a.z+a.d>b.z+1e-8;
}
function hypothesis(world, action) {
  const original=action.kind==='add-box'?null:requireObject(world,action.objectId);
  const shape=original??{id:action.objectId,name:action.name,w:action.width,d:action.depth,h:action.height,kind:'obstacle',note:'Proposed dimensioned box; not observed geometry.'};
  const moved={...shape,x:action.target.x-shape.w/2,z:action.target.z-shape.d/2};
  if (moved.x<0||moved.z<0||moved.x+moved.w>world.width||moved.z+moved.d>world.depth) throw Error('The proposed footprint extends beyond the map.');
  const conflict=world.objects.find(o=>o.id!==shape.id&&overlap(moved,o));
  if(conflict) throw Error('The proposed footprint overlaps '+conflict.name+'.');
  // Irregular observed floors need a separate full footprint/boundary review; do not infer geometry from a sketch.
  if (world.floor) throw Error('Moving objects on a custom floor boundary is not supported by this proposal tool. Review the placement in the geometry editor.');
  const next=clone(world);
  next.objects=original?next.objects.map(o=>o.id===original.id?moved:o):[...next.objects,moved];
  next.provenance='authored';
  next.mapReviewed=false;
  next.geometrySource={kind:'spatial-intent-proposal',name:'Hypothetical layout based on '+world.name,
    warnings:['Proposed object geometry; not observed site geometry.','Review dimensions and clearances before using this map.',...(world.geometrySource?.warnings??[])]};
  return normalizeWorld(next);
}
function route(world,robot,goal) {
  try { return {status:'routed',result:routeWorld(world,robot,goal)}; }
  catch(error) {if(error instanceof RouteUnavailableError) return {status:'unreachable',reason:error.message};throw error;}
}
/** Recompute from the reviewed source and one identical robot/goal. The candidate is never marked reviewed in the receipt. */
export async function previewSpatialIntent(rawWorld, input, robotInput, goalInput) {
  const world=normalizeWorld(rawWorld);
  const intent=await validateSpatialIntent(input,world),robot=spatialRobot(robotInput),goal=point(goalInput,world);
  const a=intent.action, o=a.objectId&&a.kind!=='add-box'?requireObject(world,a.objectId):null;
  const anchor=a.kind==='add-box'?{x:a.target.x,y:a.height/2,z:a.target.z,objectId:a.objectId}:a.kind==='note-location'?{x:a.target.x,y:0,z:a.target.z}:
    {x:o.x+o.w/2,y:o.h/2,z:o.z+o.d/2,objectId:o.id};
  let candidate=null,comparison=null;
  if(a.kind==='move-object'||a.kind==='add-box') {
    const gate=planningGate(world);if(gate)throw Error(gate);
    candidate=hypothesis(world,a);
    const before=route(world,robot,goal);
    // A what-if calculation on a detached, authored hypothesis, NOT a review or a field approval.
    const after=route({...candidate,mapReviewed:true},robot,goal);
    comparison={before,after,deltaMeters:before.status==='routed'&&after.status==='routed'?after.result.distance-before.result.distance:null};
  }
  const report={schema:PREVIEW_SCHEMA,intent,anchor,robot,goal,candidate,comparison,
    reviewStatus:'proposal-only',physicalClearanceVerified:false,hardwareCommandsIssued:false};
  return {...report,previewSha256:await digest(report)};
}
export async function verifySpatialPreview(rawWorld, receipt) {
  exact(receipt,['schema','intent','anchor','robot','goal','candidate','comparison','reviewStatus','physicalClearanceVerified','hardwareCommandsIssued','previewSha256'],'spatial preview');
  if(receipt.schema!==PREVIEW_SCHEMA||typeof receipt.previewSha256!=='string'||!shaPattern.test(receipt.previewSha256))throw Error('Unrecognized preview receipt.');
  const actual=await previewSpatialIntent(rawWorld,receipt.intent,receipt.robot,receipt.goal);
  if(canonical(actual)!==canonical(receipt)) throw Error('The preview does not reproduce from this map and intent.');
  return actual;
}

export const AGENT_CONTEXT_SCHEMA='brainsnn.spatial-agent-context.v1';
export const NOTES_SCHEMA='brainsnn.spatial-notes.v1';
export const MAX_SPATIAL_NOTES=24;
export const MAX_NOTES_BYTES=512*1024;
/** Explicit download only; includes the normalized source map and allowed actions, never credentials or raw capture bytes. */
export async function createSpatialAgentContext(rawWorld,robotInput,goalInput) {
  const world=normalizeWorld(rawWorld);
  return {schema:AGENT_CONTEXT_SCHEMA,sourceSha256:await spatialSourceSHA(world),frame:'right-handed-y-up',units:'m',
    world,robot:spatialRobot(robotInput),goal:point(goalInput,world),
    allowedActions:['note-object','note-location',...(!planningGate(world)&&!world.floor?['move-object',...(world.objects.length<LIMITS.objects?['add-box']:[])]:[])],
    hardwareCommandsAllowed:false,geometryReviewRequired:true};
}
export function emptySpatialNotes(sourceSha256) {
  if(typeof sourceSha256!=='string'||!shaPattern.test(sourceSha256))throw Error('Invalid notes source digest.');
  return {schema:NOTES_SCHEMA,sourceSha256,notes:[]};
}
/** Only annotations can enter the journal; every entry must independently reproduce from this exact map. */
export async function verifySpatialNotes(rawWorld, journal) {
  const world=normalizeWorld(rawWorld);
  exact(journal,['schema','sourceSha256','notes'],'spatial notes');
  if(journal.schema!==NOTES_SCHEMA||journal.sourceSha256!==await spatialSourceSHA(world))throw Error('Notes belong to another map revision.');
  if(!Array.isArray(journal.notes)||journal.notes.length>MAX_SPATIAL_NOTES)throw Error('Use at most '+MAX_SPATIAL_NOTES+' saved annotations.');
  if(bytes(journal).length>MAX_NOTES_BYTES)throw Error('Notes exceed the size limit.');
  const ids=new Set(),notes=[];
  for(const entry of journal.notes) {
    if(!['note-object','note-location'].includes(entry?.intent?.action?.kind))throw Error('Only annotations can be saved in spatial notes.');
    const verified=await verifySpatialPreview(world,entry);
    if(ids.has(verified.previewSha256))throw Error('Duplicate spatial annotation.');
    ids.add(verified.previewSha256);notes.push(verified);
  }
  return {...emptySpatialNotes(journal.sourceSha256),notes};
}
