// Robot Lab uses a separate tabletop coordinate system. The link to the route
// is an exercise selected by a player, never an inferred physical transform.
import { recordings, drawTabletop } from './tabletop-runs.mjs'

const runs = recordings.map(raw=>JSON.parse(raw))
const nameOf = run=>run.request.model+' / '+run.request.controller
const last = r=>r.plays.at(-1)
const stationary = r=>r?.tabletop && r.tabletop.revision===r.n && r.tabletop.arrivalAt===last(r)?.at
const scoreOf = result => result.passed ?
  1 + Number(result.duration_s <= 3) + Number(result.grasp.slip_mm < 8) : 0

// Never persist a user-supplied receipt as local evidence. External recordings
// are display-only and bounded before the orthographic projection touches them.
export function readTabletop(raw) {
  const fail=()=>{ throw Error('Choose a tabletop simulation JSON saved by Robot Lab.') }
  if (typeof raw!=='string'||raw.length>500000) fail()
  let data
  try { data=JSON.parse(raw) } catch { fail() }
  const {request:q,scene:s,receipt:a}=data||{},r=a?.result,g=r?.grasp
  const unit=(n,max=20)=>Number.isFinite(n)&&n>=0&&n<=max
  const tuple=(v,len)=>Array.isArray(v)&&v.length===len&&v.every(n=>unit(n))
  if (!s||!tuple(s.bounds,3)||s.bounds.some(n=>n<0.01)||!unit(s.radius)||!s.radius||
      !Array.isArray(s.obstacles)||s.obstacles.length>64) fail()
  const within=(v)=>tuple(v,3)&&v.every((n,i)=>n<=s.bounds[i])
  if (![s.pick,s.place,q?.start].every(within)||
      !s.obstacles.every(v=>tuple(v,6)&&v.slice(0,3).every((n,i)=>n<=v[i+3]&&v[i+3]<=s.bounds[i]))) fail()
  if (q.robot!=='tabletop'||a?.robot!=='tabletop'||r?.schema!=='brainsnn-proposal-result/v1'||
      r.robot!=='tabletop'||r.simulation_only!==true||r.hardware_dispatch!==false||r.physical_validated!==false||
      r.action_space!=='xyz_m_open0_closed1'||typeof r.passed!=='boolean'||
      r.model!==q.model||r.controller!==q.controller||a.site_id!==q.site_id||a.revision!==q.revision||
      !['auto','direct','lift','detour','learned'].includes(q.model)||
      !['adaptive','feedback','snn','fixed'].includes(q.controller)) fail()
  if (!Array.isArray(r.actions)||r.actions.length>1500||!unit(r.dt,1)||r.dt<0.001||
      !r.actions.every(v=>tuple(v,4)&&within(v.slice(0,3))&&[0,1].includes(v[3]))||
      !unit(r.duration_s,1500)||!unit(r.distance_m,500)||!unit(q.mass_kg)||!unit(q.friction)||
      (g&&(!unit(g.slip_mm,1000)||!unit(g.peak_force_n,1000)||g.physical_robot!==false))||
      (r.passed&&(!r.actions.length||!r.motion_passed||g?.passed!==true||g.held!==true||g.dropped!==false))) fail()
  return data
}

export function tabletopLabel(r) {
  if(r.tabletop) return (stationary(r)?'':'Earlier arrival · ')+r.tabletop.summary
  return last(r)?.zone ? 'Choose a grip and path for the tray challenge' : 'Try the tray challenge · Reach the zone to save a result'
}

