import {openSignal} from './signal-ui.mjs'
import {writeSpace} from '../space.mjs'
import {normalizeWorld} from '../core.mjs'
import {takeCapture,captureHref} from './capture.mjs'
import {openRoom} from './room.mjs'
import {openTabletop,tabletopLabel} from './tabletop.mjs'
import {cloudProjects} from './cloud.mjs'
import {canOpenGrace,openGraceDraft} from './grace.mjs'
import {icon as I} from './icons.mjs'
import {plan,robots,importWorld} from './model.mjs'
import {createProject,current,revise,check,editor,summary,draftFor,draftReview,saveDraft,reportFor,boardFor,compareTrace,projectSchema,restoreProject,importLayout,portable} from './project.mjs'
import {harbour} from './harbour.mjs'
import {endless} from './endless.mjs'
import {importProject,PROJECT_IMPORT_BYTES} from './project-import.mjs'
import {trials} from './lab.mjs'

const fmt=(v,u='',n=2)=>Number.isFinite(v)?v.toFixed(n)+u:'–'
const code=n=>'R'+n
const priorLabel=v=>v?.imported?'Imported record':'Simulation'
const image=(b,points,focus='')=>{
 const w=b.world,k=Math.min(385/w.width,201/w.depth),x=a=>211+(a-w.width/2)*k,y=a=>117+(a-w.depth/2)*k
 const pair=p=>Array.isArray(p)?[x(p[0]),y(p[1])]:[x(p.x),y(p.z)]
 return '<svg class="planGraphic" viewBox="0 0 422 234" role="img" aria-label="Floor layout, start, stops and destination">'+
 '<polygon points="'+(w.floor||[[0,0],[w.width,0],[w.width,w.depth],[0,w.depth]]).map(pair).join(' ')+'" fill="#132838" stroke="#496075"/>'+
 w.objects.map(o=>'<rect rx="2" x="'+x(o.x)+'" y="'+y(o.z)+'" width="'+o.w*k+'" height="'+o.d*k+'" fill="'+(o.id===focus||o.id==='OBJ-PAL7'?'#ffb35b':o.locked||o.kind!=='obstacle'?'#de7661':'#54758c')+'" stroke="#0e1d2d"/>').join('')+
 (points?.length?'<polyline points="'+points.map(pair).join(' ')+'" fill="none" stroke="#68eeeb" stroke-linecap="round" stroke-linejoin="round" stroke-width="3.5"/>':'')+
 [w.start,...b.stops,b.goal].map((q,i)=>'<circle cx="'+x(q.x)+'" cy="'+y(q.z)+'" r="8" stroke="#071927" fill="'+(i===0?'#7cedfa':i===b.stops.length+1?'#70f1ac':'#ffcc76')+'"/><text x="'+x(q.x)+'" y="'+(y(q.z)+3.6)+'" text-anchor="middle" fill="#061724" font-size="10" font-weight="bold">'+(!i?'S':i===b.stops.length+1?'G':i)+'</text>').join('')+'</svg>'
}

