import {importWorld} from './model.mjs'

function gap(p,route){
 let best=Infinity
 for(let i=1;i<route.length;i++){
   const a=route[i-1],b=route[i],dx=b.x-a.x,dz=b.z-a.z
   const t=Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.z-a.z)*dz)/(dx*dx+dz*dz||1)))
   best=Math.min(best,Math.hypot(a.x+dx*t-p.x,a.z+dz*t-p.z))
 }
 return best
}
export async function readTrace(d){
 if(d.schema!=='brainsnn.robot-trace.v1'||typeof d.mission_json!=='string'||!['offline','nav2'].includes(d.mode)||
    !['failed','cancelled','completed'].includes(d.status)||typeof d.partial!=='boolean')throw Error('Expected a terminal job trace.')
 const bytes=new TextEncoder().encode(d.mission_json)
 if(!globalThis.crypto?.subtle)throw Error('Open the game over HTTPS or localhost to verify the mission file.')
 const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('')
 if(hash!==d.sha256)throw Error('Mission digest mismatch.')
 const m=JSON.parse(d.mission_json)
 if(m.schema!=='brainsnn.mission.v1'||m.motionAuthorized!==false||!m.goals?.length||!Array.isArray(m.route)||m.route.length<2||m.route.length>20000)throw Error('Invalid embedded mission.')
 const b=importWorld(m),w=b.world
 const valid=a=>a&&Number.isFinite(a.x)&&Number.isFinite(a.z)&&a.x>=0&&a.z>=0&&a.x<=w.width&&a.z<=w.depth
 if(!m.route.every(valid)||!Array.isArray(d.positions)||!d.positions.length||d.positions.length>4096||d.positions.length*m.route.length>12000000)throw Error('Invalid position series.')
 let prior=-Infinity
 const samples=d.positions.map(p=>{
   if(!valid(p)||!Number.isFinite(p.stamp)||p.stamp<prior||!Number.isInteger(p.goal)||p.goal<1||p.goal>m.goals.length||typeof p.arrived!=='boolean')throw Error('Invalid trace sample.')
   prior=p.stamp
   return {...p,gap:gap(p,m.route),elapsed:p.stamp-d.positions[0].stamp}
 })
 return {b,samples,route:m.route,peak:Math.max(...samples.map(p=>p.gap)),mode:d.mode,status:d.status,partial:d.partial}
}
export function traceView({$,show,btn},r){
 const {b,samples,route,peak,mode,status,partial}=r,w=b.world
 show('Plan and trace','<div class="routeId"><strong>'+(mode==='offline'?'Offline replay':'Reported Nav2 run')+'</strong> · '+status+' · '+samples.length+' samples<span>'+(partial?'Partial trace':'Read only')+'</span></div>'+
   '<canvas id="traceMap" width="1000" height="560" aria-label="Planned path and reported positions"></canvas>'+
   '<div class="routeId"><b class="planLine">Planned path</b> · <b class="actualLine">Reported positions</b></div>'+
   '<input aria-label="Position sample" id="scrub" type="range" min="0" value="'+(samples.length-1)+'" max="'+(samples.length-1)+'" step="1">'+
   '<div class="stats" id="sampleStats"></div><p class="small">Move the slider to inspect a sample. Peak offset from the nearest planned segment was '+peak.toFixed(3)+' m. Lines connect samples and can cut corners. This file verifies the mission digest only. Telemetry is supplied by the file.</p>'+
   '<div class="actions">'+btn('transfer','API & SDK','secondary','Cable')+btn('traceFile','Open trace','primary','Upload')+'</div>','Mission review')
 $('modal').className='api'
 const canvas=$('traceMap'),g=canvas.getContext('2d'),u=Math.min(946/w.width,506/w.depth)
 const X=x=>500+u*(x-w.width/2),Z=z=>280+u*(z-w.depth/2)
 function path(points){
   g.beginPath()
   for(const p of points)g.lineTo(X(p.x),Z(p.z))
 }
 function draw(){
  const n=Number($('scrub').value),s=samples[n]
  g.clearRect(0,0,1000,560)
  g.lineCap='round';g.lineJoin='round'
  g.fillStyle='#122738';g.strokeStyle='#587489';g.lineWidth=3
  if(w.floor)path(w.floor.map(([x,z])=>({x,z})))
  else{g.beginPath();g.rect(X(0),Z(0),w.width*u,w.depth*u)}
  g.closePath();g.fill();g.stroke()
  for(const o of w.objects){
    g.fillStyle=o.kind==='no-go'?'#83504e':'#435a70';g.fillRect(X(o.x),Z(o.z),o.w*u,o.d*u)
    g.lineWidth=1.5;g.strokeStyle='#9baec1';g.strokeRect(X(o.x),Z(o.z),o.w*u,o.d*u)
  }
  g.setLineDash([20,10]);path(route);g.strokeStyle='#51eafa';g.lineWidth=11;g.stroke()
  g.setLineDash([]);path(samples.slice(0,n+1));g.strokeStyle='#ffba44';g.lineWidth=5;g.stroke()
  for(const p of [...b.stops,b.goal]){
    g.beginPath();g.arc(X(p.x),Z(p.z),9,0,Math.PI*2);g.fillStyle='#49f0a8';g.fill()
  }
  g.beginPath();g.arc(X(s.x),Z(s.z),12,0,Math.PI*2);g.fillStyle='#ffbf44';g.fill();g.strokeStyle='white';g.lineWidth=4;g.stroke()
  $('sampleStats').innerHTML='<span><b>'+s.elapsed.toFixed(1)+' s</b>From first sample</span><span><b>'+s.goal+'</b>Goal</span><span><b>'+s.gap.toFixed(3)+' m</b>Path offset</span>'
 }
 $('scrub').oninput=draw;draw()
}