export function stationRecord(r,index) {
  const arrival=last(r)
  if (arrival?.zone!==true||arrival.status!=='reached'||!arrival.at) throw Error('Reach the goal zone on this revision first.')
  if (!Number.isInteger(index)||index<0||index>=runs.length) throw Error('Only bundled simulations can earn challenge stars.')
  const run=runs[index],a=run.receipt,y=a.result,score=scoreOf(y)
  const result=y.passed?'held':y.reason==='collision'?'blocked':'dropped'
  return {
    schema:'brainsnn.tabletop-exercise.v1', revision:r.n, arrivalAt:arrival.at,
    simulationOnly:true, motionAuthorized:false, handoff:'unconfirmed',
    summary:'Recorded exercise · '+nameOf(run)+' · '+result+' · '+score+'/3 stars',
    recording:a.plan_id, resultSha256:a.result_sha256, sceneSha256:a.scene_sha256,
    controller:y.controller, route:y.policy, model:y.model, reason:y.reason, score,
    toolSeconds:y.actions.length?y.duration_s:null, slipMm:y.grasp?.slip_mm??null,
    objectKg:y.mass_kg, friction:y.friction
  }
}

// No transport is opened here. User-chosen local files stay in this panel.
export function openTabletop({panel,rev,save,btn,review}) {
  const revision=rev(),arrival=last(revision)
  const eligible=arrival?.zone===true&&arrival.status==='reached'&&!!arrival.at
  panel('Move the print to the tray',
    '<div id="armLab">'+
    '<p>Choose a path and grip. Earn a star for clearing the barrier and holding the print, plus one each for tool time ≤ 3 s and slip under 8 mm.</p>'+
    '<div class="actions"><select id="armChoice" aria-label="Planner and grip controller"></select>'+
    '<button type="button" id="armView" class="secondary sm" aria-pressed="false">Top view</button></div>'+
    '<canvas id="armStage" class="planGraphic" role="img" aria-label="Print, gripper, barrier and tray"></canvas>'+
    '<div class="actions"><button type="button" id="armPlay" class="secondary sm">Play</button>'+
    '<input type="range" id="armScrub" aria-label="Tool frame" min="0" value="0"><span id="armClock" class="small"></span></div>'+
    '<p class="spaceText" role="status" id="armScore"></p><p class="small" id="armData"></p>'+
    '<p class="small" id="armContext"></p>'+
    '<div class="actions">'+btn('review','Review','secondary sm')+
    (eligible?'<button class="primary sm" type="button" id="armSave">Save challenge</button>':btn('launch','Run mission','primary sm'))+
    '<button class="link" type="button" id="armReceipt">Save JSON</button><a class="link" id="armInspect" target="_blank" rel="noopener" hidden>Open developer platform ↗</a></div>'+
    '<details><summary>Compare a Robot Lab JSON</summary>'+
    '<p class="small">Load a local tabletop recording for playback only. The file stays in this panel. Only bundled recordings earn challenge stars.</p>'+
    '<input type="file" id="armImport" aria-label="Local tabletop recording" accept="application/json,.json">'+
    '<p class="small warn" role="alert" id="armError"></p></details></div>')
  const root=document.getElementById('armLab')
  const el=key=>root.querySelector('#arm'+key)
  const choice=el('Choice'),stage=el('Stage'),scrub=el('Scrub'),play=el('Play')
  Object.assign(stage.style,{height:'clamp(155px,28vh,270px)',marginTop:'12px'})
  Object.assign(scrub.style,{minWidth:'60px',flex:1,padding:'0',accentColor:'var(--cyan)'})
  Object.assign(choice.style,{maxWidth:'100%',fontSize:'16px',padding:'8px',borderRadius:'8px',background:'#0a1727'})
  for (const [i,run] of runs.entries()) choice.add(new Option(nameOf(run),i))
  let selected,extra=null,frame=0,id=0,top=false,selection=0,importId=0
  function paint() {
    if (root.isConnected&&selected) drawTabletop(stage,selected,frame,top)
  }
  function pause() {
    cancelAnimationFrame(id)
    id=0
  }
  function seek(n) {
    const {actions,dt}=selected.receipt.result
    frame=Math.max(0,Math.min(n,actions.length))
    scrub.value=frame
    play.textContent=id?'Pause':frame&&frame===actions.length?'Replay':'Play'
    el('Clock').textContent=actions.length?(frame*dt).toFixed(2)+' s · '+(actions[frame-1]?.[3]?'Closed':'Open'):'No path'
    paint()
  }
  function choose(n) {
    pause()
    selection=n
    const imported=n===runs.length
    selected=imported?extra:runs[n]
    choice.value=n
    const y=selected.receipt.result,q=selected.request
    const status=y.passed?'Barrier clear. Grip held.':y.reason==='collision'?'The path hits the barrier. No tool motion returned.':
      y.grasp?.dropped?'Grip lost. Only the proposed tool path plays.':'Check failed.'
    const timed=y.actions.length?y.duration_s.toFixed(2)+' s · '+y.distance_m.toFixed(3)+' m':'No motion'
    const grip=y.grasp?' · '+y.grasp.slip_mm.toFixed(2)+' mm slip · '+y.grasp.peak_force_n.toFixed(2)+' N peak':''
    el('Score').textContent=(imported?'Unverified file':scoreOf(y)+' / 3 stars')+' · '+status
    el('Data').textContent=timed+grip+' · '+Math.round(q.mass_kg*1000)+' g · Friction '+q.friction
    el('Context').textContent=(imported?'Imported recording. ':eligible?'Goal reached in '+arrival.seconds+' s. ':'Reach the goal zone to save this challenge. ')+
      'Recorded tabletop simulation with a separate grip test. The site and physical handoff remain unverified.'
    stage.setAttribute('aria-label',nameOf(selected)+' · '+status)
    scrub.max=Math.max(1,y.actions.length)
    play.disabled=scrub.disabled=!y.actions.length
    el('Receipt').disabled=imported
    const inspect=el('Inspect')
    inspect.hidden=imported||!location.pathname.startsWith('/world/play/')
    if(!inspect.hidden)inspect.href='/platform/index.html'
    else inspect.removeAttribute('href')
    if(eligible)el('Save').disabled=imported
    seek(0)
  }
  choice.onchange=()=>choose(+choice.value)
  scrub.oninput=()=>{pause();seek(+scrub.value)}
  el('View').onclick=()=>{
    top=!top
    el('View').setAttribute('aria-pressed',String(top))
    paint()
  }
  play.onclick=()=>{
    if(id){pause();seek(frame);return}
    const {actions,dt}=selected.receipt.result
    if(frame===actions.length)seek(0)
    const epoch=performance.now()-frame*dt*1000
    function tick(now){
      if(!root.isConnected||!root.closest('dialog[open]')){pause();return}
      const n=Math.max(0,Math.floor((now-epoch)/(dt*1000)))
      if(n>=actions.length)pause()
      else id=requestAnimationFrame(tick)
      if(n!==frame)seek(n)
    }
    id=requestAnimationFrame(tick)
    seek(frame)
  }
  if(eligible)el('Save').onclick=()=>{
    if(selection>=runs.length||rev()!==revision||last(revision)!==arrival)return
    pause()
    revision.tabletop=stationRecord(revision,selection)
    save()
    review()
  }
  el('Receipt').onclick=()=>{
    if(selection>=runs.length)return
    const href=URL.createObjectURL(new Blob([recordings[selection]],{type:'application/json'}))
    Object.assign(document.createElement('a'),{href,download:'brainsnn-tabletop.json'}).click()
    setTimeout(()=>URL.revokeObjectURL(href),1000)
  }
  el('Import').onchange=async event=>{
    const file=event.target.files[0],token=++importId
    el('Error').textContent=''
    if(!file)return
    try {
      if(file.size>500000)throw Error('Use a recording under 500 KB.')
      const data=readTabletop(await file.text())
      if(token!==importId||!root.isConnected)return
      extra=data
      if(choice.length>runs.length)choice.remove(runs.length)
      choice.add(new Option('File · '+nameOf(extra),runs.length))
      choose(runs.length)
    } catch(error) {
      if(token===importId)el('Error').textContent=error.message
    }
  }
  const observer=new ResizeObserver(()=>{
    if(!root.isConnected||!root.closest('dialog[open]')){observer.disconnect();pause()}
    else paint()
  })
  observer.observe(stage)
  choose(Math.max(0,runs.findIndex(run=>run.receipt.plan_id===revision.tabletop?.recording)))
}