export function workspace(ui){
 const {$,show,btn,esc,download,notify,board,state,activate}=ui
 const db=editor(),modal=$('modal'),storageKey='brainsnn.worldgame.active'
 let p=createProject(board(),{index:0,settings:state.conditions}),worker=null,suggestion=null,saveCount=0,local=true,seq=0
 const rev=()=>current(p)
 const cloud=cloudProjects({panel,btn,esc,getProject:()=>p,mount,review})
 const roomTools={panel,start,download,board,applyRoom:(b,note)=>{
   revise(p,b,state.conditions,note)
   p.build=false
   mount(p)
 }}
 const sub=(title,description,icon,key,on=false)=>btn(key,I(icon,22)+'<span class="info">'+esc(title)+'<small>'+esc(description)+'</small></span>','entry spaceEntry'+(on?' selected':''))
 const actions=(...labels)=>'<div class="actions">'+labels.join('')+'</div>'
 const action=(key,title,icon)=>btn(key,title,'primary',icon)
 const link=(key,title,icon)=>btn(key,title,'link',icon)
 const badge=()=>esc(p.title)+' &nbsp; / &nbsp; '+code(rev().n)
 const strip=()=>'<div class="rail">'+['projects','trial','review','task','transfer'].map((key,i)=>btn(key,['Projects','Tests','Review','Grace','API & SDK'][i],'railLink')).join('')+'</div>'
 function panel(title,body,cat=badge(),cl=''){
   show(title,body,cat)
   modal.className='space '+cl
 }
 function end(){worker?.terminate();worker=null;seq++}
 function status(){
   if($('savedstate'))$('savedstate').textContent=local?saveCount?'Saving…':'Saved on device':'Export to keep'
 }
 function save(){
   p.modified=Date.now();saveCount++;status()
   const thisId=p.id
   db.save(p).then(()=>{
     if(thisId===p.id){local=true;try{localStorage.setItem(storageKey,thisId)}catch{}}
   }).catch(()=>{if(thisId===p.id){local=false;notify('Local save unavailable. Use Export project to keep a copy.',5000)}}).finally(()=>{saveCount--;status()})
 }
 function mount(v,saveNow=true){
   p=v;suggestion=null
   activate(p,boardFor(p),rev().conditions)
   if(saveNow)save()
 }
 async function boot(){
   try{
     const incoming=await takeCapture()
     if(incoming){ start(incoming.board,incoming.options);return review() }
   }catch(error){
     mount(p,false)
     return problem(error.message)
   }
   const demo=new URL(location.href).searchParams.get('demo')
   if(['harbour','cargo','projects','room','sdk','team','signal'].includes(demo)){
     window.history.replaceState(null,'',location.pathname)
     if(['harbour','cargo'].includes(demo))return actionFor(demo==='cargo'?'drill':'harbour')
   }
   try{const id=localStorage.getItem(storageKey),last=id&&await db.load(id)
    if(last?.schema===projectSchema)mount(last,false);else mount(p)
   }catch{mount(p)}
   if(demo==='signal')openSignal({panel,start,download})
   if(demo==='projects')projects()
   if(demo==='room')openRoom(roomTools)
   if(demo==='team')cloud.open()
   if(demo==='sdk')document.querySelector('[data-act="transfer"]')?.click()
 }
 function start(b,options={}){mount(createProject(b,{settings:state.conditions,...options}))}
 function edit(note){
   const changed=revise(p,board(),state.conditions,note)
   if(changed){suggestion=null;save()}
   return changed
 }
 function mode(build){p.build=build;mount(p)}
 function runSaved(record){
   rev().plays=[...rev().plays.slice(-5),record]
   save()
 }
 function projects(){
  panel('Projects','<div class="spaceFocus">'+image(board(),state.result.ok?state.result.route:null)+'<div><div class="miniTag" id="savedstate"></div><h3>'+esc(p.title)+'</h3><p>'+esc(board().custom?.id||robots[board().bot].name)+' · '+(board().stops.length+1)+(board().stops.length?' targets · ':' target · ')+code(rev().n)+'</p>'+actions(btn('cloud','Team projects','secondary sm','FolderOpen'),btn('rename','Rename','secondary sm','PenLine'),btn('bundle','Export project','secondary sm','Download'))+'</div></div>'+
  '<div class="projectChoices">'+sub('Test my site','Import a project, trace a plan or create a floor','ScanLine','site')+sub('Play a mission','Choose a shift or play this layout','Gamepad2','missions')+
  sub('Living room','Design a route through the furniture','Box','room')+sub('World Builder','Open this floor in the 3D workspace','Layers','openInBuilder')+'</div>'+
  '<h3>Shared examples</h3><div class="projectChoices">'+sub('Lost Signal','Find your floor and time a crossing','ScanLine','signal')+sub('Harbour Road','XIO Connect · Clear Aisle 7','Warehouse','harbour')+sub('Cargo drill','Shift 22 · Test a blocked lane','Package','drill')+'</div>'+
  '<h3>On this device</h3><div class="entries" id="projectList"></div>'+
  actions('<a class="link" href="/" target="_top">BrainSNN home</a>',link('timeline','Revision history','Clock3'),link('library','Saved layouts','FolderOpen'),link('more','More tools','Boxes')),'BrainSNN World')
  status()
  const target=$('projectList')
  db.list().then(rows=>{
    if(!target.isConnected)return
    target.innerHTML=rows.map(v=>'<div class="row">'+sub(v.title,code(current(v).n)+' · '+new Date(v.modified).toLocaleString(),v.id===p.id?'Check':'Layers','load:'+v.id,v.id===p.id)+(v.id!==p.id?btn('forget:'+v.id,'','icon','Trash2','aria-label="Delete project"'):'')+'</div>').join('')||'<p>New projects appear here after saving.</p>'
  }).catch(()=>target.textContent='Device storage unavailable. You can still export the project.')
 }
 function builder(){
   panel('Open this floor in World Builder',
    '<p>Use '+esc(p.title)+' · '+code(rev().n)+' as the working map in this tab. This replaces the tab’s current working map. Saved projects are unchanged.</p>'+
    '<p class="small">Only the floor, objects and starting point travel with you. This copy is for simulation. Your photos, test results and private drafts stay in the project.</p>'+
    actions(action('sendFloor','Open in World Builder','Layers'),link('projects','Cancel','FolderOpen')))
 }
 function sendFloor(){
   try{
     const {width,depth,objects,start,floor}=board().world
     const world=normalizeWorld({schema:'brainsnn.world.v1',name:p.title,width,depth,objects,start,floor,
       provenance:'authored',scaleReviewed:true,mapReviewed:true,
       geometrySource:{kind:'game',name:p.id+' / '+code(rev().n),warnings:['Authored simulation copy. Confirm physical dimensions separately.']}})
     if(!writeSpace(world,{source:'workspace'}))throw Error('This tab cannot store the floor. Export the project instead.')
     window.top.location.assign('/world/')
   }catch(error){problem(error.message)}
 }
 function site(){
   panel('Test my site','<p>Bring a floor into the same workspace as the game, route tests and robot tools.</p><div class="entries">'+
   sub('Import a project or map','World Projects v2, route project, mission, game layout or World v1 JSON','FileJson','import')+
   sub('Trace a floor plan','Set the scale of a JPG, PNG or WebP and draw its walls','Image','photo')+
   sub('Create a floor','Start from a blank measured rectangle','Box','new')+
   sub('Try Harbour Road','Use the XIO Connect example with a blocked pallet','Warehouse','harbour')+
   '</div><p class="small">Have phone photos or a walkthrough? <a href="'+captureHref+'" target="_top">Open BrainSNN capture</a>. Propose a map, review its scale and obstacles, then open Map options and choose Play this map.</p>'+actions(btn('projects','Projects','secondary','FolderOpen')),'BrainSNN World')
 }
 async function loadFile(f){
  if(f.size>PROJECT_IMPORT_BYTES)throw Error('Choose a file up to 32 MiB.')
  const data=JSON.parse(await f.text())
  if(data.schema==='brainsnn.room-design.draft1')return openRoom(roomTools,data)
  if(data.schema===projectSchema){mount(restoreProject(data));return review()}
  if(data.schema==='brainsnn.project-export.v2'){
    const v=await importProject(data)
    start(v.board,{build:true,settings:{},title:v.source.title,source:v.source,note:'Imported World revision '+v.source.revision})
    return review()
  }
  if(data.schema==='brainsnn.robot-trace.v1'){if(f.size>5*1024**2)throw Error('Select a trace under 5 MiB.');return ui.trace(data)}
  if(data.motionAuthorized===true)throw Error('Choose an offline mission.')
  if(data.schema!=='brainsnn.game-layout.v1'&&f.size>2*1024**2)throw Error('Choose a map under 2 MiB.')
  const b=data.schema==='brainsnn.game-layout.v1'?importLayout(data.board):importWorld(data)
  for(const o of b.world.objects){const raw=(data.world||data).objects?.find(item=>item.id===o.id);if(raw?.locked||raw?.fixed||raw?.movable===false)o.locked=true}
  start(b,{build:true,settings:{},source:{kind:'map',needsGoal:data.schema==='brainsnn.world.v1'},note:'Imported '+data.schema})
  if(p.source.needsGoal)return review()
  notify(b.survey?'Survey loaded for local review. Set a destination.':'Imported into a new project.')
 }
 function history(){
  const versions=[...p.versions].reverse()
  panel('Revision history','<p>Restore a previous layout as a new simulation revision. Results and drafts stay with the layout that produced them.</p><div class="entries">'+versions.map((r,i)=>{
    const x=r.plays.at(-1),info=[r.board.custom?.id||robots[r.board.bot].name,x?fmt(x.seconds,' s',1)+' · '+x.status:'',r.checks?'5 tests':'',r.task?'Grace draft':'',r.trace?'Trace':''].filter(Boolean).join(' · ')
    return sub(code(r.n)+' · '+r.note,info,'Layers','detail:'+r.n,!i)
  }).join('')+'</div><p class="small">Includes the original and up to 20 recent revisions. This project is saved in this browser. Export a copy to take it with you.</p>'+actions(btn('review','Current review'),btn('bundle','Export project','primary','Download')))
 }
 function detail(n){
   const r=p.versions.find(v=>v.n===n)
   if(!r)return history()
   const b=r.board,pp=plan(b),last=r.plays.at(-1)
   panel(code(n)+' · '+r.note,image(b,last?.path||(pp.ok?pp.route:null))+
     '<p>'+esc(b.custom?.id||robots[b.bot].name)+' · '+(pp.ok?fmt(pp.distance,' m planned'):'Blocked')+' · '+esc(r.conditions.surface)+'</p>'+
     (r.prior?'<p class="small">Imported history · '+esc(r.prior)+'</p>':'')+
     (r.proposal?'<p class="small">Proposal from R'+r.proposal.from+' · '+fmt(r.proposal.seconds,' s to zone',1)+' · '+fmt(r.proposal.gap,' m minimum gap',3)+'</p>':'')+
     (last?'<p class="small">Last game · '+esc(last.status)+' · '+fmt(last.seconds,' s')+' · '+fmt(last.gap,' m gap')+'</p>':'')+
     (r.checks?r.checks.runs.map(t=>'<p class="small">'+esc(t.name)+' · '+esc(t.condition_exercised===false?'No trigger':t.result)+'</p>').join(''):'')+
     (r.task?'<p class="small">Grace draft · '+esc(r.task.task)+'</p>':'')+(r.trace?'<p class="small">Trace · '+esc(r.trace.mode)+' · '+esc(r.trace.status)+'</p>':'')+
     actions(btn('timeline','All revisions'),n!==rev().n?action('restore:'+n,'Restore as copy','RotateCcw'):action('review','Open review','ClipboardList')),priorLabel(r),'detail')
 }
 function restore(n){
   const r=p.versions.find(v=>v.n===n)
   if(!r)return
   const b=boardFor(p,r);b.survey=false;b.world.provenance='authored'
   if(!revise(p,b,r.conditions,'Restored R'+n+' as simulation'))return review()
   p.goalConfirmed=false;mount(p)
 }
 function editStops(){
  const b=board()
  panel('Route stops','<p>These are the ordered targets used for scenario tests and export. Game stars only count as job stops when selected.</p><div class="entries">'+
   [...b.stops,b.goal].map((g,i)=>'<div class="entry"><span class="info">'+(i===b.stops.length?'Destination':'Stop '+(i+1))+'<small>'+fmt(g.x,' m')+' × '+fmt(g.z,' m')+'</small></span>'+(i<b.stops.length?(i?btn('earlier:'+i,'Earlier','secondary sm'):'')+btn('dropstop:'+i,'','icon','Trash2','aria-label="Remove stop '+(i+1)+'"'):'')+'</div>').join('')+'</div>'+actions(btn('builder','Edit floor','secondary','Box'),b.stars.length?btn('optimize','Plan star route','secondary','Waypoints'):'',action('review','Review','ClipboardList')))
 }
 function review(){
   const r=rev(),b=board(),{robot,ck,good,tests,last,issues}=summary(p)
   const src=p.source,hasFailure=last&&!last.zone,blocked=!ck.route.ok
   const older=p.versions.slice(0,-1).reverse().find(q=>q.plays.length)
   const previous=r.plays.at(-2)||older?.plays.at(-1)
   const delta=last&&previous&&last.zone&&previous.zone?'<p class="small">Compared with '+(r.plays.length>1?'the previous run':code(older.n))+' · '+fmt(last.seconds-previous.seconds,' s',1)+' in time · '+fmt(last.gap-previous.gap,' m')+' in minimum gap. Layout and conditions may differ.</p>':''
   const fixable=blocked||hasFailure||tests.some(t=>t.result==='no-route')
   const geometry=src?.kind==='harbour'?'Harbour Road · EX-3 · RT-1. This 9 × 15 m crop represents a fictional XIO Connect warehouse incident.':src?.task?src.task:''
   panel('Route review','<div class="spaceFocus">'+image(b,last?.path|| (ck.route.ok?ck.route.route:null))+
    '<div><div class="miniTag">'+(b.survey?'Survey · local review':'Simulation · '+code(r.n))+'</div><h3>'+esc(robot)+' · '+(blocked?'Blocked':fmt(ck.route.distance,' m planned'))+'</h3><p>'+esc(r.note)+'</p>'+actions(link('stops','Stops ('+(b.stops.length+1)+')','Waypoints'),link('robots','Robot','Bot'))+'</div></div>'+
    (r.proposal?'<p class="spaceText">Tested change from R'+r.proposal.from+' · '+fmt(r.proposal.seconds,' s to zone',1)+' · '+fmt(r.proposal.gap,' m minimum gap',3)+' on a static restart.</p>':'')+
    (geometry?'<p class="spaceText">'+esc(geometry)+'</p>':'')+
    (src?.id?'<p class="small">Source · '+esc(src.id)+' / '+esc(src.revision)+(src.version?' · version '+esc(src.version):'')+'</p>':'')+
    (src?.origin?'<p class="small">Unverified source history · '+esc(src.origin.id)+' / '+esc(src.origin.revision)+'</p>':'')+
    (src?.robotMatched===false?'<p class="small warn">Review the imported robot dimensions before using this result.</p>':'')+
    (src?.needsGoal&&!p.goalConfirmed?actions(btn('setgoal','Set destination','secondary','Flag'),btn('confirmgoal','Use this goal','secondary','Check')):'')+
    (r.prior?'<p class="small">Imported history · '+esc(r.prior)+'. Run again to obtain local evidence.</p>':'')+
    '<div class="reviewRows">'+sub('Game run',blocked?'Resolve the blocked lane first':last?(last.zone?'Zone reached':'Stopped')+' · '+fmt(last.seconds,' s',1)+' · '+fmt(last.gap,' m min gap'):'Run this layout with the current conditions','Gamepad2',blocked?'fix':'launch')+
    sub('Scenario tests',blocked?'Resolve the blocked lane first':tests.length?good+' of 5 reached with condition active':'Test the exported goals under five conditions','Gauge',blocked?'fix':tests.length?'results':'trial')+
    sub('Robot Lab',tabletopLabel(r),'Bot','tabletop')+
    sub('Robot SDK',r.trace?(r.trace.partial?'Partial · ':'')+r.trace.mode+' · '+r.trace.count+' recorded positions':ck.ok?'Preflight passed · Validate locally in the SDK':'Resolve export issues first','Cable','transfer')+'</div>'+
    (r.trace&&p.lastTrace?.n===r.n?link('recording','Replay attached trace','Route'):'')+
    (last?.zone?'<p class="small">Zone entry · '+fmt(last.offset,' m from goal',3)+' at '+fmt(last.speed,' m/s',3)+'. Parking and handoff unverified.</p>':'')+delta+
    (issues.length?'<div class="problem">'+issues.map(x=>esc(x)).join('<br>')+'</div>':'')+
    actions(fixable?action('fix','Show a fix','WandSparkles'):!tests.length?action('trial','Run five tests','Gauge'):'',btn('task',r.task?'Edit Grace draft':'Draft for Grace',tests.length&&!fixable?'primary':'secondary','BrainCircuit'),btn('report','Site report','secondary','ClipboardList'))+
    actions(link('timeline','History','Clock3'),link('bundle','Export project','Download'),link('transfer','API & SDK','Cable')) )
 }
 function testsDashboard(fresh){
   const r=rev(),ck=check(board())
   if(!ck.data)return problem(ck.issues.join(' '))
   const runs=fresh?[]:r.checks?.runs||[]
   panel('Test this route','<p>Five simulations use the selected robot and explicit stops. Incidental stars are excluded. Each scenario starts from the same layout.</p><div id="testset"></div><p class="small" id="testnote" role="status"></p><div id="testActs"></div>','Simulation · '+badge())
   function draw(){
    const done=runs.length===trials.length
    $('testset').innerHTML='<div class="case labels"><span>Scenario</span><span>Zone</span><span>Time</span><span>Min gap</span></div>'+trials.map((t,i)=>{
      const a=runs[i],active=a?.condition_exercised!==false,pass=active&&a?.result==='reached'
      return '<div class="case"><strong>'+t.name+'</strong><span class="'+(a?(pass?'good':'warn'):'')+'">'+(a?(active?pass?'Reached':esc(a.result):'No trigger'):i===runs.length?'Running':'Waiting')+'</span><span>'+fmt(a?.elapsed_s,' s',1)+'</span><span>'+fmt(a?.min_clearance_m,' m')+'</span></div>'+
      (a?.error?'<p class="small warn">'+esc(a.error)+'</p>':'')
    }).join('')
    $('testnote').textContent=done?'A zone entry does not confirm parking or delivery. '+(runs.some(t=>t.result==='no-route'&&t.drops?.length)?'Show a fix holds the dropped cargo in place and tests a fresh start.':'') :runs.length+' of 5 complete. Closing stops the tests.'
    $('testActs').innerHTML=done?actions(runs.some(t=>t.result==='no-route')?action('fix','Show a fix','WandSparkles'):'',btn('review','Review','secondary','ClipboardList'),btn('testlog','Save results','secondary','Download'))+actions(link('trial','Run again','RefreshCw'),link('transfer','API & SDK','Cable')):''
   }
   draw();if(!fresh&&runs.length===trials.length)return
   startWorker('lab',ck.data,a=>{
    runs.push(a)
    if(runs.length===trials.length){
      r.checks={schema:'brainsnn.scenarios.v1',simulated:true,mission:ck.data,runs}
      end();save()
    }
    draw()
   })
 }
 function problem(message){
  panel('Check the route','<p>'+esc(message)+'</p>'+actions(action('fix','Show a fix','WandSparkles'),btn('builder','Edit floor','secondary','Box'),btn('review','Review','secondary','ClipboardList')))
 }
 function startWorker(name,data,ondata){
   const id=seq
   const failure=()=>{if(id===seq)panel('Could not finish','<p>Try a smaller route, or review the project manually.</p>'+actions(btn('review','Review')))}
   try{
    worker=new Worker(new URL('./'+name+'-worker.mjs',import.meta.url),{type:'module'})
    worker.onerror=failure
    worker.onmessage=e=>{if(id===seq&&modal.open)ondata(e.data)}
    worker.postMessage(data)
   }catch{failure()}
 }
 function fix(){
   const r=rev(),last=r.plays.at(-1),failed=r.checks?.runs.find(t=>t.result==='no-route'&&t.drops?.length)
   const extras=failed?.drops||(!last?.zone&&last?.extras)||[]
   const settings=failed?failed.settings:state.conditions
   panel('Testing alternatives','<p>Keeping the robot, start and destination fixed. Checking a new layout against the same goals.</p><progress aria-label="Searching layouts"></progress>'+actions(btn('close','Cancel')))
   startWorker('fix',{board:board(),settings,extras,harbour:p.source?.kind==='harbour'},a=>{
    const frozen=extras.length>0
    const note=frozen?'Dropped cargo stays in place from the start. This is a new static trial.':'The original layout remains in history.'
    if(!a.ok)return panel('Site check needed','<p>'+esc(a.reason)+'</p><p class="small">'+esc(note)+' '+(a.attempts||0)+' candidate moves checked.</p>'+actions(action('task','Draft for Grace','BrainCircuit'),btn('builder','Edit layout','secondary','Box'),btn('robots','Switch robot','secondary','Bot')))
    const m=a.move
    const move=a.staging?'Move pallet to lane C':'Move '+m.name.toLowerCase()+' '+Math.round(100*(Math.abs(m.dx)+Math.abs(m.dz)))+' cm '+(m.dx?m.dx>0?'right':'left':m.dz>0?'down':'up')
    suggestion={...a,moveText:move,n:r.n,frozen,settings}
    const bp=plan(a.baseline)
    panel(move,'<div class="pair"><figure><figcaption>Before · '+(bp.ok?'original plan':'blocked')+'</figcaption>'+image(a.baseline,bp.ok?bp.route:null,m.id)+'</figure><figure><figcaption>After · zone reached</figcaption>'+image(a.board,a.trace,m.id)+'</figure></div>'+
    '<p>'+esc(note)+' The proposed move is highlighted in amber. Verify the new position with the site owner.</p>'+
    '<div class="stats"><span><b>'+fmt(a.seconds,' s',1)+'</b>Simulation</span><span><b>'+fmt(a.gap,' m',3)+'</b>Min gap</span><span><b>'+a.attempts+'</b>Moves tried</span></div>'+
    '<p class="small">Explicit goals only · '+esc(settings.surface)+' · simulation copy. Parking and handoff unverified.</p>'+
    actions(btn('review','Keep original'),action('apply','Apply as new revision','Check')),'Tested proposal · '+badge())
   })
 }
 function apply(){
   if(suggestion?.n!==rev().n)return review()
   const a=suggestion,from=rev().n
   if(a.frozen)revise(p,a.baseline,a.settings,'Frozen blockage from R'+from)
   revise(p,a.board,a.settings,a.moveText)
   rev().proposal={seconds:a.seconds,gap:a.gap,from,frozen:a.frozen,attempts:a.attempts,move:a.move}
   p.build=false
   mount(p)
   notify('Proposal saved as '+code(rev().n)+'. Run it to compare.',4300)
 }
 function siteReport(){
   const r=rev(),b=board(),{robot,ck,good,tests,last,issues}=summary(p),{draft,stale}=draftReview(p)
   const item=(label,value)=>'<div class="reportRow"><b>'+esc(label)+'</b><span>'+esc(value)+'</span></div>'
   const route=ck.route.ok?ck.route.route:null
   const result=issues.length?'Further checks needed':!tests.length?'Awaiting scenario tests':'Review on site'
   const body='<div class="reportSheet"><div class="miniTag">BrainSNN World · '+code(r.n)+' · '+result+'</div><h3>'+esc(r.note)+'</h3>'+
     '<div class="reportTop">'+image(b,last?.path||route)+'<div>'+
     item('Robot',robot)+item('Floor',b.world.width+' × '+b.world.depth+' m')+item('Planned',ck.route.ok?fmt(ck.route.distance,' m'):'Blocked')+
     item('Tests',tests.length?good+' / 5 active and reached':'Not run')+
     item('Game',last?last.status+' · '+fmt(last.seconds,' s',1):'Not run')+'</div></div>'+
     (r.proposal?item('Proposal from R'+r.proposal.from,fmt(r.proposal.seconds,' s to goal zone',1)+' · '+fmt(r.proposal.gap,' m min gap',3)):'')+
     (last?item('Final sample',fmt(last.offset,' m from destination',3)+' · '+fmt(last.speed,' m/s',3)):'')+
     (r.tabletop?item('Robot Lab',tabletopLabel(r)):'')+
     (r.trace?item('Attached trace',r.trace.mode+' · runner '+r.trace.status+' · '+r.trace.count+' positions · '+(r.trace.partial?'partial':'reported complete')):'')+
     (r.trace?item('Trace binding',r.trace.binding||'Unknown'):'')+
     (p.source?.origin?item('Unverified source history',p.source.origin.id+' / '+p.source.origin.revision):'')+
     (r.trace?.stops?item('Stop review',r.trace.partial?'Order unknown':r.trace.stops.arrivals.length+' of '+r.trace.stops.goals+' ordered arrivals · '+r.trace.stops.message):'')+
     (tests.length?'<h3>Scenario evidence</h3>'+tests.map(t=>item(t.name,(t.condition_exercised===false?'No trigger':t.result==='reached'?'Zone reached':t.result)+' · '+fmt(t.elapsed_s,' s',1)+' · '+fmt(t.min_clearance_m,' m min gap'))).join(''):'')+
     (issues.length?'<div class="problem">'+issues.map(x=>esc(x)).join('<br>')+'</div>':'')+
     (stale?'<p class="small warn">The saved draft belongs to earlier evidence. This report uses a new suggestion.</p>':'')+
     '<h3>Next check</h3><p>'+esc(draft.task)+'</p>'+item('Owner',draft.owner||'Unassigned')+(draft.due?item('Due',draft.due):'')+
     '<p class="small">'+esc(p.id)+' · '+code(r.n)+(p.source?.id?' · '+esc(p.source.id)+' / '+esc(p.source.revision):'')+'<br>Simulation only. Parking and handoff remain unverified. No physical movement is authorized.</p></div>'
   panel(p.title,body+actions(btn('review','Back'),btn('downloadReport','Report JSON','secondary','Download'),action('printReport','Print / PDF','FileJson')),'Site report','reportView')
 }
 let openBasis
 function task(){
   const {draft:d,basis,stale}=draftReview(p),old=rev().task
   openBasis=basis
   panel('Draft for Grace','<p>Save a draft in this revision. '+(canOpenGrace()?'Review in Grace opens XIO Connect and passes the fields below to your signed-in account. ':'')+'You can also copy the fields into Add manual draft.</p>'+
   (stale?'<p class="small warn" role="status">Earlier draft kept for reference. Review the current suggestion below. Saving replaces the earlier draft.</p>'+
     '<details><summary>Earlier draft</summary><p>'+esc(old.task)+'</p><p class="small">'+esc(old.sourceQuote)+'</p><p>'+esc([old.owner,old.due].filter(Boolean).join(' · '))+'</p></details>':'')+
   '<form id="graceform"><label>Task<textarea name="task" maxlength="500" rows="3" required>'+esc(d.task)+'</textarea></label><label>Exact source words<textarea name="sourceQuote" maxlength="4000" rows="5" required>'+esc(d.sourceQuote)+'</textarea></label><div class="fields"><label>Owner<input name="owner" maxlength="250" value="'+esc(d.owner||'')+'"></label><label>Due<input name="due" maxlength="250" value="'+esc(d.due||'')+'"></label></div>'+
   '<div class="actions"><button class="primary">Save draft locally</button></div></form>'+
   actions(canOpenGrace()?btn('stageGrace','Review in Grace','secondary','ExternalLink'):'',link('refreshSource','Refresh evidence','RefreshCw'),link('clip:task','Copy task','Copy'),link('clip:sourceQuote','Copy source','Copy'),link('draftjson','Draft JSON','Download'),'<a href="https://www.xioai.co/grace" class="link" target="_blank" rel="noopener">Open Grace '+I('ExternalLink',14)+'</a>')+
   '<p class="small" role="status" id="clipNote">Saving and approval in Grace are separate steps. No robot receives instructions.</p>'+strip())
 }
 function fields(){
   const f=new FormData($('graceform'))
   return {task:f.get('task').trim(),sourceQuote:f.get('sourceQuote').trim(),owner:f.get('owner').trim()||null,due:f.get('due').trim()||null,location:null}
 }
 function sourceCurrent(){
   if(openBasis===draftReview(p).basis)return true
   $('clipNote').textContent='Evidence changed. Reopen the Grace form to review the current source.'
   return false
 }
 function submit(id,f){
   if(id==='graceform'){
    if(!sourceCurrent())return true
    const d=fields()
    if(!d.task||!d.sourceQuote){$('clipNote').textContent='Add both the task and its source.';return true}
    saveDraft(p,d,openBasis);save();review();return true
   }
   if(id==='renameProject'){p.title=f.get('name').trim()||p.title;save();ui.refresh();projects();return true}
   return false
 }
 async function copyField(name){
   const field=$('graceform').elements.namedItem(name),note=$('clipNote')
   try{await navigator.clipboard.writeText(field.value);note.textContent='Copied. Paste into the matching Grace field.'}
   catch{field.select();note.textContent='Selected. Choose Copy on your device.'}
 }
 function actionFor(k,v){
  switch(k){
   case 'signal':openSignal({panel,start,download});break
   case 'cloud':cloud.open();break
   case 'room':openRoom(roomTools);break
   case 'tabletop':openTabletop({panel,rev,save,btn,review});break
   case 'openInBuilder':builder();break
   case 'sendFloor':sendFloor();break
   case 'stageGrace':{
     if(!sourceCurrent())break
     const note=$('clipNote')
     openGraceDraft(fields(),message=>{note.textContent=message})
     break
   }
   case 'projects':projects();break
   case 'site':site();break
   case 'review':review();break
   case 'stops':editStops();break
   case 'timeline':history();break
   case 'detail':detail(+v);break
   case 'restore':restore(+v);break
   case 'harbour':start(harbour(),{source:{kind:'harbour',id:'EX-3',revision:'RT-1'},settings:{},note:'Aisle 7 blocked · 15 cm remaining'});review();break
   case 'drill':start(endless(22),{settings:{},title:'Cargo drill · Shift 22',note:'Test the route with unexpected cargo'});testsDashboard(true);break
   case 'fix':fix();break
   case 'apply':apply();break
   case 'trial':testsDashboard(true);break
   case 'results':testsDashboard(false);break
   case 'testlog':if(rev().checks)download(rev().checks,'mission-tests');break
   case 'task':task();break
   case 'refreshSource':if(sourceCurrent())$('graceform').elements.namedItem('sourceQuote').value=draftFor(p).sourceQuote;break
   case 'clip':if(sourceCurrent())copyField(v);break
   case 'draftjson':if(sourceCurrent())download(fields(),'grace-draft');break
   case 'report':siteReport();break
   case 'printReport':window.print();break
   case 'recording':if(p.lastTrace?.n===rev().n)ui.trace(p.lastTrace.raw);break
   case 'downloadReport':download(reportFor(p),'site-review-R'+rev().n);break
   case 'bundle':portable(p).then(q=>download(q,'route-project-R'+current(q).n)).catch(()=>notify('Project export failed. Use a secure browser session.'));break
   case 'rename':panel('Rename project','<form id="renameProject"><label>Project name<input name="name" maxlength="70" required value="'+esc(p.title)+'"></label><button class="primary">Rename</button></form>');break
   case 'load':db.load(v).then(q=>{if(q)mount(q);else projects()}).catch(()=>notify('Could not load this project.'));break
   case 'forget':if(v!==p.id)panel('Delete this project?','<p>All revisions stored in this browser will be removed.</p>'+actions(btn('projects','Cancel'),btn('eraseProject:'+v,'Delete project','secondary','Trash2')));break
   case 'eraseProject':if(v!==p.id)db.remove(v).then(projects).catch(()=>notify('Could not remove this project.'));break
   case 'confirmgoal':p.goalConfirmed=true;save();review();break
   default:return false
  }
  return true
 }
 function trace(record,raw){
   rev().trace=compareTrace(check(board()).data,record,raw,p)
   p.lastTrace={n:rev().n,raw}
   save()
 }
 return {project:()=>p,rev,boot,end,save,start,edit,mode,runSaved,loadFile,trace,submit,actionFor,review,problem,check:()=>{const ck=check(board());if(p.source?.needsGoal&&!p.goalConfirmed){ck.ok=false;ck.issues.push('Confirm the destination in Review before export.')}return ck}}
}
