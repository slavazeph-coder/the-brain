import {conditions,handling,previewHeading} from './field.mjs'
import {renderCamera} from './camera.mjs'
import {digest} from './project.mjs'
import {icon as I} from './icons.mjs'

export function cameraControls({$,state,board}){
 let last=0,invalid=true
 function sync(){
   const b=board(),show=b.world.objects.length<=128&&b.world.width>0&&b.world.depth>0
   $('onboard').hidden=!show
   if(!show)state.fp=false
   document.body.classList.toggle('fp',state.fp)
   document.body.classList.toggle('arcade',state.conditions.arcade)
   const title=state.fp?'Return to floor':'Onboard view'
   $('onboard').setAttribute('aria-label',title)
   $('onboard').setAttribute('aria-pressed',!!state.fp)
   $('camTitle').innerHTML=I('Video',17)+'<span>'+title+'</span>'+I(state.fp?'Minimize':'Maximize',15)
   $('feed').classList.toggle('night',!!state.level?.night)
   invalid=true
 }
 function draw(now){
   if($('onboard').hidden||(!invalid&&(!state.pilot||now-last<(state.fp?54:96))))return
   const p=state.pilot,b=board(),cam=$('feed'),width=state.fp?704:320
   if(cam.offsetWidth===0)return
   const e=p?.ep,pose=e?.truePose||{...b.world.start,th:previewHeading(b,state.result)}
   if(cam.width!==width){cam.width=width;cam.height=width*9/16}
   let route=state.result.route
   if(e){
     route=[pose]
     if(e.path)for(let i=e.progress;i<e.path.x.length;i++)route.push({x:e.path.x[i],z:e.path.z[i]})
   }
   if(invalid||p&&p.time!==lastTick)renderCamera(cam,b,pose,e?.extras||[],route)
   lastTick=p?.time;invalid=false;last=now
 }
 let lastTick
 return {sync,draw}
}

export function settingsDialog({$,board,show,btn,state}){
 const s=state.conditions
 const option=(val,name)=>'<option value="'+val+'" '+(s.surface===val?'selected':'')+'>'+name+'</option>'
 const check=(key,label)=>'<label class="tick"><input type="checkbox" name="'+key+'" '+(s[key]?'checked':'')+'>'+label+'</label>'
 show('Driving conditions','<p>See how a load changes acceleration and braking. These settings stay with this project revision.</p>'+
   '<form id="conditions"><label>Payload <b id="loadLabel"></b><input type="range" name="payload" min="0" max="100" step="5" value="'+s.payload+'"></label>'+
   '<label>Floor traction<select name="surface">'+option('sealed','Dry concrete')+option('damp','Low grip')+option('slick','Very low grip')+'</select></label>'+
   '<p class="estimate" id="estimate"></p>'+check('drift','Add wheel odometry drift')+check('blackout','Lose front depth for 3.5 seconds')+check('arcade','Use arcade artwork')+
   '<p class="small">These estimates use an illustrative robot mass. The front depth sensor and forward view are simulated separately. Conditions stay in the simulator.</p>'+
   '<div class="actions">'+btn('defaults','Reset','secondary','RotateCcw','type="button"')+'<button class="primary">Apply settings</button></div></form>','Simulator')
 const form=$('conditions')
 function estimate(){
   const b=board(),c=readConditions(new FormData(form)),model=handling(b,c)
   $('loadLabel').textContent=model.loadKg.toFixed(1)+' kg · '+c.payload+'% of '+model.baseKg+' kg tare'
   $('estimate').textContent=model.maxAccel.toFixed(2)+' m/s² acceleration limit  ·  '+model.maxYawAccel.toFixed(2)+' rad/s² turn acceleration'
 }
 form.oninput=estimate;estimate()
}
export function readConditions(f){
 return conditions({payload:f.get('payload'),surface:f.get('surface'),blackout:f.has('blackout'),drift:f.has('drift'),arcade:f.has('arcade')})
}

