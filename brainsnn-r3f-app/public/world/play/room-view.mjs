// Shared metric plan view for the design sheet and the playing surface.
const finishes={oak:['#c2915e','#d5a76e','#bf925f','#d1a976'],walnut:['#815844','#855d47','#875a46','#754e3c'],stone:['#c6c3bc','#b3b4b1','#bcbeb9','#cccac6']}
const paint={chalk:'#ebe1ca',sage:'#98b8a0',ink:'#476174',clay:'#d18466'}
export function drawRoomFloor(g,w,x,y,unit){
 if(w.geometrySource?.kind!=='living-room'||typeof w.geometrySource.name!=='string'||w.width!==5.4||w.depth!==4.2)return
 const [wall,floor]=w.geometrySource.name.split('/')
 if(!Object.hasOwn(paint,wall)||!Object.hasOwn(finishes,floor))return
 g.save();g.translate(x,y);g.scale(unit,unit)
 g.fillStyle='#6b5645';g.fillRect(0,0,w.width,w.depth)
 const planks=finishes[floor],stone=floor==='stone',width=stone?.6:1.8,depth=stone?.6:.2
 for(let j=0;j*depth<4.2;j++){
   for(let i=stone?0:-1;i*width<5.4;i++){
     g.fillStyle=planks[(j*3+i+1)%planks.length]
     g.fillRect(i*width+(stone?0:j%3*.6),j*depth,width-.009,depth-.009)
   }
 }
 const shade=g.createLinearGradient(0,0,0,.6)
 shade.addColorStop(0,'#221c24a6');shade.addColorStop(1,'#221c2400')
 g.fillStyle=shade;g.fillRect(0,0,w.width,.6)
 g.fillStyle=paint[wall];g.fillRect(0,0,5.4,.14)
 g.fillStyle='#ffffff70';g.fillRect(0,0,5.4,.026)
 g.fillStyle='#1c283338';g.fillRect(0,.14,5.4,.02)
 g.restore()
}
export function drawRoomItem(g,o,x,y,unit,active=false){
 if(o.kind==='unknown'?o.note!=='room/unknown':o.kind!=='obstacle'||!['room/sofa','room/table'].includes(o.note))return false
 if(o.note==='room/sofa'&&(o.w!==2.68||o.d!==.9)||o.note==='room/table'&&!(o.w===1.6&&o.d===.78||o.w===1.04&&o.d===.48))return false
 const {w,d}=o
 g.save();g.translate(x,y);g.scale(unit,unit)
 g.beginPath();g.rect(0,0,w,d);g.clip()
 function box(x,y,width,height,r,tint,line){
   g.beginPath();g.roundRect(x,y,width,height,r);g.fillStyle=tint;g.fill()
   if(line){g.strokeStyle=line;g.lineWidth=.015;g.stroke()}
 }
 if(o.note==='room/unknown'){
   g.fillStyle='#403353';g.fillRect(0,0,w,d)
   g.beginPath()
   for(let i=-d;i<w;i+=.12){g.moveTo(i,d);g.lineTo(i+d,0)}
   g.lineWidth=.044;g.strokeStyle='#b299c7';g.stroke()
 }else if(o.note==='room/sofa'){
   box(0,0,w,d,.085,'#233942')
   box(.025,.018,w-.05,d-.11,.08,'#426263')
   for(let j=0;j<3;j++){
     const c=(w-.38)/3,l=.19+j*c
     box(l,.17,c-.015,d-.24,.07,'#638583','#2e444c')
     box(l,.04,c-.015,.17,.065,'#8da8a1','#385053')
   }
   for(let a of [.045,w-.165])box(a,.085,.12,d-.16,.06,'#8da8a1')
   const cushion=(cx,color,angle)=>{
     g.save();g.translate(cx,d*.44);g.rotate(angle)
     box(-.16,-.16,.32,.32,.055,color,'#37271c80');g.restore()
   }
   cushion(.42,'#ebd6ae',.22);cushion(w-.44,'#d99155',-.26)
 }else{
   box(0,0,w,d,.06,'#49352c')
   box(.018,.012,Math.max(0,w-.036),Math.max(0,d-.065),.055,'#bc865a','#714835')
   if(w>.85&&d>.4){
     box(.15,.1,.26,.19,.018,'#36525d')
     box(.16,.105,.24,.16,.015,'#f1e8d3')
     box(.16,.105,.24,.048,.015,'#ba6245')
     g.beginPath();g.arc(w-.24,.195,.095,0,Math.PI*2);g.fillStyle='#664b3d';g.fill()
     g.beginPath();g.arc(w-.235,.182,.071,0,Math.PI*2);g.fillStyle='#e2cf9c';g.fill()
   }
 }
 if(active){g.strokeStyle='#91fbff';g.lineWidth=.054;g.strokeRect(0,0,w,d)}
 g.restore();return true
}
