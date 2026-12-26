import {mission,plan,importWorld,robots} from './model.mjs'
import {conditions} from './field.mjs'
import {preflight} from './preflight.mjs'
import {tabletopLabel} from './tabletop.mjs'
export const projectSchema='brainsnn.route-project.v1'
const copy=structuredClone
const snap=b=>{const {photo,...board}=b;return copy(board)}
const text=(v,n=160)=>typeof v==='string'?v.slice(0,n):''
function revision(b,settings,n,note){
 return {n,at:new Date().toISOString(),board:snap(b),conditions:conditions(settings),note,plays:[],checks:null,task:null,trace:null}
}
export const current=p=>p.versions.at(-1)
export function createProject(b,options={}){
 const {build=false,index=-2,shift=0,settings={},source=null,title=b.world.name,note='Starting layout'}=options
 return {schema:projectSchema,id:crypto.randomUUID(),title:text(title,70)||'Untitled project',build,index,shift,source,photo:b.photo||null,versions:[revision(b,settings,1,note)]}
}
export function boardFor(p,r=current(p)){
 return {...copy(r.board),...(p.photo?{photo:p.photo}:{})}
}
export function revise(p,b,settings,note){
 const prev=current(p),r=revision(b,settings,prev.n+1,note)
 if(JSON.stringify([r.board,r.conditions])===JSON.stringify([prev.board,prev.conditions]))return false
 p.versions.push(r)
 // Keep the original reference along with a bounded series of recent changes.
 if(p.versions.length>21)p.versions.splice(1,1)
 return true
}
export function check(b){
 const route=plan(b)
 if(!route.ok)return {ok:false,route,issues:[route.error],data:null}
 try{
  const data=mission(b)
  return {...preflight(data),data,route}
 }catch(e){return {ok:false,route,issues:[e.message],data:null}}
}
export async function digest(data){
 const bytes=new TextEncoder().encode(JSON.stringify(data,null,2))
 const hash=await crypto.subtle.digest('SHA-256',bytes)
 return Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('')
}
export function runRecord(pilot,b,mastery=''){
 const end=pilot.telemetry.at(-1),reached=pilot.status==='reached'
 return {at:new Date().toISOString(),status:pilot.status,stars:pilot.stars.size,starCount:b.stars.length,mastery,
   seconds:+pilot.time.toFixed(1),distance:+pilot.distance.toFixed(3),gap:Number.isFinite(pilot.minGap)?+pilot.minGap.toFixed(3):null,
   drops:pilot.events.filter(x=>x.type==='crate-drop').length,detours:pilot.events.filter(x=>x.type==='crate-replan').length,
   extras:pilot.ep?.extras?.map(({x0,z0,x1,z1,h})=>({x0,z0,x1,z1,h}))||[],
   zone:reached,parking:'unverified',handoff:'unconfirmed',speed:end?.speed_mps??null,
   offset:end?Math.hypot(end.x-b.goal.x,end.z-b.goal.z):null,
   path:pilot.trace.filter((_,i)=>i%Math.max(1,Math.ceil(pilot.trace.length/300))===0||i===pilot.trace.length-1).map(({x,z})=>[+x.toFixed(3),+z.toFixed(3)])}
}
export function summary(p){
 const r=current(p),b=r.board,ck=check(b),last=r.plays.at(-1),tests=r.checks?.runs||[]
 const good=tests.filter(t=>t.condition_exercised&&t.result==='reached').length
 const issues=[...ck.issues]
 if(last&&!last.zone)issues.push('Last game run ended with '+last.status+'.')
 for(const t of tests)if(!t.condition_exercised||t.result!=='reached')issues.push(t.name+' · '+(t.condition_exercised===false?'condition did not trigger':t.result))
 if(r.trace?.partial)issues.push('Trace coverage is incomplete.')
 else if(r.trace&&!r.trace.stops)issues.push('Reopen the trace to check the order of arrivals.')
 else if(r.trace?.stops&&!r.trace.stops.exchange)issues.push(r.trace.stops.message)
 if(r.trace&&!['project-revision','portable-parent'].includes(r.trace.binding))
   issues.push('Mission only. The trace does not establish the project revision or test conditions.')
 if(p.source?.needsGoal&&!p.goalConfirmed)issues.push('Confirm the destination on the map.')
 if(p.source?.needsGoal&&!p.goalConfirmed)ck.ok=false
 const robot=b.custom?.id||robots[b.bot]?.name
 return {robot,ck,good,tests,last,issues}
}
// Only carry bounded historical references across portable and team copies.
// The immediate route parent remains the only parent used for trace matching.
function originFor(source){
 const s=source?.kind==='portable'?source.origin:source
 if(!text(s?.id)||!text(s?.revision))return null
 const origin={id:text(s.id),revision:text(s.revision)}
 if(s.kind==='harbour')origin.kind='harbour'
 if(Number.isSafeInteger(s.version)&&s.version>0)origin.version=s.version
 if(text(s.task))origin.task=text(s.task,2000)
 if(text(s.sourceId))origin.sourceId=text(s.sourceId)
 for(const k of ['sha256','projectSha256'])if(typeof s[k]==='string'&&/^[a-f0-9]{64}$/.test(s[k]))origin[k]=s[k]
 return origin
}
export function draftFor(p){
 const {robot,ck,good,tests,last,issues}=summary(p),r=current(p),b=r.board,harbour=p.source?.kind==='harbour'
 const owner=harbour?'Owen Trask':''
 const item=harbour?'Verify Aisle 7 clearance, confirm the pallet position and record the measured opening for EX-3 before reviewing RT-1.':!ck.ok?'Inspect the blocked section and record a measured clearance and a route alternative.':issues.length?'Investigate '+issues[0]+' Record the change and repeat the affected test.':'Verify the route dimensions, parking position and delivery acknowledgement on site.'
 const task=(p.title+' · R'+r.n+' · '+item).slice(0,500)
 const origin=originFor(p.source)
 const lines=[p.title+' · '+p.id+' · R'+r.n,p.source?.id?'Source '+p.source.id+' / '+p.source.revision:null,r.note,
  origin?.kind==='harbour'?'Fictional warehouse exercise.':null,
  p.source?.kind==='portable'&&origin?'Imported history (unverified) · '+origin.id+' / '+origin.revision:null,
  origin?.sourceId?'Map '+origin.sourceId+' · '+(origin.sha256||'digest unavailable'):null,
  origin?.projectSha256?'World export · '+origin.projectSha256:null,
  robot+' · '+(b.stops.length+1)+(b.stops.length?' targets · ':' target · ')+(ck.route.ok?ck.route.distance.toFixed(2)+' m planned':'no clear route'),
  r.proposal?'Proposed change tested on a static copy. Zone reached in '+r.proposal.seconds+' s. Minimum gap '+r.proposal.gap+' m.':null,
  last?'Simulation '+(last.zone?'entered the goal zone':last.status)+' in '+last.seconds+' s. Minimum gap '+(last.gap??'unknown')+' m.':null,
  tests.length?good+' of '+tests.length+' simulated scenarios reached the zone with the condition active.':null,
  r.trace?'Trace '+r.trace.mode+' · runner '+r.trace.status+' · '+(r.trace.partial?'partial':'reported complete')+' · mission '+r.trace.sha256:null,
  r.trace?'Recording · '+(r.trace.traceSha256||'digest unavailable')+' · '+(r.trace.binding||'binding unknown'):null,
  ...issues,
  r.trace?.stops?.exchange?r.trace.stops.message:null,
  r.tabletop?tabletopLabel(r):null,
  origin?.task?'Source task (reference only) · '+origin.task:null]
 const suffix='\nSimulation assessment only. Parking and handoff remain unverified. No motion authorization.'
 return {task,sourceQuote:lines.filter(Boolean).join('\n').slice(0,4000-suffix.length)+suffix,owner:owner||null,location:null,due:null}
}
// Keep the generated evidence independent of the human-edited text. A saved
// draft may become historical without a layout edit, e.g. on another replay.
export function draftReview(p){
 const r=current(p),fresh=draftFor(p)
 const scenarios=r.checks?.runs?.map(t=>[t.name,t.result,t.condition_exercised,t.elapsed_s,t.min_clearance_m])
 const basis=JSON.stringify([p.id,r.n,r.plays.at(-1)?.at,r.conditions,scenarios,r.tabletop?.resultSha256,
   r.trace?.traceSha256,r.trace?.binding,fresh.task,fresh.sourceQuote])
 const stale=!!r.task&&r.draftBasis!==basis
 const draft=r.task&&!stale?r.task:fresh
 return {draft,basis,stale,status:stale?'refresh-required':r.task?'saved':'suggested'}
}
export function saveDraft(p,draft,basis){
 if(basis!==draftReview(p).basis)throw Error('Evidence changed. Reopen the draft to review the current source.')
 const r=current(p)
 r.task=copy(draft)
 r.draftBasis=basis
}
export function reportFor(p){
 const r=current(p),{ck,issues,robot,good,tests,last}=summary(p),review=draftReview(p)
 return {schema:'brainsnn.site-review.v1',motionAuthorized:false,project:{id:p.id,title:p.title,revision:r.n,source:p.source},createdAt:new Date().toISOString(),
   conditions:r.conditions,robot,mode:'simulation',planned_m:ck.route.ok?ck.route.distance:null,exportChecks:ck.ok,
   goals:ck.data?.goals||[...r.board.stops,r.board.goal],lastRun:last||null,proposal:r.proposal||null,scenarios:r.checks,activeConditionsReached:good,scenarioCount:tests.length,
   issues,parking:'unverified',handoff:'unconfirmed',tabletop:r.tabletop||null,tabletopLabel:r.tabletop?tabletopLabel(r):null,
   trace:r.trace,reviewDraft:review.draft,reviewDraftStatus:review.status,revisions:p.versions.map(v=>({n:v.n,note:v.note,at:v.at}))}
}
// A reopened portable project becomes a new simulation. Incoming evidence is
// readable as history but never used as the result of a local test or approval.
export function importLayout(raw){
 if(!raw?.world||!Array.isArray(raw.stops)||!Array.isArray(raw.stars)||raw.stars.length>3)throw Error('Invalid layout.')
 const b=importWorld({schema:'brainsnn.mission.v1',world:{...raw.world,provenance:'authored'},robot:raw.custom||{id:raw.bot},goals:[...raw.stops,raw.goal]})
 b.stars=raw.stars.map(({x,z})=>{
  if(!(Number.isFinite(x)&&Number.isFinite(z)&&x>=0&&z>=0&&x<=b.world.width&&z<=b.world.depth))throw Error('Star outside the floor.')
  return {x,z}
 })
 for(const o of b.world.objects)if(raw.world.objects.find(v=>v.id===o.id)?.locked===true)o.locked=true
 if(typeof raw.photo==='string'&&/^data:image\/jpeg;base64,[a-zA-Z0-9+/=]+$/.test(raw.photo)&&raw.photo.length<4*1024**2)b.photo=raw.photo
 return b
}
export function restoreProject(data){
 if(data?.schema!==projectSchema||!Array.isArray(data.versions)||!data.versions.length||data.versions.length>21)throw Error('Invalid route project history.')
 const versions=data.versions.map(v=>{
   const b=importLayout(v.board)
   if(!Number.isSafeInteger(v.n)||v.n<1||v.n>100000000)throw Error('Invalid revision number.')
   const rev=revision(b,v.conditions,v.n,text(v.note,220))
   rev.at=text(v.at,30);rev.imported=true
   if(v.task)rev.task={task:text(v.task.task,500),sourceQuote:text(v.task.sourceQuote,4000),owner:text(v.task.owner,250)||null,due:text(v.task.due,250)||null,location:null}
   const runs=Array.isArray(v.checks?.runs)?v.checks.runs.slice(0,5):[]
   rev.prior=text(v.prior,320)||[Array.isArray(v.plays)&&v.plays.length?'Last simulation '+text(v.plays.at?.(-1)?.status,45):'',...runs.map(t=>text(t.name,40)+' · '+text(t.result,30)),v.trace?'Trace '+text(v.trace.mode,15)+' · '+text(v.trace.status,30):''].filter(Boolean).join(' / ').slice(0,320)
   return rev
 })
 if(versions.some((r,i)=>i&&r.n<=versions[i-1].n))throw Error('Unexpected revision order.')
 const b=importLayout({...versions.at(-1).board,photo:data.photo})
 const source={id:text(data.id),revision:'R'+versions.at(-1).n,kind:'portable'}
 const origin=originFor(data.source)
 if(origin)source.origin=origin
 if(data.source?.needsGoal)source.needsGoal=true
 if(data.source?.robotMatched===false)source.robotMatched=false
 const p=createProject(b,{build:true,title:text(data.title,70),source})
 p.versions=versions
 return p
}
export function compareTrace(data,record,raw,p){
 let binding='mission-only'
 if(raw.project!==undefined&&p){
   if(!text(raw.project?.id)||!Number.isSafeInteger(raw.project.revision))throw Error('Invalid trace project reference.')
   const r=current(p)
   const parent=r.imported&&p.source?.kind==='portable'&&p.source.id===raw.project.id&&p.source.revision==='R'+r.n
   if((raw.project.id!==p.id&&!parent)||raw.project.revision!==r.n)throw Error('This trace belongs to another project or revision. Open the matching revision to inspect it.')
   binding=parent?'portable-parent':'project-revision'
 }
 const simulation=data&&{...data,source:'game',world:{...data.world,provenance:'authored'}}
 if(!data||JSON.stringify(data,null,2)!==raw.mission_json&&!(record.mode==='offline'&&JSON.stringify(simulation,null,2)===raw.mission_json))throw Error('This trace belongs to a different mission file. Return to the matching revision or replay this revision’s Mission JSON.')
 return {mode:record.mode,status:record.status,sha256:raw.sha256,traceSha256:record.traceSha256,binding,partial:record.partial,peak:record.peak,count:record.samples.length,stops:record.stops,at:new Date().toISOString()}
}
export function editor(storage=globalThis.indexedDB){
 let db
 function open(){
  if(!db)db=new Promise((yes,no)=>{
   const req=storage.open('brainsnn.projects',1)
   req.onupgradeneeded=()=>req.result.createObjectStore('projects',{keyPath:'id'})
   req.onsuccess=()=>yes(req.result);req.onerror=()=>no(req.error)
  })
  return db
 }
 async function action(verb,value){
   const conn=await open()
   return new Promise((yes,no)=>{
    const tx=conn.transaction('projects',verb==='put'||verb==='delete'?'readwrite':'readonly')
    const req=tx.objectStore('projects')[verb](value)
    tx.oncomplete=()=>yes(req.result);tx.onerror=tx.onabort=()=>no(tx.error)
   })
 }
 return {save:p=>action('put',copy(p)),load:id=>action('get',id),remove:id=>action('delete',id),
  list:async()=>(await action('getAll',undefined)).sort((a,b)=>b.modified-a.modified)}
}

// Keep canonical mission bytes in the portable project for offline tools only.
// Changing any visible floor or goal creates a new revision with no old evidence.
export async function portable(p){
 const data=copy(p),r=current(data),ck=check(r.board)
 delete data.lastTrace
 for(const v of data.versions)delete v.draftBasis
 data.motionAuthorized=false
 if(ck.ok&&(!data.source?.needsGoal||data.goalConfirmed)){
   const payload=copy(ck.data)
   // Portable copies always replay an authored version, including when an
   // observed map is open. Only the separate reviewed mission retains survey status.
   payload.source='game';payload.world.provenance='authored'
   data.replay={projectId:p.id,revision:r.n,sha256:await digest(payload),mission_json:JSON.stringify(payload,null,2)}
 }
 return data
}
