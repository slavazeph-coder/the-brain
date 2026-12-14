// This bridge accepts only proposals for the authored Room Starter scene.
// Scene identity here is a compatibility check, never a survey attestation.
import {empty,plan,robots,round} from './model.mjs'
import {drawRoomFloor,drawRoomItem} from './room-view.mjs'

const binding=Object.freeze({
 schema:'brainsnn.room-design.draft1',
 sourceSha256:'cb09b5704bda9f4d7a880a2d97e38fe97f15d0695ec633f6c165ca259a7875ea',
 sceneSha256:'3ad19ac102abd0b5784af796867a0116d07364a428f03aff07afc5c410cba333',
 revision:0
})
const table='1ca44213-a0ce-598c-a63c-9306a0367bd7',wall='1e58a1e1-5f8b-59c8-afb0-4abe8cb7525b'
const base={paint:'chalk',floor:'stone',piece:'full',shift:0}
const materials={oak:'oak-natural',walnut:'walnut-smoked'}
const compact=[1.04,.42,.48]
function requireDraft(ok){
 if(!ok)throw Error('Use an original Living room design JSON with the matching scene and supported finishes and furniture.')
}
function keys(value,list){
 return value && typeof value==='object' && Object.keys(value).length===list.length && list.every(k=>Object.hasOwn(value,k))
}
function verify(d){
 requireDraft(['chalk','sage','clay','ink'].includes(d.paint)&&['stone','oak','walnut'].includes(d.floor)&&
   ['full','small','none'].includes(d.piece)&&Number.isInteger(d.shift)&&d.shift>=0&&d.shift<=95&&(d.piece!=='none'||!d.shift))
}
export function roomDraft(d){
 verify(d)
 const edits=[]
 if(d.paint!=='chalk')edits.push({op:'finish',componentId:wall,face:'+z',materialId:'paint-'+d.paint})
 if(d.floor!=='stone')edits.push({op:'finish',componentId:'floor',face:'top',materialId:materials[d.floor]})
 if(d.piece==='none')edits.push({op:'hide',componentId:table})
 if(d.piece==='small')edits.push({op:'replace',componentId:table,assetId:'compact-table',sizeMeters:[...compact]})
 if(d.shift)edits.push({op:'move',componentId:table,translationMeters:[0,0,d.shift/100],yawDegrees:0})
 return {...binding,edits}
}
export function readRoom(data){
 requireDraft(keys(data,[...Object.keys(binding),'edits'])&&Object.entries(binding).every(([k,v])=>data[k]===v)&&Array.isArray(data.edits)&&data.edits.length>0&&data.edits.length<=4)
 const d={...base}
 for(const edit of data.edits){
   requireDraft(edit&&typeof edit==='object')
   if(edit.op==='finish'){
     if(edit.componentId===wall)d.paint=String(edit.materialId).slice(6)
     if(edit.componentId==='floor')d.floor=Object.keys(materials).find(k=>materials[k]===edit.materialId)
   }else if(edit.op==='hide')d.piece='none'
   else if(edit.op==='replace')d.piece='small'
   else if(edit.op==='move')d.shift=Math.round(edit.translationMeters?.[2]*100)
 }
 // Match the full set, including each face, dimension, rotation and duplicate.
 const edits=roomDraft(d).edits
 requireDraft(edits.length===data.edits.length&&edits.every(expected=>data.edits.some(value=>
   keys(value,Object.keys(expected))&&Object.entries(expected).every(([k,v])=>JSON.stringify(value[k])===JSON.stringify(v)))))
 return d
}
export function roomBoard(d,bot='pip'){
 verify(d);requireDraft(Object.hasOwn(robots,bot))
 const b=empty('Living room',5.4,4.2)
 b.bot=bot;b.world.start={x:.85,z:1.95};b.goal={x:4.55,z:1.95}
 b.stars=[{x:1.05,z:2.95},{x:2.7,z:3.65},{x:4.35,z:2.95}]
 b.world.geometrySource={kind:'living-room',name:d.paint+'/'+d.floor,
   warnings:['Authored room. The original unseen floor remains blocked. Finishes have no effect on traction.']}
 b.world.objects=[
   {id:'97aa25c0-b6e3-5531-93bf-af58724d1fcf',name:'Sofa',kind:'obstacle',x:1.36,z:.18,w:2.68,d:.9,h:.86,note:'room/sofa'},
   // Exact union of the starter's 32 unknown cells, even after hiding the table.
   {id:'room-occlusion',name:'Unseen floor',kind:'unknown',x:2.1,z:1.71,w:1.2,d:.64,h:.04,note:'room/unknown',locked:true}
 ]
 if(d.piece!=='none'){
   const [w,h,depth]=d.piece==='small'?compact:[1.6,.42,.78]
   b.world.objects.push({id:table,name:'Coffee table',kind:'obstacle',x:round(2.7-w/2),z:round(2.03-depth/2+d.shift/100),w,d:depth,h,note:'room/table'})
 }
 return b
}
// An unrelated imported world, a custom robot or a manually edited plan
// must never be overwritten by applying the template.
export function designFor(b){
 const w=b?.world
 if(!w||w.geometrySource?.kind!=='living-room'||typeof w.geometrySource.name!=='string'||w.provenance!=='authored'||b.custom||b.photo||b.survey||w.floor||w.fleet||b.stops.length)return null
 const [paint,floor]=w.geometrySource.name.split('/'),obj=w.objects.find(o=>o.id===table)
 const piece=!obj?'none':obj.w===compact[0]?'small':'full'
 const shift=obj?Math.round((obj.z+obj.d/2-2.03)*100):0
 const d={paint,floor,piece,shift}
 let expected
 try{expected=roomBoard(d,b.bot)}catch{return null}
 const geometry=a=>JSON.stringify([a.world.width,a.world.depth,a.world.start,a.goal,a.stars,a.world.name,a.world.mapReviewed,a.world.scaleReviewed,
   a.world.objects.map(({id,name,x,z,w,d,h,kind,note,locked})=>[id,name,x,z,w,d,h,kind,note,locked])])
 return geometry(b)===geometry(expected)?d:null
}
function thumbnail(canvas,b,route){
 const g=canvas.getContext('2d'),u=100
 g.save();g.beginPath();g.rect(0,0,540,420);g.clip()
 drawRoomFloor(g,b.world,0,0,u)
 for(const o of b.world.objects)drawRoomItem(g,o,o.x*u,o.z*u,u)
 if(route.ok){
   g.beginPath()
   for(const p of route.route)g.lineTo(p.x*u,p.z*u)
   g.lineWidth=13;g.lineJoin='round';g.strokeStyle='#153d49';g.stroke()
   g.lineWidth=7;g.strokeStyle='#8bffff';g.stroke()
 }
 for(const [p,color,label] of [[b.world.start,'#092f44','S'],[b.goal,'#0a694b','G']]){
   g.beginPath();g.arc(p.x*u,p.z*u,29,0,Math.PI*2);g.fillStyle=color;g.fill()
   g.lineWidth=4;g.strokeStyle='#fff';g.stroke()
   g.font='bold 32px Inter, sans-serif';g.textAlign='center';g.fillStyle='white';g.fillText(label,p.x*u,p.z*u+11)
 }
 for(const p of b.stars){
   g.beginPath()
   for(let j=0;j<10;j++){
     const r=j%2?9:22,t=j*Math.PI/5
     g.lineTo(p.x*u+Math.sin(t)*r,p.z*u-Math.cos(t)*r)
   }
   g.closePath();g.fillStyle='#ffe454';g.strokeStyle='#915017';g.lineWidth=3;g.fill();g.stroke()
 }
 g.restore()
}
export function openRoom({panel,start,download,board,applyRoom},data){
 const last=!data&&applyRoom&&designFor(board?.())
 const d=data?readRoom(data):last||{...base,paint:'sage',floor:'oak'}
 const select=(id,label,options)=>'<label>'+label+'<select class="secondary sm" id="room-'+id+'">'+Object.entries(options).map(([v,name])=>'<option value="'+v+'">'+name+'</option>').join('')+'</select></label>'
 panel('Living room',
   '<div id="room-sheet"><div class="spaceFocus"><canvas class="planGraphic" width="540" height="420" role="img" aria-label="Living room route from start to goal"></canvas>'+
   '<div aria-live="polite"><div class="miniTag">5.4 × 4.2 m</div><h3 id="room-gap"></h3><p id="room-status"></p></div></div>'+
   '<p class="spaceText">Collect three stars and reach G. Try moving the table to create an 80 cm gap, then compare Pip and Rover. The striped area under the original table stays blocked.</p>'+
   '<div class="fields">'+select('piece','Coffee table',{full:'Original',small:'Compact',none:'Remove'})+
   select('bot','Robot',{pip:'Pip',rover:'Rover',atlas:'Atlas'})+
   select('paint','Wall · 14.58 m²',{chalk:'Chalk',sage:'Sage',clay:'Clay',ink:'Ink'})+
   select('floor','Floor · 22.68 m²',{oak:'Oak',walnut:'Walnut',stone:'Stone'})+'</div>'+
   '<label class="spaceText"><span id="room-distance"></span><input id="room-shift" type="range" min="0" max="95" step="1"></label>'+
   '<div class="actions"><button class="secondary sm" id="room-reset">Original</button><button class="secondary sm" id="room-target">Set 80 cm gap</button><button class="secondary sm" id="room-download">Design JSON</button></div>'+
   '<div class="actions"><button class="link" data-act="projects">Projects</button><button class="primary" id="room-play">'+(last?'Apply to project':'Create game project')+'</button></div>'+
   '<p class="small">Simulation only. Wall and floor finishes are visual. Robot handling is set in Conditions. The sofa gap alone cannot establish that a robot will fit.</p></div>',
   data?'Room design import':last?'Edit this project':'New project · Room design')
 const root=document.getElementById('room-sheet'),el=k=>root.querySelector('#room-'+k)
 el('bot').value=last?board().bot:'pip'
 let b,note
 function draw(){
   if(d.piece==='none')d.shift=0
   for(const key of Object.keys(d))el(key).value=d[key]
   b=roomBoard(d,el('bot').value)
   const result=plan(b),gap=(d.piece==='small'?71:56)+d.shift
   el('gap').textContent=d.piece==='none'?'Table removed':gap+' cm gap'
   note=el('gap').textContent+' · '+d.paint+' / '+d.floor+' · '+robots[b.bot].name
   el('status').textContent=result.ok?robots[b.bot].name+' · '+result.distance.toFixed(2)+' m planned':result.error
   el('distance').textContent='Move away from sofa · '+d.shift+' cm'
   el('shift').disabled=d.piece==='none'
   el('target').disabled=d.piece==='none'||gap===80
   el('download').disabled=!roomDraft(d).edits.length
   el('play').textContent=result.ok?(last?'Apply to project':'Create game project'):(last?'Apply blocked layout':'Open in Build')
   thumbnail(root.querySelector('canvas'),b,result)
 }
 for(const key of Object.keys(d))el(key).oninput=()=>{d[key]=key==='shift'?Number(el(key).value):el(key).value;draw()}
 el('bot').oninput=draw
 el('reset').onclick=()=>{Object.assign(d,base);draw()}
 el('target').onclick=()=>{d.shift=d.piece==='small'?9:24;draw()}
 el('download').onclick=()=>download(roomDraft(d),'room-design')
 el('play').onclick=()=>{
   if(last)return applyRoom(b,note)
   start(b,{build:!plan(b).ok,settings:{},note,source:{kind:'room-design',id:binding.sceneSha256,sourceSha256:binding.sourceSha256,revision:binding.revision}})
 }
 draw()
}
