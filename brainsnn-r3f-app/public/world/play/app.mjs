import {workspace} from './workspace.mjs'
import {runRecord} from './project.mjs'
import {readTrace,traceView} from './trace.mjs'
import {conditions} from './field.mjs'
import {cameraControls,settingsDialog,readConditions,developerTools} from './field-ui.mjs'
import {plan,levels,items,levelBoard,dist,robots,prop,optimize,empty,clear,round,center,mission,importWorld} from './model.mjs'
import {View,loaded} from './view.mjs'
import {endless} from './endless.mjs'
import {Pilot} from './sim.mjs'
import {icon as I} from './icons.mjs'

const $=id=>document.getElementById(id),canvas=$('board'),view=new View(canvas),modal=$('modal')
const read=(k,d)=>{try{return JSON.parse(localStorage.getItem('brainsnn.worldgame.'+k))??d}catch{return d}}
const write=(k,v)=>{try{localStorage.setItem('brainsnn.worldgame.'+k,JSON.stringify(v));return true}catch{notify('Storage unavailable. Export your world to keep it.');return false}}
const esc=x=>String(x).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const state={fp:false,conditions:conditions(read('conditions',{})),build:false,level:levels[0],pilot:null,selected:null,hover:null,cursor:null}
let grab=null
let index=0,b=levelBoard(0),base=structuredClone(b),history=[],paused=false,speed=2,sound=read('sound',true),scores=read('progress',{}),worlds=read('worlds',[]),mode='select',runReport=null,ctx,flash=0,ready=false,dirty=true,clock=0,budget=0
const ui={$,state,board:()=>b,esc,show,btn,report:()=>runReport,download,mission,notify,refresh:update,activate,trace:x=>openTrace(Promise.resolve(x))}
const work=workspace(ui)
ui.project=work
function activate(v,data,settings){
 state.conditions=conditions(settings)
 if(v.index===-1)shift.id=v.shift
 const same=state.activeId===v.id
 state.activeId=v.id
 openBoard(data,v.build,v.index,{base:{...v.versions[0].board,...(v.photo?{photo:v.photo}:{})},history:same?history:[]})
}
const tools=developerTools(ui),camera=cameraControls(ui)
let shift=read('shift',{id:1,perfect:0})
function startShift(id){
 try{
  const next=endless(id)
  shift.id=id;write('shift',shift)
  work.start(next,{index:-1,shift:id})
 }catch(e){modal.close();notify(e.message)}
}
const total=()=>levels.reduce((v,_,i)=>v+(scores[i]?.stars||0),0)
const num=n=>String(n).padStart(2,'0')
const portrait=k=>'<span class="portrait '+k+'"><img alt="" src="./art/'+(state.conditions.arcade?'':'field/')+k+'.webp"></span>'
function btn(a,text,cls='secondary',icon='',extra=''){return '<button data-act="'+a+'" class="'+cls+'" '+extra+'>'+(icon?I(icon,19):'')+text+'</button>'}
function ib(a,icon,label,on=false,disabled=false){return '<button class="icon '+(on?'on':'')+'" data-act="'+a+'" aria-label="'+label+'" data-tip="'+label+'" '+(disabled?'disabled':'')+'>'+I(icon,21)+'</button>'}
function notify(txt,ms=2700){$('toast').textContent=txt;$('toast').hidden=false;clearTimeout(flash);flash=setTimeout(()=>$('toast').hidden=true,ms)}
function beep(type=0){
 if(!sound)return
 try{ctx??=new AudioContext();if(ctx.state==='suspended')ctx.resume()
 const list=[[420],[570,760],[670,890,1110],[392,523,659,784,1046],[220,165]][type]
 list.forEach((f,i)=>{const o=ctx.createOscillator(),g=ctx.createGain(),t=ctx.currentTime+i*.084;o.type='sine';o.frequency.value=f;g.gain.setValueAtTime(.00001,t);g.gain.exponentialRampToValueAtTime(.053,t+.009);g.gain.exponentialRampToValueAtTime(.00001,t+.23);o.connect(g);g.connect(ctx.destination);o.start(t);o.stop(t+.24)})
 }catch{}
}
function update(){
 state.result=plan(b);dirty=true;camera.sync()
 const l=state.level,p=state.pilot,build=state.build;document.body.classList.toggle('build',build);document.body.classList.toggle('playing',!!p)
 const r=robots[b.bot],v=work.project(),missionTitle=esc(v.title)
 const nav=(key,text,icon,on=false)=>btn(key,text,on?'on':'',icon)
 $('nav').innerHTML=nav('projects','Projects','FolderOpen')+nav('play','Play','Gamepad2',!build)+nav('builder','Build','Box',build)+nav('trial','Test','Gauge')+nav('review','Review','ClipboardList')+nav('transfer','<span class="longnav">API &amp; </span>SDK','Cable')
 $('tools').innerHTML=btn('missions',total()+' <span>/ 18</span>','starcount','Star')+ib('sound',sound?'Volume2':'VolumeX',sound?'Mute sound':'Enable sound')+ib('help','CircleHelp','How to play')
 const source=v.source,lab=source?.kind==='harbour'
 const label=build?'Floor editor':index===-1?'Shift '+shift.id:index>=0?'Mission '+num(index+1)+' / 06':lab?'XIO Connect · EX-3':'Project route'
 const caption=lab?(state.result.ok?'Take Robot 2 through the checkpoints to packing.':'A pallet blocks Aisle 7. Find a clear path to packing.'):l?.description
 $('mission').innerHTML=btn(build?'projects':index===-2?'review':'missions',label+' '+I('ChevronDown',15),'eyebrow',build?'Layers':'Flag')+'<h1 title="'+missionTitle+'">'+missionTitle+'</h1>'+
 (build?'':'<p>'+esc(caption)+'</p>')+'<div class="toolrow"></div>'
 if(!p){
   const c=state.conditions,changed=c.payload||c.drift||c.blackout||c.surface!=='sealed'
   const settings=btn('conditions','Conditions','setBtn '+(changed?'changed':''),'SlidersHorizontal','aria-label="Conditions" title="Conditions"')
   $('mission').querySelector('.toolrow').innerHTML=(build?btn('site','Add site','secondary sm','ScanLine')+btn('bundle','Export','secondary sm','Download'):
     !state.result.ok?btn('review','Review route','secondary sm fixNow','ClipboardList'):index===0?btn('site','Test my site','secondary sm siteBtn','ScanLine'):btn('stops','Stops','secondary sm','Waypoints'))+settings
 }
 $('revision').innerHTML=btn('timeline','R'+work.rev().n+' · History','revChip','Clock3','aria-label="Revision history" title="Revision history"')
 $('bot').innerHTML=btn('robots',portrait(b.bot)+'<span><strong>'+(b.custom?esc(b.custom.id):r.name)+'</strong><small id="botstate">'+(p?(paused?'Paused':'Driving'):state.result.ok?'Ready':'Blocked')+'</small></span>'+I('ChevronDown',17),'botcard')
 $('dock').innerHTML=(p?ib('stop','Square','Stop mission')+ib('drop','Package','Drop a surprise crate',false,paused):ib('undo','Undo2','Undo (Z)',false,!history.length)+ib('reset','RotateCcw','Restart (R)'))+
 '<span class="sep"></span>'+btn('run',p?paused?'Resume':'Pause':!state.result.ok?'Show a fix':build?'Test route':'Run mission','primary',p&&!paused?'Pause':!p&&!state.result.ok?'WandSparkles':'Play')+
 btn('speed',speed+'×','speed','','aria-label="Change playback speed"')
 $('camera').innerHTML='<div class="glass">'+ib('scan','ScanLine','Sensor view (S)',view.scan)+ib('map',view.map||view.scan?'Box':'Map','Switch view (M)',view.map)+'</div><div class="glass">'+ib('plus','Plus','Zoom in',false,view.zoom>=2.6)+'<span class="line"></span>'+ib('minus','Minus','Zoom out',false,view.zoom<=1)+'</div>'+ (document.fullscreenEnabled?'<div class="glass">'+ib('full',document.fullscreenElement?'Minimize':'Maximize','Fullscreen')+'</div>':'')
 $('palette').hidden=!build||!!p
 if(build&&!p){
  const row=(v,name,im)=>btn('tool:'+v,im+'<span>'+name+'</span>','pbtn '+(v===mode?'on':''),'','title="'+name+'"')
  $('palette').innerHTML=row('select','Move',I('Move'))+row('start','Start',I('Bot'))+row('pad','Goal',I('Flag'))+row('star','Star',I('Star'))+row('wall','Wall',I('SquareDashedMousePointer'))+row('erase','Erase',I('Trash2'))+
   Object.entries(items).map(([v,[name]])=>row(v,name,'<img src="./art/'+v+'.webp" alt="">')).join('')
 }
 const o=b.world.objects.find(o=>o.id===state.selected)
 if(o&&!p)$('mission').querySelector('.toolrow').innerHTML=btn('lockItem',o.locked?'Unlock item':'Lock item','secondary sm','Lock')+btn('deselect','Done','secondary sm','Check')
 let hint=p?'Drop a crate to test obstacle avoidance.':o?o.name+(o.locked?' locked. Unlock it before moving.':' selected. Tap open floor or use arrow keys to move it.'):build?(mode==='select'?'Move an object or tap the floor to add a stop.':'Tap the floor to place your selection.'):l.tip
 if(mode==='wall'&&build&&!p)hint='Drag a rectangle over a wall or blocked area.'
 if(mode==='erase'&&build&&!p)hint='Tap an item to remove it.'
 if(!state.result.ok&&!p&&mode==='select'&&!o)hint=state.result.error
 if(view.scan)hint=p?'Sensor returns in cyan and amber. Orange zones show robot clearance.':'Orange zones show clearance. Run to see simulated sensor returns.'
 if(state.fp)hint='Simulated camera · Tap the view to return to the floor.'
 $('tip').innerHTML=I(view.scan?'Radar':p?'Package':'MousePointerClick',17)+esc(hint)
 $('tip').classList.toggle('warn',!state.result.ok&&!p&&!view.scan)
 stats()
}
function stats(){
 const p=state.pilot,r=state.result
 const stat=(name,v,icon)=>'<div class="stat">'+I(icon,17)+'<span>'+name+'</span><b>'+v+'</b></div>'
 $('numbers').innerHTML=stat(p?'Travelled':'Route',p?p.distance.toFixed(1)+' m':r.ok?r.distance.toFixed(1)+' m':'Blocked','Route')+stat(p?'Stars':'Stops',p?p.stars.size+' / '+b.stars.length:b.stops.length,p?'Star':'MapPin')
 const m=p?.telemetry.at(-1),lost=m&&!m.front_depth
 $('readout').hidden=!p
 if(p)$('readout').innerHTML='<b>'+p.time.toFixed(1)+' s</b> &nbsp; '+(m?.speed_mps??0).toFixed(2)+' m/s &nbsp; '+(lost?'Depth offline':p.events.filter(x=>x.type==='crate-replan').length+' detours')
 $('camData').innerHTML=(lost?'<em>Depth offline</em>':'<span class="live">SIM</span>')+'<span>'+ (m?.speed_mps??0).toFixed(2)+' m/s</span>'+(m?'<span>'+m.clearance_m.toFixed(2)+' m gap</span>':'')+(state.fp&&m?'<span>'+p.time.toFixed(1)+' s</span>':'')
}
function clearSelection(){state.wall=state.selected=state.ghost=state.hover=state.cursor=null}
function snapshot(){history.push(structuredClone(b));if(history.length>50)history.shift();runReport=null}
function changed(geometry=false,note='Route or layout edited'){
 if(geometry&&b.survey){b.survey=false;b.world.provenance='authored';notify('Edited geometry is now a simulation copy.')}
 work.edit(note);clearSelection();update()
}
function openBoard(data,build,idx=0,saved=null){
 modal.close();grab=null;state.fp=false;state.pilot=null;paused=false;clearSelection()
 index=idx;state.build=build;state.level=build?null:idx===-2?{name:data.world.name,description:'Reach the destination with the selected robot.',tip:'Edit the floor, test this route or review the results.'}:idx===-1?{name:'Endless Shift',description:'Find all three stars in a new warehouse.',tip:shift.id%3===0?'Watch for surprise cargo. Keep a second lane open.':'Try for three stars. Complete the route to shuffle the floor.',surprise:shift.id%3===0}:levels[idx];b=structuredClone(data);base=structuredClone(saved?.base||data);history=saved?.history||[]
 mode='select';view.home();view.map=view.scan=false;runReport=null
 update()
}
function run(){
 if(state.pilot){paused=!paused;update();return}
 if(!state.result.ok)return work.actionFor('fix')
 if(state.result.distance<.15){beep(4);notify(state.result.error||'Move the goal farther away.');return}
 try{state.pilot=new Pilot(b,state.level||{},state.result,state.conditions)}catch(e){beep(4);notify(e.message);return}
 clearSelection();paused=false;budget=0;mode='select';update();beep(1)
}
function finish(){
 const p=state.pilot,ok=p.status==='reached',n=p.stars.size
 runReport={schema:'brainsnn.game-run.v1',simulated:true,mission:mission(b),outcome:p.status,stars:n,seconds:round(p.time),distance:round(p.distance),trace:p.trace,episodes:p.reports,conditions:p.settings,limits:p.limits,telemetry:p.telemetry,events:p.events}
 const record=runRecord(p,b)
 work.runSaved(record)
 runReport.project={id:work.project().id,revision:work.rev().n}
 runReport.arrival={zone:ok,parking:record.parking,handoff:record.handoff,offset_m:record.offset,speed_mps:record.speed}
 if(ok&&!state.build&&index===-1&&n===3&&shift.bestId!==shift.id){
   shift={id:shift.id,perfect:shift.perfect+1,bestId:shift.id};write('shift',shift)
 }
 if(ok&&!state.build&&index>=0){
   const prev=scores[index]
   if(!prev||prev.stars<n||prev.stars===n&&prev.distance>p.distance){
     scores[index]={stars:n,distance:p.distance};write('progress',scores)
   }
 }
 paused=true;beep(ok?3:4);update()
 const title=ok?(n===3?'Three stars!':'Goal zone reached'):'Robot stopped'
 const details=ok?(n<b.stars.length?'Tap more stars to add them to the route.':'The robot entered the goal zone.'):(p.status==='no-route'?'The passage closed and no detour was found.':'Stopped · '+esc(p.status))
 const more=ok?'<p class="small">Final sample · '+(record.offset??0).toFixed(2)+' m from goal at '+(record.speed??0).toFixed(2)+' m/s. Parking and handoff unverified.</p>':''
 show(title,'<div class="summary">'+(b.stars.length?stars(n,b.stars.length,40):'')+'<p>'+details+'</p><div class="stats"><span><b>'+p.distance.toFixed(1)+' m</b>Travelled</span><span><b>'+p.time.toFixed(1)+' s</b>Simulated</span><span><b>'+(Number.isFinite(p.minGap)?p.minGap.toFixed(2)+' m':'–')+'</b>Min gap</span></div>'+more+
 '<div class="actions">'+btn('retry','Edit route','secondary','RotateCcw')+(!ok?btn('fix','Show a fix','primary','WandSparkles'):index>=-1&&!state.build?btn('next',index===-1?'New shift':index<5?'Next mission':'Missions','primary','Flag'):btn('review','Review route','primary','ClipboardList'))+'</div><div class="actions">'+(index>=-1||!ok?btn('review','Review','link','ClipboardList'):'')+btn('trial','Test scenarios','link','Gauge')+btn('log','Run log','link','Download')+'</div></div>','Simulation · R'+work.rev().n)
}
function stop(){state.fp=false;state.pilot=null;paused=false;update()}
function animate(now){
 const dt=Math.min(.24,(now-clock)/1000);clock=now
 let p=state.pilot
 if(p&&!paused&&!modal.open){
   budget+=dt*speed
   const n=p.stars.size,prev=p.events.length
   let k=0
   try{while(budget>=.1&&k++<12&&p.status==='running'){p.tick();budget-=.1}}
   catch{p.status='invalid simulation state'}
   if(p.stars.size>n)beep(2)
   for(const e of p.events.slice(prev)){
     if(e.type==='crate-drop')notify('Cargo dropped ahead.',1300)
     if(e.type==='crate-replan')notify('Obstacle detected. Taking a detour.',2100)
     if(e.type==='crate-skipped')notify('No room to drop a crate here.')
     if(e.type==='crate-replan-failed')notify('Route blocked. Searching for a detour.')
   }
   if(k&&now-lastStats>135){stats();lastStats=now}
   if(p.status!=='running')finish()
 }
 if(ready&&!modal.open)camera.draw(now)
 if(ready&&!state.fp&&(dirty||(!modal.open&&(!reduce||p&&!paused)&&now-lastPaint>30))){
   view.draw(b,state,reduce?0:now*.001);lastPaint=now;dirty=false
 }
 requestAnimationFrame(animate)
}
const reduce=matchMedia('(prefers-reduced-motion:reduce)').matches
let lastPaint=0,lastStats=0
function stars(n,max=3,size=18){return '<span class="stars" role="img" aria-label="'+n+' of '+max+' stars">' +Array.from({length:max},(_,i)=>'<span class="'+(i<n?'lit':'')+'">'+I('Star',size)+'</span>').join('')+'</span>'}
function show(title,body,cat='BrainSNN World'){
 work.end();modal.className=''
 $('toast').hidden=true
 modal.innerHTML='<div class="between"><span class="eyebrow">'+cat+'</span>'+ib('close','X','Close')+'</div><h2 id="title">'+esc(title)+'</h2>'+body
 if(!modal.open)modal.showModal()
 modal.scrollTop=0
}
modal.addEventListener('close',()=>{if(modal.open)return;work.end();if(state.pilot?.status&&state.pilot.status!=='running')stop()})
modal.addEventListener('click',e=>{if(e.target===modal&&e.clientX<modal.getBoundingClientRect().left||e.target===modal&&e.clientX>modal.getBoundingClientRect().right)modal.close()})
window.addEventListener('resize',()=>{dirty=true})
document.addEventListener('visibilitychange',()=>{if(document.hidden&&state.pilot){paused=true;update()}})
document.addEventListener('fullscreenchange',update)
Promise.all([loaded,work.boot()]).then(()=>{ready=true;$('loading').hidden=true;requestAnimationFrame(animate)}).catch(()=>{$('loading').innerHTML=btn('reload','Reload warehouse')})
function missions(){
 const entries=levels.map((l,i)=>btn('level:'+i,'<b class="num">'+num(i+1)+'</b><span class="info">'+l.name+'<small>'+(scores[i]?'Best delivery · '+scores[i].distance.toFixed(1)+' m':robots[l.bot].name+' · '+['Training','Tight spaces','Cargo puzzle','Live obstacles','Low light','Double detour'][i])+'</small></span>'+stars(scores[i]?.stars||0),'entry '+(!state.build&&i===index?'selected':''))).join('')
 show('Choose a mission','<p>Each new mission starts its own saved project.</p><div class="entries">'+entries+btn('shift',I('RefreshCw',21)+'<span class="info">Endless Shift<small>Generated challenges · '+shift.perfect+' perfect shifts</small></span>'+I('Play',18),'entry '+(index===-1?'selected':''))+'</div><div class="actions">'+btn('playCurrent','Play this layout','primary','Play')+btn('site','Test my site','secondary','ScanLine')+'</div>','Warehouse &nbsp; / &nbsp; '+total()+' of 18 stars')
}
function garage(){
 const entries=Object.values(robots).map(r=>{
  const preview=plan({...b,custom:null,bot:r.id})
  return btn('robot:'+r.id,portrait(r.id)+'<span class="info">'+r.name+' · '+r.role+'<small>'+r.width+' × '+r.depth+' m &nbsp; · &nbsp; '+r.speed+' m/s</small></span><span class="metric">'+(preview.ok?preview.distance.toFixed(1)+' m':'Blocked')+'</span>','entry '+(b.bot===r.id&&!b.custom?'selected':''),'',state.pilot?'disabled':'')
 }).join('')
 show('Choose a robot','<p>'+(!state.pilot?'Compare routes on your current floor. Larger bots need more clearance.':'Stop the run before switching robots.')+'</p><div class="entries">'+entries+'</div><div class="actions">'+(state.build&&!state.pilot?btn('profile',b.custom?'Edit profile':'Custom robot','secondary','SlidersHorizontal'):b.stars.length&&!state.pilot?btn('optimize','Plan star route','secondary','Waypoints'):'')+btn('transfer','API &amp; SDK','primary','RadioTower')+'</div>','Robot garage')
}
function robotProfile(){
 const r=b.custom||robots[b.bot]
 const field=(k,label,min,max)=>'<label>'+label+'<input required name="'+k+'" type="number" min="'+min+'" max="'+max+'" step=".01" value="'+r[k]+'"></label>'
 show('Robot profile','<p>Use dimensions including payload. Sensor mounting and turning behaviour remain simulated.</p><form id="profile"><label>Robot model ID<input name="model" maxlength="48" pattern="[A-Za-z0-9_\\-]+" required value="'+esc(b.custom?.id||'unit01')+'"></label><div class="fields">'+field('width','Width (m)',.10,5)+field('depth','Depth (m)',.10,5)+field('speed','Speed (m/s)',.01,3)+field('margin','Margin (m)',.01,2)+'</div><button class="primary">Apply profile</button></form>','World Builder')
}
function library(){
 const entries=worlds.map((v,i)=>'<div class="row">'+btn('world:'+i,'<span class="info">'+esc(v.name||v.b.world.name)+'<small>'+v.b.world.width+' × '+v.b.world.depth+' m · '+v.b.world.objects.length+' objects</small></span>','entry','Box')+ib('delete:'+i,'Trash2','Delete world')+'</div>').join('')
 show('My worlds','<p>Save your layouts in this browser. Export a file to bring one to another device.</p><div class="entries">'+entries+'</div><div class="actions">'+btn('new','New world','secondary','Plus')+btn('import','Import JSON','primary','Upload')+btn('photo','Trace a floor plan','secondary','Image')+'</div><p class="small">Import a reviewed BrainSNN World v1 map, a saved game layout, or a mission JSON file. For phone photos or video, <a href="https://www.brainsnn.com/world/?open=add-photos-or-a-walkthrough" target="_blank" rel="noopener">open BrainSNN capture</a> and export a reviewed map there.</p>','World Builder')
}
function newDialog(){
 show('New world','<p>The 13 × 8 m warehouse includes an isometric view. Custom sizes open on the map.</p><form id="newform"><label>World name<input required maxlength="35" name="name" value="My warehouse"></label><div class="fields"><label>Width (m)<input name="w" type="number" min="4" max="80" value="13" required step=".1"></label><label>Depth (m)<input name="d" type="number" min="4" max="80" step=".1" value="8" required></label></div><button class="primary">Create world</button></form>','World Builder')
}
function help(){
 show('How to play','<div class="help">'+[
  ['Star','Collect all three stars','Tap a star or any open tile to add a stop. Tap again to remove it. The dashed line previews the route.'],
  ['Move','Rearrange the floor','Drag objects or select one and tap a new spot. For a clearer view, use the map.'],
  ['Bot','Let the robot drive','Run the mission. Drop a crate on the way and open Sensor view to watch the robot react. Try a smaller bot if it gets stuck.'],
  ['Video','Ride along','Tap the onboard view to follow the robot. Try Conditions for extra payload, reduced grip and sensor faults. The synthetic view illustrates obstacle shapes.'],
  ['Box','Build a challenge','Projects opens your saved work. Build edits the current layout. Test runs five scenarios. Review compares results and prepares a Grace draft.']
 ].map(([i,title,s])=>'<div class="row">'+I(i,22)+'<div><b>'+title+'</b><p>'+s+'</p></div></div>').join('')+'</div><p class="small">Playback starts at 2×. Choose 1× for real time. V toggles the onboard view. Space runs or pauses. R restarts, Z undoes, M changes view, S shows sensors. Focus the board and press Tab to cycle objects, then use arrow keys to move them. Esc clears a selection. Zoom in and drag the floor to pan.</p><div class="actions">'+(b.stars.length&&!state.pilot?btn('optimize','Plan star route','secondary','Waypoints'):'')+btn('more','BrainSNN tools','secondary','Boxes')+'</div>','Field guide')
}
function more(){
 show('BrainSNN tools','<p>Use the full workspace for capture, simulation and developer tools. Each opens in a separate tab.</p><div class="entries">'+[['Home','/','Gamepad2'],['Practice levels','/world/game.html','Gamepad2'],['Phone capture','/world/?open=add-photos-or-a-walkthrough','ScanLine'],['Walk mapping','/walk/','Map'],['Robot arm arcade','/arena/','Gamepad2'],['Operations simulator','/world/?open=operations-simulator','Warehouse'],['Projects API','/world/api.html','Cable']].map(([n,h,i])=>'<a class="entry" href="'+h+'" target="_blank" rel="noopener">'+I(i)+'<span class="info">'+n+'</span>'+I('ExternalLink',16)+'</a>').join('')+'</div>','Workspace')
}
function download(data,name){
 const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}))
 const a=document.createElement('a');a.href=url;a.download=name+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),5000)
}
function choose(i){work.start(levelBoard(i),{index:i})}
function zoom(n){
 view.zoom=Math.min(2.6,Math.max(1,round(view.zoom+n)));update()
}
function act(a){
 const [k,v]=a.split(':')
 if(k!=='sound'&&k!=='run')beep()
 if(work.actionFor(k,v))return
 switch(k){
 case 'deselect':clearSelection();return update()
 case 'lockItem':{
   const o=obj(state.selected)
   if(o&&!state.pilot){snapshot();o.locked=!o.locked;changed(false,(o.locked?'Locked ':'Unlocked ')+o.name)}
   return
 }
 case 'reload':return location.reload()
 case 'close':return modal.close()
 case 'home':return work.actionFor('projects')
 case 'missions':return missions()
 case 'play':if(state.build)return work.mode(false);return missions()
 case 'playCurrent':return work.mode(false)
 case 'launch':modal.close();stop();run();return
 case 'setgoal':work.mode(true);mode='pad';update();return
 case 'earlier':case 'dropstop':{
  const i=+v
  if(state.pilot)stop()
  if(!b.stops[i])return
  snapshot()
  if(k==='earlier'&&i>0)[b.stops[i-1],b.stops[i]]=[b.stops[i],b.stops[i-1]]
  else b.stops.splice(i,1)
  changed(false,'Edited stop order');work.actionFor('stops');return
 }
 case 'level':return choose(+v)
 case 'shift':return startShift(shift.id)
 case 'robots':return garage()
 case 'robot':if(!state.pilot){snapshot();b.bot=v;b.custom=null;modal.close();changed(false,'Selected '+robots[v].name)}return
 case 'profile':return robotProfile()
 case 'transfer':return tools.transfer()
 case 'lang':return tools.language(v)
 case 'copy':return tools.copy(v)
 case 'demoTrace':return openTrace(fetch('./example-trace.json').then(res=>res.json()),true)
 case 'traceFile':$('traceFile').value='';$('traceFile').click();return
 case 'conditions':if(!state.pilot)return settingsDialog(ui);return
 case 'defaults':state.conditions=conditions();work.edit('Reset conditions');runReport=null;write('conditions',state.conditions);modal.close();return update()
 case 'onboard':if(!$('onboard').hidden){state.fp=!state.fp;clearSelection();update()}return
 case 'library':return library()
 case 'builder':if(state.build&&!modal.open)return;return work.mode(true)
 case 'world':return work.start(worlds[+v].b,{build:true})
 case 'new':return newDialog()
 case 'delete':return show('Delete saved world?','<p>'+esc(worlds[+v].b.world.name)+' will be removed from this browser.</p><div class="actions">'+btn('library','Cancel')+btn('remove:'+v,'Delete','secondary','Trash2')+'</div>')
 case 'remove':worlds.splice(+v,1);write('worlds',worlds);return library()

 case 'photo':$('drawing').value='';$('drawing').click();return
 case 'import':$('file').value='';$('file').click();return
 case 'download':try{const ck=work.check();if(!ck.ok)throw Error(ck.issues.join(' '));return download(ck.data,'mission')}catch(e){return show('Check the route','<p>'+esc(e.message)+'</p>')}
 case 'layout':return download({schema:'brainsnn.game-layout.v1',board:{...b,survey:false,world:{...b.world,provenance:'authored'}}},'game-layout')
 case 'log':if(runReport)download(runReport,'robot-run');return
 case 'tool':mode=v;if(v==='wall')view.map=true;clearSelection();return update()
 case 'help':return help()
 case 'more':return more()
 case 'sound':sound=!sound;write('sound',sound);beep(1);return update()
 case 'stop':return stop()
 case 'next':modal.close();stop();if(index===-1)return startShift(shift.id+1);return index<5?choose(index+1):missions()
 case 'retry':modal.close();return stop()
 case 'again':modal.close();stop();return run()
 case 'run':return run()
 case 'drop':if(state.pilot&&!paused&&!state.pilot.drop())notify('Drop limit reached.');return
 case 'speed':speed=speed===8?1:speed*2;return update()
 case 'reset':if(!state.pilot){snapshot();b=structuredClone(base);work.project().goalConfirmed=false;view.home();mode='select';changed(false,'Reset to original layout')}return
 case 'undo':if(history.length&&!state.pilot){b=history.pop();work.project().goalConfirmed=false;runReport=null;changed()}return
 case 'scan':state.fp=false;view.scan=!view.scan;view.home();return update()
 case 'map':state.fp=false;if(view.scan){view.scan=false;view.map=false}else view.map=!view.map
   if(!view.map&&(b.photo||b.custom||b.survey||b.world.floor||b.world.width!==13||b.world.depth!==8))notify('This floor uses the scaled map view.')
   view.home();return update()
 case 'plus':return zoom(.4)
 case 'minus':return zoom(-.4)
 case 'full':return (document.fullscreenElement?document.exitFullscreen():document.documentElement.requestFullscreen()).catch(()=>notify('Fullscreen unavailable here.'))
 case 'optimize':{
   if(state.pilot)stop()
   modal.close()
   const opt=optimize(b)
   if(!opt)return notify('Clear space around all three stars first.')
   snapshot();b.stops=opt.stops;changed();notify('Planned the shortest order for all stars.');return
 }
 }
}
document.addEventListener('click',e=>{const a=e.target.closest('[data-act]');if(a)act(a.dataset.act)})
modal.addEventListener('submit',e=>{
 e.preventDefault()
 const f=new FormData(e.target),name=f.get('name')?.trim()||'My warehouse'
 if(work.submit(e.target.id,f))return
 if(e.target.id==='conditions'){
   state.conditions=readConditions(f);work.edit('Conditions updated');runReport=null;write('conditions',state.conditions);modal.close();return update()
 }
 if(e.target.id==='profile'){
   snapshot();b.custom={id:f.get('model'),width:+f.get('width'),depth:+f.get('depth'),speed:+f.get('speed'),margin:+f.get('margin')}
   view.map=true;modal.close();changed(false,'Robot profile updated');return
 }
 if(e.target.id==='trace'){
   const data=empty(name,+f.get('w'),+f.get('d'));data.photo=background
   work.start(data,{build:true,settings:{}});mode='wall';update();return
 }
 if(e.target.id==='newform')return work.start(empty(name,+f.get('w'),+f.get('d')),{build:true,settings:{}})
})
async function openTrace(data,example=false){
 const anchor=$('title')
 try{
  const raw=await data,record=await readTrace(raw)
  if(anchor===$('title')&&modal.open){
   if(!example)work.trace(record,raw)
   traceView(ui,record)
   $('title').textContent=example?'Example · First Delivery':'Project trace · R'+work.rev().n
   modal.insertAdjacentHTML('beforeend','<div class="actions">'+btn('review','Back to review','link','ClipboardList')+'</div>')
  }
 }catch(e){if(modal.open)show('Trace unavailable','<p>'+esc(e.message)+'</p><div class="actions">'+btn('transfer','API & SDK')+'</div>')}
}
$('traceFile').onchange=e=>{
 const f=e.target.files[0]
 if(!f)return
 if(f.size>5*1024*1024)return show('Trace too large','<p>Select a trace under 5 MB.</p>')
 openTrace(f.text().then(raw=>JSON.parse(raw)))
}
$('file').addEventListener('change',async e=>{
 const f=e.target.files?.[0];if(!f)return
 try{
   await work.loadFile(f)
 }catch(err){show('Import unavailable','<p>'+esc(err.message)+'</p><div class="actions">'+btn('library','My worlds')+'</div>')}
})
const obj=id=>b.world.objects.find(o=>o.id===id)
const floorPoint=(x,y)=>{const p=view.floor(x,y);return {x:round(p.x),z:round(p.z)}}
const inBounds=p=>p.x>=0&&p.x<=b.world.width&&p.z>=0&&p.z<=b.world.depth
function addStop(p){
 if(b.stops.length>=16)return notify('Use up to 16 stops.')
 if(dist(p,b.goal)<.18||dist(p,b.stops.at(-1)||b.world.start)<.18)return notify('Choose a different stop.')
 const test=plan({...b,stops:[...b.stops,p]})
 if(!test.ok)return notify(test.error)
 snapshot();b.stops.push({...p});beep(1);changed()
}
function move(o,where,keep=false){
 if(o.locked){state.selected=o.id;state.ghost=null;update();return notify('Unlock this object to move it.')}
 if(!clear(where,b)){state.ghost=null;dirty=true;return notify('Choose a clear spot inside the floor.')}
 snapshot();Object.assign(o,where);changed(true)
 if(keep){state.selected=o.id;update()}
}
function place(id,p){
 if(state.pilot)return
 const o=obj(id)
 if(mode==='erase'){
   if(o?.locked)return notify('Switch to Move and unlock this item before erasing it.')
   if(o){snapshot();b.world.objects.splice(b.world.objects.indexOf(o),1);return changed(true)}
   if(id?.startsWith('@star')){snapshot();b.stars.splice(+id.slice(5),1);return changed()}
   if(id?.startsWith('@stop')){snapshot();b.stops.splice(+id.slice(5),1);return changed()}
   return notify('Tap a star, stop or object to erase it.')
 }
 if(mode==='wall')return notify('Drag to draw a wall or blocked area.')
 if(mode!=='select'){
   if(!inBounds(p))return notify('Choose a point on the floor.')
   if(mode==='start'||mode==='pad'||mode==='star'){
    if(mode==='star'&&b.stars.length>=3)return notify('Each world can have three stars.')
    const test=plan(b,mode==='start'?p:b.world.start,mode==='star'?[p]:[])
    if(mode==='star'&&!test.ok)return notify('Choose reachable floor.')
    if(mode==='star'&&b.stars.some(s=>dist(p,s)<.75))return notify('Leave space between stars.')
    if(b.world.objects.some(q=>p.x>=q.x&&p.z>=q.z&&p.x<=q.x+q.w&&p.z<=q.z+q.d))return notify('Choose open floor.')
    const start=mode==='start'
    snapshot()
    if(start)b.world.start=p
    else if(mode==='pad'){b.goal=p;work.project().goalConfirmed=true}
    else b.stars.push(p)
    if(mode!=='star')mode='select'
    return changed(start,start?'Start position edited':mode==='star'?'Star placed':'Destination updated')
   }
   if(b.world.objects.length>=128)return notify('This world has reached 128 objects.')
   const a=prop(mode,p.x,p.z,crypto.randomUUID())
   if(!clear(a,b))return notify('Choose a clear spot inside the floor.')
   snapshot();b.world.objects.push(a);beep();return changed(true)
 }
 if(o){state.selected=id===state.selected?null:id;beep();return update()}
 if(id==='@bot')return garage()
 if(id==='@goal')return notify(state.build?'Choose Goal to place the pad.':'Finish here to bank your stars.')
 if(id?.startsWith('@stop')){snapshot();b.stops.splice(+id.slice(5),1);return changed()}
 if(id?.startsWith('@star')){
    const q=b.stars[+id.slice(5)],i=b.stops.findIndex(t=>dist(t,q)<.05)
    if(i<0)return addStop(q)
    snapshot();b.stops.splice(i,1);return changed()
 }
 if(!inBounds(p)){clearSelection();return update()}
 const a=obj(state.selected)
 if(a)return move(a,{...a,x:round(p.x-a.w/2),z:round(p.z-a.d/2)})
 addStop(p)
}
canvas.addEventListener('pointerdown',e=>{
 if(!ready||grab||e.button!==0)return
 const x=e.clientX,y=e.clientY,h=view.hit(x,y)
 grab={x,y,dx:view.dx,dy:view.dy,id:h?.id,point:view.floor(x,y),pointer:e.pointerId}
 canvas.setPointerCapture(e.pointerId)
})
canvas.addEventListener('pointermove',e=>{
 const x=e.clientX,y=e.clientY
 if(!ready)return
 const pt=view.floor(x,y)
 if(!grab){
   const id=view.hit(x,y)?.id;state.hover=state.pilot?null:id
   canvas.style.cursor=state.pilot?'default':mode!=='select'?'crosshair':obj(id)?'grab':id?'pointer':inBounds(pt)?'crosshair':view.zoom>1?'grab':'default'
   dirty=true;return
 }
 if(e.pointerId!==grab.pointer)return
 const dx=x-grab.x,dy=y-grab.y
 if(Math.hypot(dx,dy)<5&&!grab.moved)return
 grab.moved=true
 const o=obj(grab.id)
 if(mode==='wall'&&!state.pilot){
   const a=grab.point
   const wall=state.wall={name:'Wall',id:'wall-'+crypto.randomUUID(),x:round(Math.min(a.x,pt.x)),z:round(Math.min(a.z,pt.z)),w:round(Math.abs(a.x-pt.x)),d:round(Math.abs(a.z-pt.z)),h:1.9,kind:'obstacle'}
   state.wallOK=wall.w>=.05&&wall.d>=.05&&b.world.objects.length<128&&clear(wall,b)
  }else if(o&&!state.pilot&&mode==='select'){
   state.ghost={...o,x:round(o.x+pt.x-grab.point.x),z:round(o.z+pt.z-grab.point.z)}
   state.ghostOK=clear(state.ghost,b);canvas.style.cursor='grabbing'
 }else if(view.zoom>1){view.dx=grab.dx+dx;view.dy=grab.dy+dy}
 dirty=true
})
canvas.addEventListener('pointerup',e=>{
 if(!grab||e.pointerId!==grab.pointer)return
 const g=grab;grab=null;dirty=true
 if(g.moved&&state.wall){
   if(state.wallOK){snapshot();b.world.objects.push(state.wall);beep();return changed(true)}
   state.wall=null;return notify('Draw a clear rectangle inside the map.')
 }
 if(g.moved&&state.ghost&&obj(g.id))return move(obj(g.id),state.ghost)
 if(!g.moved)place(g.id,floorPoint(g.x,g.y))
})
canvas.addEventListener('pointercancel',()=>{grab=null;state.wall=null;state.ghost=null;dirty=true})
canvas.addEventListener('pointerleave',()=>{state.hover=null;dirty=true})
canvas.addEventListener('wheel',e=>{e.preventDefault();zoom(e.deltaY<0?.15:-.15)},{passive:false})
document.addEventListener('keydown',e=>{
 if(modal.open||e.metaKey||e.altKey||e.key===' '&&e.target.closest('button'))return
 if(!state.fp&&e.key==='Tab'&&document.activeElement===canvas&&!state.pilot&&b.world.objects.length&&!e.shiftKey){
   const j=b.world.objects.findIndex(o=>o.id===state.selected)+1
   if(j<b.world.objects.length){e.preventDefault();state.selected=b.world.objects[j].id;update()}
   return
 }
 const o=obj(state.selected)
 if(!state.fp&&!state.pilot&&o&&e.key.startsWith('Arrow')){
   e.preventDefault()
   const s=e.shiftKey?.5:.2
   move(o,{...o,x:round(o.x+(e.key==='ArrowLeft'?-s:e.key==='ArrowRight'?s:0)),z:round(o.z+(e.key==='ArrowDown'?s:e.key==='ArrowUp'?-s:0))},true);return
 }
 if(e.key==='Escape'){state.fp=false;mode='select';clearSelection();view.home();return update()}
 const a=({' ':'run',r:'reset',z:'undo',m:'map',s:'scan',v:'onboard','+':'plus','-':'minus','?':'help'})[e.key.toLowerCase()]
 if(a&&!e.repeat){e.preventDefault();act(a)}
})
let background
$('drawing').addEventListener('change',async e=>{
 const file=e.target.files?.[0]
 if(!file)return
 try{
  if(!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>16*1024*1024)throw Error()
  const im=await createImageBitmap(file),c=document.createElement('canvas')
  const ratio=Math.min(1,1400/Math.max(im.width,im.height))
  c.width=Math.max(1,Math.round(im.width*ratio));c.height=Math.max(1,Math.round(im.height*ratio))
  const g=c.getContext('2d');g.fillStyle='white';g.fillRect(0,0,c.width,c.height);g.drawImage(im,0,0,c.width,c.height);im.close()
  background=c.toDataURL('image/jpeg',.81)
  show('Trace a floor plan','<img class="plan" src="'+background+'" alt="Selected floor plan"><p>Enter the full image dimensions in metres, then drag rectangles over walls and obstacles. The image stays in this browser and any project or layout file you export. Only the drawn shapes block the robot.</p><form id="trace"><label>Simulation name<input required maxlength="35" name="name" value="My floor plan"></label><div class="fields"><label>Width (m)<input name="w" type="number" min="4" max="80" step=".01" required></label><label>Depth (m)<input name="d" type="number" min="4" max="80" step=".01" required></label></div><button class="primary">Start tracing</button></form>','Simulation only')
 }catch{show('Image unavailable','<p>Use a JPEG, PNG or WebP floor plan up to 16 MB.</p>')}
})
