import {drawRoomFloor,drawRoomItem} from './room-view.mjs'
import {previewHeading} from './field.mjs'
import {items,model,dist,center,inside,robots} from './model.mjs'
const A=Math.cos(Math.PI*32/180),B=Math.sin(Math.PI*32/180),C=Math.sin(Math.PI/5),D=Math.cos(Math.PI/5),TAU=Math.PI*2
const images={}
export const loaded=Promise.all(['sector','field/sector',...Object.keys(robots).map(k=>'field/'+k+'-sheet'),...Object.keys(items),...Object.keys(robots).flatMap(k=>Array.from({length:8},(_,i)=>k+i))].map(k=>{
 const im=images[k]=new Image();im.src='./art/'+k+'.webp';return im.decode()
}))
function poly(g,pts,fill,line,w=1){
 g.beginPath();for(const [x,y] of pts)g.lineTo(x,y);g.closePath()
 if(fill){g.fillStyle=fill;g.fill()}
 if(line){g.strokeStyle=line;g.lineWidth=w;g.stroke()}
}
function oval(g,x,y,w,h,color,border,lw=1){
 g.beginPath();g.ellipse(x,y,w,h,0,0,TAU)
 if(color){g.fillStyle=color;g.fill()}
 if(border){g.lineWidth=lw;g.strokeStyle=border;g.stroke()}
}
function glow(g,x,y,w,h,color){
 g.save();g.translate(x,y);g.scale(w,h)
 const f=g.createRadialGradient(0,0,0,0,0,1);f.addColorStop(0,color);f.addColorStop(1,'transparent')
 g.fillStyle=f;g.fillRect(-1,-1,2,2);g.restore()
}
function star(g,x,y,r,t){
 const p=Array.from({length:10},(_,i)=>[Math.sin(i*Math.PI/5)*r*(i%2?.54:1)+x,y-Math.cos(i*Math.PI/5)*r*(i%2?.54:1)])
 g.save();g.lineJoin='round'
 glow(g,x,y,r*2.25,r*2.25,'#ffae00ad')
 poly(g,p.map(([a,b])=>[a,b+r*.11]),'#d87a02','#ad5601',r*.24)
 const gr=g.createLinearGradient(x,y-r,x,y+r)
 gr.addColorStop(0,'#fff696');gr.addColorStop(.4,'#ffdf13');gr.addColorStop(1,'#ff9b00')
 poly(g,p,gr,'#fff8a1',r*.15)
 for(let i=0;i<10;i+=2)poly(g,[[x,y],p[i],p[i+1]],'#ffffff40')
 let q=(Math.sin(t*3.3)+1)*.5
 g.globalAlpha=q;g.translate(x+r*.99,y-r*.77);g.scale(r*.26,r*.26)
 poly(g,[[0,-1],[.21,-.22],[1,0],[.21,.21],[0,1],[-.21,.21],[-1,0],[-.21,-.22]],'white');g.restore()
}
export class View{
 constructor(canvas){
  this.canvas=canvas;this.g=canvas.getContext('2d');this.zoom=1;this.dx=this.dy=0;this.map=false;this.scan=false;this.hits=[]
 }
 home(){this.zoom=1;this.dx=this.dy=0}
 resize(){
   const canvas=this.canvas,dpr=Math.min(devicePixelRatio||1,2),w=this.w=canvas.clientWidth,h=this.h=canvas.clientHeight
   if(canvas.width!==Math.round(w*dpr)||canvas.height!==Math.round(h*dpr)){canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr)}
   this.g.setTransform(dpr,0,0,dpr,0,0)
 }
 layout(b,build){
  this.resize()
  const {width:w,depth:d}=b.world,large=this.w>780,portrait=this.w<=700&&this.h>this.w*1.1,compact=this.h<535
  this.top=!!b.photo||!!b.custom||this.map||this.scan||w!==13||d!==8||!!b.world.floor||b.survey
  let margin=large?144:12,above=large?96:70,below=large?127:117,left=0
  if(build){
    if(large){left=175;margin=149;above=99;below=110}else{above=126;below=174}
  }
  if(portrait){above=this.h<711?205:235;below=this.h<711?(build?184:146):(build?260:187)}
  if(portrait&&this.top&&!build&&this.h>710)above=264
  if(this.top&&large&&!build){left=Math.max(188,Math.min(280,this.w*.222));margin=176}
  if(this.top&&build&&large){above=154}
  if(!portrait&&!large&&this.w<=710&&this.h>535){above=205;below=build?200:176}
  if(!portrait&&this.w>710&&!large&&this.h>535){above=this.top?180:100;below=build?212:123}
  if(compact){above=49;below=66;left=build?80:0;margin=88}
  const available=this.w-left
  const ww=this.top?w+.9:16.55,hh=this.top?d+.8:11.28
  const hi=this.h-above-below
  const size=Math.max(.1,Math.min((available-margin)/ww,hi/hh))
  this.unit=size*this.zoom;this.fw=w;this.fd=d
  if(this.zoom===1)this.dx=this.dy=0
  const clip=(x,n)=>Math.min(n,Math.max(-n,x))
  this.dx=clip(this.dx,size*ww*(this.zoom-1)*.56)
  this.dy=clip(this.dy,size*hh*(this.zoom-1)*.56)
  this.cx=left+available*.5+this.dx;this.cy=above+hi*.51+this.dy
  if(this.top&&!portrait&&!build&&compact)this.unit*=.87
  if(large&&size*ww>available-185)this.cx-=20
 }
 project(p,h=0){
  const a=p.x-this.fw/2,b=p.z-this.fd/2,u=this.unit
  return this.top?[this.cx+u*a,this.cy+u*b]:[this.cx+u*(A*a+B*b),this.cy+u*(C*(-B*a+A*b)+D*(.78-h))]
 }
 floor(x,y){
  let a=(x-this.cx)/this.unit,b=(y-this.cy)/this.unit
  if(this.top)return {x:a+this.fw/2,z:b+this.fd/2}
  b=(b-D*.78)/C
  return {x:a*A-b*B+this.fw/2,z:a*B+b*A+this.fd/2}
 }
 rect(o,s=0,h=0){
  const {x,z,w,d}=o
  return [[x-s,z-s],[x+w+s,z-s],[x+w+s,z+d+s],[x-s,z+d+s]].map(([x,z])=>this.project({x,z},h))
 }
 hit(x,y){
  const p=this.floor(x,y)
  for(let i=this.hits.length-1;i>=0;i--){
    const a=this.hits[i]
    if((a.box&&inside(p,a.box))||Math.hypot(x-a.x,y-a.y)<a.r)return a
  }
  return null
 }
 drawMap(b){
  const g=this.g,u=this.unit,w=b.world
  let outline=w.floor?w.floor.map(([x,z])=>this.project({x,z})):this.rect({x:0,z:0,w:w.width,d:w.depth})
  poly(g,outline,'#142a40','#5f96ad',2)
  g.save();g.clip()
  if(!this.scan&&!b.photo)drawRoomFloor(g,w,...this.project({x:0,z:0}),u)
  if(b.photo){
    if(this.photo?.src!==b.photo){this.photo=new Image();this.photo.onload=()=>window.dispatchEvent(new Event('resize'));this.photo.src=b.photo}
    if(this.photo.naturalWidth){
      g.globalAlpha=.74;g.drawImage(this.photo,...this.project({x:0,z:0}),u*w.width,u*w.depth);g.globalAlpha=1
    }
  }
  g.beginPath()
  for(let i=0;i<w.width;i++){g.moveTo(...this.project({x:i,z:0}));g.lineTo(...this.project({x:i,z:w.depth}))}
  for(let j=0;j<w.depth;j++){g.moveTo(...this.project({x:0,z:j}));g.lineTo(...this.project({x:w.width,z:j}))}
  g.strokeStyle='#416b883f';g.lineWidth=1;g.stroke()
  if(this.scan){
    const r=b.custom||robots[b.bot],padding=Math.hypot(r.width,r.depth)/2+r.margin
    for(let o of w.objects)poly(g,this.rect(o,padding),'#ff927a19','#ff957a66',1)
  }
  g.restore()
 }
 drawRoute(list,t,color='#62f6ff',width=1){
   if(list.length<2)return
   const g=this.g,u=this.unit,lw=Math.max(2.8,u*.08)*width
   g.save();g.lineCap='round';g.lineJoin='round';g.beginPath()
   for(const p of list)g.lineTo(...this.project(p))
   g.lineWidth=lw*1.84;g.strokeStyle='#0b50609a';g.stroke()
   g.lineWidth=lw;g.strokeStyle=color;g.shadowBlur=8;g.shadowColor='#1eeaff'
   g.setLineDash([lw*1.86,lw*2]);g.lineDashOffset=-t*lw*2.35;g.stroke()
   g.restore()
 }
 draw(b,state,t){
  const {build,pilot,level,result,selected,hover,ghost,ghostOK}=state
  this.layout(b,build)
  const g=this.g,u=this.unit,top=this.top,w=this.w,h=this.h
  this.hits=[];g.clearRect(0,0,w,h);g.lineJoin='round'
  const bot=pilot?.pose||b.world.start,field=!state.conditions.arcade
  const heading=pilot?.ep.truePose.th??previewHeading(b,result)
  if(top)this.drawMap(b)
  else{
    const key=[field,this.cx,this.cy,u,this.canvas.width,this.canvas.height].join(',')
    if(this.plateKey!==key){
      this.plateKey=key
      const plate=this.plate||=document.createElement('canvas')
      plate.width=this.canvas.width;plate.height=this.canvas.height
      const layer=plate.getContext('2d')
      layer.setTransform(g.getTransform());layer.shadowBlur=.4*u;layer.shadowOffsetY=u*.4;layer.shadowColor='#020610bb'
      layer.drawImage(field?images["field/sector"]:images.sector,this.cx-8.5*u,this.cy-5.75*u,17*u,11.5*u)
    }
    g.drawImage(this.plate,0,0,w,h)
  }
  const objects=b.world.objects.map(o=>ghost?.id===o.id?ghost:o)
  if(pilot)for(const a of pilot.ep.extras)objects.push({id:a.id,x:a.x0,z:a.z0,w:a.x1-a.x0,d:a.z1-a.z0,h:a.h,drop:true})
  if(state.wall)poly(g,this.rect(state.wall),state.wallOK?'#78fffe66':'#ff715066',state.wallOK?'#91feff':'#ff7f72',2)
  if(!top)for(const o of objects){
    const [x,y]=this.project(center(o)),s=Math.max(o.w,o.d)*u
    glow(g,x+s*.05,y-.07*s,s*1.1,s*.64,'#020b1eb8')
    poly(g,this.rect(o,.025),'#0b162e65')
  }
  let [gx,gy]=this.project(b.goal),[bx,by]=this.project(bot)
  const k=top?1:C,scale=Math.max(14,Math.min(128,u))
  glow(g,bx,by,scale*1.5,scale*.8,'#13e9ff91')
  oval(g,bx,by,.79*scale,.79*scale*k,'#1597ae44','#8af9ff',Math.max(1.5,.045*scale))
  if(!pilot)this.drawRoute(result.route,t,result.ok?'#5ef6ff':'#ffb884')
  else{
    const {path,progress,scan}=pilot.ep
    this.drawRoute(pilot.trace,0,'#5be5ff88',.54)
    if(path){
      const route=[bot];for(let i=progress;i<path.x.length;i++)route.push({x:path.x[i],z:path.z[i]})
      this.drawRoute(route,t)
    }
    if(scan&&this.scan){
      g.save()
      for(let i=0;i<scan.length;i+=4){
        const [x,y]=this.project({x:scan[i],z:scan[i+1]})
        if(i%48===0){g.strokeStyle='#57faff25';g.beginPath();g.moveTo(bx,by);g.lineTo(x,y);g.lineWidth=1;g.stroke()}
        g.fillStyle=scan[i+2]?'#ffbf60':'#87f7ff';g.fillRect(x-1.5,y-1.5,3,3)
      }
      g.restore()
    }
  }
  // Raised beacon with a luminous landing pad
  const s=scale*(top?.82:1)
  if(field){
    g.save()
    glow(g,gx,gy,s*1.46,s*1.10,'#01fd95bb')
    const dock={x:b.goal.x-.61,z:b.goal.z-.61,w:1.22,d:1.22}
    poly(g,this.rect(dock),'#0e544ed9','#a3ffce',Math.max(2,.04*s))
    poly(g,this.rect(dock,-.09),'#12f99466','#4cffa4',Math.max(1,.03*s))
    oval(g,gx,gy,.33*s,.33*s*k,'#15876a','#bbffce',Math.max(1,.044*s))
    oval(g,gx,gy,.12*s,.12*s*k,'#c2ffde')
    g.restore()
  }else{
  g.save();g.translate(gx,gy);g.scale(s,s)
  glow(g,0,0,1.6,1.14,'#23ff919e')
  oval(g,0,.072,.82,.82*k,'#103a38','#102c39',.046)
  oval(g,0,.04,.80,.8*k,'#33db8f')
  oval(g,0,0,.78,.78*k,'#126258','#aaffcf',.04)
  oval(g,0,0,.56,.56*k,'#16e88c9c','#5bff9b',.047)
  oval(g,0,0,.28,.28*k,'#92ffb6')
  let f=g.createLinearGradient(0,-1.4,0,0);f.addColorStop(0,'#56ff9700');f.addColorStop(1,'#48ff9f80');g.fillStyle=f;g.fillRect(-.71,-1.4,1.42,1.42)
  g.restore()
  }
  for(let o of objects){
   if(o.id===selected||hover===o.id||o===ghost)poly(g,this.rect(o,.1),o===ghost&&!ghostOK?'#ff624f55':'#3aecff50',o===ghost&&!ghostOK?'#ff694e':'#9cffff',3)
  }
  const list=objects.map(o=>({pt:center(o),o}));list.push({pt:bot,bot:true},{pt:b.goal,pad:true})
  list.sort((a,b)=>this.project(a.pt)[1]-this.project(b.pt)[1])
  for(const a of list){
   const [x,y]=this.project(a.pt)
   if(a.bot){
     const size=b.custom?Math.hypot(b.custom.width,b.custom.depth)*u*.78:top?Math.min(92,scale)*.86:u
     glow(g,x,y,.83*size,.41*size,'#060b19fb')
     const dir=pilot?pilot.pose.dir:2
     const bob=pilot?0:Math.sin(t*2.2)*.017
     if(field){
       const n=(Math.round(heading*8/Math.PI)%16+16)%16
       if(top){
         const r=b.custom||robots[b.bot]
         g.save();g.translate(x,y);g.rotate(heading);g.scale(u,u)
         g.fillStyle='#0d3f4c';g.strokeStyle='#6dffff';g.lineWidth=.036
         g.fillRect(-r.depth/2,-r.width/2,r.depth,r.width)
         g.strokeRect(-r.depth/2,-r.width/2,r.depth,r.width)
         const rr=Math.min(r.depth,r.width)*.37
         poly(g,[[rr,0],[-rr,-rr*.85],[-rr*.44,0],[-rr,rr*.85]],'#e1ffff')
         g.restore()
       }else{
         g.drawImage(images['field/'+b.bot+'-sheet'],n%4*384,Math.floor(n/4)*384,384,384,
                 x-1.3*u,y-(1.3+.55*D)*u,2.6*u,2.6*u)
       }
     }else{
     const r=b.bot==='pip'?1.22:1.04
     g.drawImage(images[b.bot+dir],x-1.3*r*size,y-(1.3+.55*D+bob)*size*r,2.6*r*size,2.6*r*size)
     }
     this.hits.push({id:'@bot',x,y:y-.42*size,r:Math.max(15,size*.62)})
   }else if(a.pad){
     if(field){
       if(!pilot||dist(bot,b.goal)>.95){
         g.save()
         const dim=Math.max(10,Math.min(19,s*.23))
         g.translate(gx,gy-Math.max(dim*1.84,s*.89));g.scale(dim,dim)
         g.beginPath();g.arc(0,-.24,.83,.22*Math.PI,Math.PI*.78,true);g.lineTo(0,1.12);g.closePath()
         g.lineWidth=.09;g.strokeStyle='#c6ffe1';g.fillStyle='#0d8a62';g.fill();g.stroke()
         oval(g,0,-.24,.33,.33,'#d4ffdf')
         g.restore()
       }
     }else{
     g.save();g.translate(gx,gy);g.scale(s,s)
     g.fillStyle='#143f47';g.fillRect(-.15,-1.51,.099,1.52)
     g.fillStyle='#f3fffa';g.fillRect(-.144,-1.5,.057,1.49)
     const v=.05*Math.sin(t*3)
     g.beginPath();g.moveTo(-.1,-1.46);g.bezierCurveTo(.2,-1.71,.34,-1.31,.68,-1.52+v);g.lineTo(.68,-.91+v);g.bezierCurveTo(.4,-.73,.16,-1.1,-.1,-.88);g.closePath()
     g.lineWidth=.04;g.strokeStyle='#0c7049';g.stroke()
     g.fillStyle='#39f788';g.fill();oval(g,-.114,-1.52,.061,.061,'#fafff3');g.restore()
     }
     this.hits.push({id:'@goal',x:gx,y:gy-s*.56,r:Math.max(16,.74*s)})
   }else{
     const o=a.o,asset=o.drop?'crate':model(o),active=selected===o.id||hover===o.id
     g.save()
     if(o===ghost)g.globalAlpha=.73
     const furniture=top&&!this.scan&&b.world.geometrySource?.kind==='living-room'&&drawRoomItem(g,o,...this.project(o),u,active)
     if(!furniture&&(top||!asset)){
       poly(g,this.rect(o),o.kind==='no-go'?'#943d36':o.kind==='unknown'?'#615781':o.id==='OBJ-PAL7'?'#ac571c':o.locked?'#955858':'#425773',active?'#7cfaff':'#97acc2',1.5)
       if(asset&&top&&!this.scan){
        const sz=Math.min(o.w,o.d)*1.61*u
        g.drawImage(images[asset],x-sz/2,y-sz*.52,sz,sz)
       }else if(o.w*u>33&&o.d*u>14){
        g.fillStyle='white';g.font='bold 12px Inter';g.textAlign='center';g.fillText(o.name||'Crate',x,y+4,o.w*u-6)
       }
     }else if(!furniture){
       const v=u*(o.drop?o.w/1.22:1)
       if(active){g.shadowColor='#77ffff';g.shadowBlur=13}
       g.drawImage(images[asset],x-v*1.8,y-(1.8+.7*D)*v,v*3.6,v*3.6)
     }
     g.restore()
     this.hits.push({id:o.id,box:o,x,y:y-(top?0:o.h*.38*u),r:Math.max(10,Math.min(o.w,o.d)*u*.49)})
   }
  }
  if(level?.night&&!this.scan){
    const v=g.createRadialGradient(bx,by,u*.91,bx,by,u*7)
    v.addColorStop(0,'#02081900');v.addColorStop(1,'#030a21c2');g.fillStyle=v;g.fillRect(0,0,w,h)
  }
  b.stops.forEach((a,i)=>{
   if(pilot&&pilot.goals.indexOf(a)>=0&&pilot.goals.indexOf(a)<pilot.leg)return
   const [x,y]=this.project(a),r=Math.max(10,.2*scale)
   oval(g,x,y,r,r,'#123e53','#79faff',2)
   g.font='bold '+Math.max(12,r*1.15)+'px Inter';g.textAlign='center';g.fillStyle='#fff';g.fillText(i+1,x,y+r*.37)
   this.hits.push({id:'@stop'+i,x,y,r:r+6})
  })
  b.stars.forEach((a,i)=>{
    if(pilot?.stars.has(i))return
    let [x,y]=this.project(a),r=Math.max(10,Math.min(26,scale*.29)),add=b.stops.some(p=>dist(p,a)<.05)
    const fy=y-r*(add?2.02:1.37)+Math.sin(2.4*t+i*2)*r*.12
    glow(g,x,y,r*1.2,r*.51,'#ffd73aa0')
    if(field){
      g.save()
      g.beginPath();g.moveTo(x,y);g.lineTo(x,fy)
      g.lineWidth=2;g.strokeStyle='#ffe38f';g.stroke()
      oval(g,x,y,r*.34,r*.34*k,'#fff4c4','#ebaa30',1.5)
      oval(g,x,fy,r*1.03,r*1.03,'#533611ee','#fff1ac',1.6)
      star(g,x,fy,r*.78,t+i*2)
      g.restore()
    }else star(g,x,fy,r,t+i*2)
    this.hits.push({id:'@star'+i,x,y:fy,r:r+6})
  })
  if(state.cursor){
    const [x,y]=this.project(state.cursor)
    oval(g,x,y,u*.37,k*u*.37,'#00f6ff22','#9cfaff',2)
  }
 }
}
