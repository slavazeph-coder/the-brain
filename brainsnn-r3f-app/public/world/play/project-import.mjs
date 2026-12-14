// Offline bridge from World Projects. A digest checks file consistency only.
// No credentials, approvals, retained media or external download paths cross into play.
import {importWorld, robots} from './model.mjs'
import {ROBOTS, SCHEMA} from '../core.mjs'

export const PROJECT_IMPORT_BYTES=32*1024*1024
const inlineLimit=512*1024
const mapTypes=new Set([SCHEMA,'brainsnn.workspace-snapshot.v1','brainsnn.mission.v1'])
const idPattern=/^[a-z][a-z0-9_-]{7,63}$/
const validId=s=>typeof s==='string'&&idPattern.test(s)
const validText=(s,max)=>typeof s==='string'&&s.trim()&&s.length<=max
const digestPattern=/^[a-f0-9]{64}$/
const ok=(condition,message)=>{if(!condition)throw Error(message)}
const badSize='Project export too large. Export the individual map from World Builder.'
const encoder=new TextEncoder()
async function sha256(bytes){
 const hash=await globalThis.crypto.subtle.digest('SHA-256',bytes)
 return Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('')
}

// Same serialization as worldProjectStore.js, with explicit depth and complexity limits.
function canonical(value){
 let remaining=500000,chars=PROJECT_IMPORT_BYTES
 function visit(v,depth){
  ok(depth<48&&--remaining>=0,'Project export nesting or record count exceeds the import limits.')
  if(v===null||typeof v!=='object'){
   ok(['string','number','boolean'].includes(typeof v)||v===null,'Invalid JSON value.')
   ok(typeof v!=='number'||Number.isFinite(v),'Invalid project number.')
   const s=JSON.stringify(v)
   ok((chars-=s.length)>=0,badSize)
   return s
  }
  if(Array.isArray(v))return '['+v.map(item=>visit(item,depth+1)).join(',')+']'
  const keys=Object.keys(v)
  ok(keys.length<=2048,badSize)
  return '{'+keys.sort().map(k=>visit(k,depth+1)+':'+visit(v[k],depth+1)).join(',')+'}'
 }
 const bytes=encoder.encode(visit(value,0))
 ok(bytes.byteLength<=PROJECT_IMPORT_BYTES,badSize)
 return bytes
}

function indexed(records,limit,label){
 ok(Array.isArray(records)&&records.length<=limit,'Invalid project '+label+' list.')
 const map=new Map()
 for(const item of records){
  ok(validId(item?.id)&&!map.has(item.id),'Invalid or duplicate project '+label+' ID.')
  map.set(item.id,item)
 }
 return map
}

async function readMap(item){
 if(item.storage_kind==='object'||item.data_base64===null)return null
 if(!/\.json$/i.test(item.name)&&!/^application\/(?:[^;]+\+)?json(?:;|$)/i.test(item.media_type))return null
 const s=item.data_base64
 ok(Number.isSafeInteger(item.bytes)&&item.bytes>0&&item.bytes<=inlineLimit&&typeof s==='string'&&s.length===4*Math.ceil(item.bytes/3),'Check map length. Each embedded map is limited to 512 KiB.')
 let binary
 try{binary=atob(s)}catch{throw Error('Invalid base64 map data.')}
 ok(binary.length===item.bytes&&btoa(binary)===s,'Invalid base64 map length or encoding.')
 const bytes=Uint8Array.from(binary,c=>c.charCodeAt(0))
 ok(digestPattern.test(item.sha256)&&await sha256(bytes)===item.sha256,'The embedded map failed its SHA-256 check. Export again.')
 let doc
 try{doc=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))}catch{throw Error('An embedded JSON source could not be decoded. Export a valid UTF-8 map.')}
 return mapTypes.has(doc?.schema)?doc:null
}