const startService=`umask 077
export BRAINSNN_TOKEN="$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')"
python3 edge_api.py &`
export const examples={
 Python:`from pathlib import Path
from uuid import uuid4
from brainsnn import Client

api = Client()
data = Path("mission.json").read_bytes()
print(api.validate(data))
job = api.replay(data, key=uuid4().hex)
print(api.wait(job["id"]))
print(api.events(job["id"]))`,
 'Node.js':`import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { Client } from './node-sdk/index.mjs'

const api = new Client()
const data = await readFile('mission.json')
console.log(await api.validate(data))
const job = await api.replay(data, { key: randomUUID() })
console.log(await api.wait(job.id))
console.log(await api.events(job.id))`,
 REST:`base=http://127.0.0.1:8765/v1
auth() { printf 'Authorization: Bearer %s\\n' "$BRAINSNN_TOKEN"; }
auth | curl --noproxy '*' -fsS "$base/missions/validate" -H @- \\
  -H "Content-Type: application/json" --data-binary @mission.json
key="$(python3 -c 'import uuid;print(uuid.uuid4().hex)')"
auth | curl --noproxy '*' -fsS "$base/replays" -H @- -H "Idempotency-Key: $key" \\
  -H "Content-Type: application/json" --data-binary @mission.json`
}
export function developerTools({$,state,board,esc,show,btn,report,download,mission,project}){
 let selected='Python'
 const code=(id,txt)=>'<div class="code"><pre id="'+id+'">'+esc(txt)+'</pre>'+btn('copy:'+id,'','icon','Copy','aria-label="Copy '+(id==='serve'?'startup command':'example')+'"')+'</div>'
 function transfer(){
   const ck=project.check()
   const b=board(),p=state.result,r=b.custom||{id:b.bot}
   const valid=ck.ok
   const source=b.survey&&!b.world.floor?'Survey for local review':'Simulation only'
   show('Robot API & SDK',
     '<div class="routeId">'+I('Bot',20)+'<strong>'+esc(r.id)+'</strong> · '+(b.stops.length+1)+' goal'+(b.stops.length?'s':'')+' · '+(p.ok?p.distance.toFixed(1)+' m':'Blocked')+'<span>'+source+'</span></div>'+
     '<div class="actions export"><a class="primary" download href="./BrainSNN-Robot-SDK.zip">'+I('Download',18)+'Robot SDK</a>'+btn('download','Mission JSON','secondary','FileJson',valid?'':'disabled')+btn('trial','Test 5 scenarios','secondary','Gauge',valid?'':'disabled')+'</div>'+
     (valid?'<p class="quick"><strong>Replay this revision</strong> · Unzip the SDK, place the downloaded <code>mission.json</code> next to <code>try_sdk.py</code>, then run</p>'+code('quickCmd','python3 try_sdk.py mission.json --trace my-run.json')+'<p class="small">Return <code>my-run.json</code> here to attach the trace to R'+project.rev().n+'. '+btn('traceFile','Open trace','link','Upload')+'</p><p id="missionHash" class="hash"></p>':'<div class="problem">'+esc(ck.issues.join(' '))+'</div>')+
     '<div class="actions">'+btn('bundle','Export project','secondary','Download')+btn('review','Project review','secondary','ClipboardList')+btn('demoTrace','First Delivery example','link','Route')+'</div>'+
     '<p class="small">Both offline tools also accept the complete project. Use <code>route-project-R'+project.rev().n+'.json</code> in place of <code>mission.json</code> for <code>try_sdk.py</code> or <code>node scenarios.mjs</code>. The local HTTP API takes Mission JSON only.</p>'+
     '<h3>1. Start the local service</h3><p>For a persistent API, place <code>mission.json</code> beside <code>edge_api.py</code> and run this in that directory.</p>'+code('serve',startService)+
     '<h3>2. Validate and replay</h3><p>Use the same shell. Save the Python or Node.js example as <code>demo.py</code> or <code>demo.mjs</code>, then run it with Python 3 or Node 20+.</p>'+
     '<div class="tabs" id="languages"></div><div id="sample"></div>'+
     '<details><summary>3. Connect a physical robot</summary><p>Import a reviewed, observed BrainSNN World map. Match the footprint and goal locations to a commissioned robot. Use the SDK’s <code>stage</code> method to queue the exported survey for on-site review.</p><p>A local operator verifies the map transform, exact file digest, robot limits, localization and independent stop system. The separate operator tool sends approved goals to ROS 2 Jazzy / Nav2. See API.md and README.md inside the kit.</p><p>Game maps cannot be staged. Neither the browser nor the HTTP API can enable motion. This adapter still requires hardware qualification.</p></details>'+
     '<h3>4. Compare the recorded path</h3><p>Save a job with <code>run_trace.py</code> to inspect its reported positions against the plan. The example is an offline API replay.</p>'+
     '<div class="actions files">'+btn('demoTrace','Example trace','link','Route')+btn('traceFile','Open trace','link','Upload')+'</div>'+
     '<div class="actions files">'+btn('import','Import map','link','Upload')+btn('layout','Game layout','link','Box')+(report()?btn('log','Run log','link','Download'):'')+'<a class="link" href="./openapi.json" download>OpenAPI</a></div>',
     esc(project.project().title)+' · R'+project.rev().n)
   $('modal').className='api';language(selected)
   const h=$('missionHash')
   if(h)digest(ck.data).then(v=>h.textContent='Mission SHA-256 · '+v).catch(()=>h.textContent='Use HTTPS to check the mission hash.')
 }
 function language(key){
   if(!Object.hasOwn(examples,key))return
   selected=key
   $('languages').innerHTML=Object.keys(examples).map(n=>btn('lang:'+n,n,n===key?'on':'')).join('')
   $('sample').innerHTML=code('example',examples[key])
 }
 async function copy(id){
   const block=$(id),button=block.nextElementSibling
   try{await navigator.clipboard.writeText(block.textContent);button.innerHTML=I('Check');setTimeout(()=>button.innerHTML=I('Copy'),1800)}
   catch{const range=document.createRange();range.selectNodeContents(block);getSelection().removeAllRanges();getSelection().addRange(range);button.textContent='Select'}
 }
 return {transfer,language,copy}
}