function buildBoard(doc,revision){
 const mission=doc.schema==='brainsnn.mission.v1'
 const snapshot=doc.schema==='brainsnn.workspace-snapshot.v1'
 const world=doc.schema===SCHEMA?doc:doc.world
 ok(world?.schema===SCHEMA,'The selected source needs a World v1 map.')
 ok(world.provenance==='observed'||world.provenance==='authored','Use a reviewed observed or authored map. Generated geometry cannot be used for routing.')
 ok(!mission||(doc.motionAuthorized===false&&Array.isArray(doc.goals)&&doc.goals.length&&doc.robot?.width!=null),'Export an offline mission with an explicit robot and goal.')
 const model=revision.robot.model.trim().toLowerCase()
 const known=Object.entries({...robots,...ROBOTS}).find(([id,r])=>model===id||model===r.name.toLowerCase())
 const profile=doc.robot
 if(snapshot&&profile!=null)ok(profile.width!=null&&profile.depth!=null&&profile.speed!=null&&profile.margin!=null,'The snapshot has an incomplete robot profile.')
 const hint=doc.robotCapability?.id||profile?.id||known?.[0]||'workspace'
 const id=typeof hint==='string'&&/^[A-Za-z0-9_-]{1,48}$/.test(hint)?hint:'workspace'
 const robot=profile&&snapshot?{...profile,id}:mission?profile:known?{...known[1],id:known[0],margin:revision.robot.margin_m??known[1].margin??.1}:undefined
 const matchesName=[robot?.id,robot?.name].some(n=>typeof n==='string'&&n.toLowerCase()===model)
 const robotMatched=!!robot&&matchesName&&
  (revision.robot.width_m==null||revision.robot.width_m===robot.width)&&
  (revision.robot.margin_m==null||revision.robot.margin_m===robot.margin)
 // Preserve the original planning gate, then fork the normalized map for simulation.
 // Empty goals cause importWorld to place a visible starter pad for user confirmation.
 const board=importWorld({schema:'brainsnn.mission.v1',world,robot,goals:mission?doc.goals:[]})
 for(const o of board.world.objects){const raw=world.objects.find(item=>item.id===o.id);if(raw?.locked||raw?.fixed||raw?.movable===false)o.locked=true}
 board.survey=false
 board.world.provenance='authored'
 return {board,robotMatched,needsGoal:!mission}
}

export async function importProject(data){
 ok(data?.schema==='brainsnn.project-export.v2','Choose a World Projects v2 export.')
 ok(globalThis.crypto?.subtle,'Open this page over HTTPS or localhost to verify the project.')
 const {integrity,...payload}=data
 ok(integrity?.algorithm==='sha256'&&integrity.canonicalization==='sorted-object-keys-v1'&&digestPattern.test(integrity.sha256),'Export a project with its SHA-256 integrity record.')
 ok(await sha256(canonical(payload))===integrity.sha256,'Project SHA-256 mismatch. Download a fresh export from Saved projects.')
 const {project:p,sources}=payload
 ok(validId(p?.id)&&validText(p.title,160)&&Number.isSafeInteger(p.version)&&p.version>0,'Invalid project identity or version.')
 const revision=indexed(p.revisions,1000,'revision').get(p.current_as_is_revision_id)
 ok(revision?.kind==='as_is','Set the current as-is revision in Saved projects and export again.')
 ok(validText(revision.task?.goal,2000)&&validText(revision.robot?.model,160)&&validText(revision.label,160),'The current revision needs a title, robot model and task.')
 const selected=revision.source_ids
 ok(Array.isArray(selected)&&selected.length&&selected.length<=32&&selected.every(validId)&&new Set(selected).size===selected.length,'Check the sources linked to the current revision.')
 const items=indexed(sources,128,'source')
 let chosen
 for(const id of selected){
  const item=items.get(id)
  ok(item,'The current revision references a missing source. Export the complete project.')
  const doc=await readMap(item)
  if(!doc)continue
  ok(!chosen,'Multiple maps are linked to this revision. Import a single map or retain one map per revision.')
  chosen={item,doc}
 }
 ok(chosen,'Link one embedded World map, workspace snapshot or offline mission to the current revision. External files are never downloaded.')
 const {item,doc}=chosen
 const {board,robotMatched,needsGoal}=buildBoard(doc,revision)
 return {board,source:{id:p.id,revision:revision.id,version:p.version,title:p.title,task:revision.task.goal,robot:revision.robot.model,label:revision.label,
  sourceId:item.id,sha256:item.sha256,projectSha256:integrity.sha256,robotMatched,needsGoal}}
}
