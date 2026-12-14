/*
 * BrainSNN World — onboard camera. CPU polygon renderer with perspective-correct
 * texture coordinates and inverse-depth occlusion. The visible room is a visual
 * reconstruction of the obstacle volumes. No camera data is read or transmitted.
 */
const cache = new WeakMap()
const TAU = Math.PI * 2, near=.048
const clamp = (v,a,b)=>v<a?a:v>b?b:v
const rgb=(r,g,b)=>(255<<24)|(clamp(b,0,255)<<16)|(clamp(g,0,255)<<8)|clamp(r,0,255)
const color=h=>rgb(h>>16,h>>8&255,h&255)
const lit=(c,k)=>rgb((c&255)*k,(c>>8&255)*k,(c>>16&255)*k)
function noise(seed){
 return ()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296)
}
// Small reusable materials are lit once when geometry is built.
const tones = new WeakMap()
function shadeTexture(tex,k){
 if(!tex||k===1)return tex
 let set=tones.get(tex)
 if(!set)tones.set(tex,set=new Map())
 if(!set.has(k))set.set(k,{w:tex.w,h:tex.h,pix:tex.pix.map(px=>lit(px,k))})
 return set.get(k)
}
const materials = Object.create(null)
function surface(type,base){
 const key=type+base
 if(materials[key]) return materials[key]
 const n=256, pix=new Uint32Array(n*n),random=noise(45321)
 const c=color(base)
 const fibers=Array.from({length:n},()=>random()-.5)
 for(let v=0;v<n;v++) for(let u=0;u<n;u++){
   let k=1+(random()-.5)*.052
   if(type==='wood'){
     const vein=v+5*Math.cos(u*.016+v*.1)+3*Math.sin(v*.04+u*.008)
     k+=fibers[Math.floor(vein+256)&255]*.19 + .046*Math.sin(vein*.24)
     if(v%64===63)k*=.38
     if(v%64===0)k*=.72
   }else if(type==='siding'){
     const l=u%16
     k*=(l<2?.74:l<5?.93:l<7?1.08:1)*(.88+.13*Math.sin(v*.014))
   }else if(type==='steel'){
     k+=fibers[v]*.026+.07*Math.sin(v*.019+u*.005)
   }else if(type==='glass'){
     k+=.09*Math.sin(v*.012+u*.014)
   }else if(type==='stripes'){
     pix[v*n+u]=lit(((u+v*.46)|0)%64<32?c:color(0x202631),k);continue
   }else if(type==='label'){
     const q=u/256, t=v/256
     if(q>.08&&q<.92&&t>.23&&t<.82&&fibers[u>>2]<.1)k*=.17
     if(q>.08&&q<.50&&t>.09&&t<.15)k*=.19
     if(q>.08&&q<.70&&t>.86&&t<.91)k*=.25
   }
   pix[v*n+u]=lit(c,k)
 }
 return materials[key]={pix,w:n,h:n}
}
let lastSurface
function unshadedFloor(room,goal){
 const W=room.width,D=room.depth
 const ppm=Math.min(88,1380/W,1250/D),w=Math.round(W*ppm),h=Math.round(D*ppm)
 const pix=new Uint32Array(w*h),rand=noise(701)
 const patches=new Float32Array(128*128)
 for(let i=0;i<patches.length;i++)patches[i]=rand()-.5
 function haze(x,z){
  const i=x|0,j=z|0,dx=x-i,dz=z-j
  const p=(a,b)=>patches[((b&127)<<7)+(a&127)]
  return (p(i,j)*(1-dx)+p(i+1,j)*dx)*(1-dz)+(p(i,j+1)*(1-dx)+p(i+1,j+1)*dx)*dz
 }
 const marks=color(0xffbf3d),seam=color(0x45505a)
 for(let j=0;j<h;j++){
  const z=j*D/h
  for(let i=0;i<w;i++){
   const x=i*W/w, idx=j*w+i
   const border=Math.min(x,z,W-x,D-z)
   let k=.98+.14*haze(x*1.4,z*1.4)+.095*haze(x*6,z*6)+.08*haze(x*18,z*18)+.14*(rand()-.5)
   const f=z+.13*Math.sin(x*.6)+.025*Math.sin(x*1.8)
   if(Math.abs(f-3.4)<.055||Math.abs(f-4.95)<.055)k-=.085*haze(x*1.5,z*1.5)+.06
   if(Math.abs((x-W*.57)**2+(z-D*.5)**2-4.41)<.33)k-=.09*rand()
   k*=.52+.48*Math.min(1,border/.52)
   // Cool daylight through the glazing, cast slightly across the aisle.
   const sun=(x+z*.43)%3.1
   if(z<3.45&&z>.7&&sun>.35&&sun<2.91)k*=1+.18*Math.min(1,(sun-.35)*12,(2.91-sun)*12,(3.45-z)*10,(z-.70)*10)
   let base=color(0x929da3)
   if(((x%1.5)<.015)||((z%1.5)<.015))base=seam
   else if(x%1.5<.026||z%1.5<.026)k+=.08
   if((Math.abs(border-.32)<.044||Math.abs(Math.abs(z-D/2)-1.42)<.043&&border>.31)&&rand()>.035)base=marks
   if(Math.abs(z-D/2)<.035&&x%1.2<.62&&border>.38)base=color(0xe6e8e5)
   if(Math.abs(x-W*.53)<1.4&&z>.35&&z<.77)base=((x+z*.6)% .4<.20)?marks:color(0x343941)
   const d=Math.sqrt((x-goal.x)**2+(z-goal.z)**2)
   if(d<.70)base=d>.63||d<.43&&d>.39?color(0xb9ffca):color(0x119c68)
   pix[idx]=lit(base,k)
  }
 }
 return {pix,w,h,ppm}
}
function floorTexture(room,objects,goal){
 const W=room.width,D=room.depth,key=[W,D,goal.x,goal.z].join()
 if(lastSurface?.key!==key)lastSurface={key,...unshadedFloor(room,goal)}
 const {w,h,ppm}=lastSurface,pix=lastSurface.pix.slice()
 for(const o of objects){
  const margin=.46
  for(let j=Math.max(0,Math.floor((o.z-margin)*ppm));j<Math.min(h,Math.ceil((o.z+o.d+margin+o.h*.37)*ppm));j++){
   const z=j*D/h
   for(let i=Math.max(0,Math.floor((o.x-margin-o.h*.18)*ppm));i<Math.min(w,Math.ceil((o.x+o.w+margin)*ppm));i++){
    const x=i*W/w,idx=j*w+i
    const ao=Math.max(o.x-x,x-o.x-o.w,o.z-z,z-o.z-o.d,0)
    const shadow=Math.max(o.x-o.h*.18-x,x-o.x-o.w,o.z-z,z-o.z-o.d-o.h*.37,0)
    pix[idx]=lit(pix[idx],(1-.48*Math.max(0,1-ao/.31)**2)*(1-.29*Math.max(0,1-shadow/.1)))
   }
  }
 }
 return {pix,w,h}
}
const navy=0x263647,black=0x151e29,steel=0x748593,silver=0xc2c9c8,amber=0xf1a21e,orange=0xeb671d,white=0xe4e6e0
const WOOD=surface('wood',0xbf8851), LABEL=surface('label',0xfdf8f0), ZINC=surface('steel',0x82919d), WARNING=surface('stripes',0xffb21b)
function sceneGeometry(world,objects,goal){
 const faces=[],rnd=noise(7349)
 // World axes are X, Z and height. A vertical panel runs from A to B.
 function face(points,material,k=1){
   const flat=typeof material==='number'
   faces.push({points,tex:flat?null:shadeTexture(material,k),c:flat?lit(color(material),k):0,k})
 }
 function wall(ax,az,bx,bz,y,h,c,k=1){
   face([[ax,az,y+h,0,0],[bx,bz,y+h,1,0],[bx,bz,y,1,1],[ax,az,y,0,1]],c,k)
 }
 function quad(x,z,y,w,d,c,k=1){
   face([[x,z,y,0,0],[x+w,z,y,1,0],[x+w,z+d,y,1,1],[x,z+d,y,0,1]],c,k)
 }
 function box(x,z,y,w,d,h,c,k=1,top=null){
   if(!(w>0&&d>0&&h>0))return
   wall(x,z,x+w,z,y,h,c,1.04*k);wall(x+w,z+d,x,z+d,y,h,c,.78*k)
   wall(x,z+d,x,z,y,h,c,.89*k);wall(x+w,z,x+w,z+d,y,h,c,.72*k)
   quad(x,z,y+h,w,d,top??c,1.16*k)
   quad(x,z,y,w,d,c,c===0xedffff?1.2:.54*k)
 }
 function tube(x,z,y,r,t,h,c,n=14){
   const cap=[]
   for(let i=0;i<n;i++){
    const a=i*TAU/n,b=(i+1)*TAU/n,ca=Math.cos(a),sa=Math.sin(a),cb=Math.cos(b),sb=Math.sin(b)
    const k=.82-.19*Math.sin(a+.65)+.11*Math.pow(Math.max(0,Math.cos(a-4.3)),12)
    const p=[x+t*ca,z+t*sa,y+h,0,0]
    face([p,[x+t*cb,z+t*sb,y+h,1,0],[x+r*cb,z+r*sb,y,1,1],[x+r*ca,z+r*sa,y,0,1]],c,k)
    cap.push(p)
   }
   face(cap,c,1.10)
 }
 const W=world.width,D=world.depth,H=4.45
 quad(0,0,0,W,D,floorTexture(world,objects,goal))
 quad(0,0,H,W,D,0x88939d)
 const siding=surface('siding',0xcbd2d3),windowPane=surface('glass',0xbadfee)
 for(let side=0;side<4;side++){
   const L=side%2?D:W, bays=Math.min(14,Math.max(1,Math.round(L/3.1))),step=L/bays
   const edge=(s,off)=>side===0?[s,off]:side===1?[W-off,s]:side===2?[W-s,D-off]:[off,D-s]
   const bar=(s,y,l,h,c,off=.001,k=1)=>wall(...edge(s,off),...edge(s+l,off),y,h,c,k)
   for(let i=0;i<bays;i++){
     const x=i*step
     bar(x,0,step,H,siding,0,side===0?.93:side===1?.85:1.01)
     bar(x,0,step,.95,0x506577)
     bar(x,0,step,.19,navy,.005)
     bar(x,.90,step,.075,amber,.004)
     bar(x,2.63,step,.105,navy,.008)
     bar(x,3.88,step,.23,navy,.008)
     bar(x,2.76,step,.99,windowPane,.006,side===0?1.22:1.04)
     for(let j=0;j<4;j++)bar(x+step*j/4,2.72,.041,1.07,steel,.009)
     bar(x,3.23,step,.038,steel,.01)
     bar(x,2.71,step,.08,steel,.01)
     bar(x,3.73,step,.07,steel,.01)
     for(const [h,c] of [[2.42,orange],[2.54,steel],[4.12,steel]])bar(x,h,step,.048,c,.012)
     bar(x,0,.17,H,navy,.02)
     bar(x+.029,0,.041,H,ZINC,.026)
     bar(x,.03,.16,.80,amber,.028)
     for(const y of [.12,.34,.56])bar(x,y,.16,.098,black,.03)
   }
   if(L>3.4){
    const span=Math.min(L*.55,3),x=(L-span)*.5
    bar(x-.11,0,span+.22,2.92,black,.044)
    bar(x,0,span,2.79,ZINC,.048)
    for(let y=.08;y<2.8;y+=.113){
     bar(x,y,span,.02,0x4c5a69,.051)
     bar(x,y+.03,span,.014,0xa0b0bd,.051)
    }
    for(const at of [x-.079,x+span])bar(at,.04,.085,2.8,amber,.055)
    for(let j=0;j<4;j++){
      const q=x+span*(.038+j*.24)
      bar(q,1.48,span*.202,.34,black,.053);bar(q+.035,1.51,span*.202-.07,.28,0x334b60,.056)
      bar(q+.035,1.70,span*.202-.07,.025,0x607488,.057)
    }
    bar(x,.04,span,.13,WARNING,.053)
    bar(x-.12,2.79,span+.24,.18,navy,.06)
    bar(x+.34,2.86,span-.68,.052,0xdaffff,.067)
    bar(x+span+.14,1.1,.13,.28,black,.06)
    bar(x+span+.16,1.23,.09,.09,0x5ce7b6,.069)
   }
 }
 // Render measured floor boundaries without inventing a doorway into unknown space.
 if(world.floor)world.floor.forEach(([x,z],i)=>{
   const [a,b]=world.floor[(i+1)%world.floor.length]
   if((x===a&&(x===0||x===W))||(z===b&&(z===0||z===D)))return
   wall(x,z,a,b,0,.19,navy)
   wall(x,z,a,b,.19,.71,0x506577)
   wall(x,z,a,b,.90,.08,amber)
   wall(x,z,a,b,.98,H-.98,siding,x===a?.84:1)
 })
 for(let x=.8;x<W-.1;x+=2.85){
   box(x,0,4.09,.12,D,.345,navy)
   box(x-.046,0,4.07,.215,D,.035,steel)
   for(let z=.94;z<D-.3;z+=3.2){
     box(x+.21,z,3.93,1.58,.41,.135,steel)
     box(x+.24,z+.02,3.904,1.50,.36,.04,0xedffff)
   }
 }
 for(let z=.3;z<D;z+=1.6)box(0,z,4.33,W,.062,.118,steel)
 // Reusable detailing on all four sides of the footprint.
 for(const o of objects){
   const {x,z,w,d}=o,h=Math.max(.025,o.h||.03),ox=x+w/2,oz=z+d/2,what=o.note?.replace('model/','')
   const panels=fn=>{
     for(let i=0;i<4;i++){
       const pt=(p,q,out=.002)=>[...(i===0?[x+w*p,z-out]:i===1?[x+w+out,z+d*p]:i===2?[x+w-w*p,z+d+out]:[x-out,z+d-d*p]),q*h]
       const rect=(a,b,c,e,m,off=.003)=>face([[...pt(a,e,off),0,0],[...pt(c,e,off),1,0],[...pt(c,b,off),1,1],[...pt(a,b,off),0,1]],m,[1.04,.72,.78,.89][i])
       const strap=(a,b,c,e,r,col,off=.01)=>face([[...pt(a,b,off),0,0],[...pt(c,e,off),1,0],[...pt(c,e+r,off),1,1],[...pt(a,b+r,off),0,1]],col,[1.04,.72,.78,.89][i])
       fn(rect,strap,i)
     }
   }
   if(what==='crate'){
     box(x,z,0,w,d,h,WOOD)
     panels((r,s)=>{
       for(let i=1;i<=5;i++)r(i/6,.07,i/6+.006,.93,0x614531)
       s(.08,.76,.92,.084,.097,0x9b6839,.01);s(.08,.08,.92,.76,.10,0xd7a671,.012)
       for(const p of [0,.91]){r(0,p,1,p+.09,0xd2a16a,.014);r(p,.09,p+.09,.91,0xc18c59,.014)}
       for(const p of [.03,.94])for(const v of [.03,.94])r(p,v,p+.027,v+.027,navy,.018)
       r(.12,.672,.39,.831,LABEL,.019);r(.63,.18,.80,.24,0x383330,.019)
     })
   }else if(what==='stack'||what==='barrels'){
     for(let k=0;k<3;k++)box(x+k*w*.43,z,.02,w*.14,d,.11,0x98643c)
     for(let k=0;k<6;k++)box(x,z+k*d/6,.13,w,d*.155,.045,WOOD)
     if(what==='barrels'){
      for(let a=0;a<2;a++)for(let j=0;j<2;j++){
       const cx=x+w*(.25+a/2),cz=z+d*(.25+j/2),r=w*.222
       const tint=a===j?0x2c5e94:0xeab139
       tube(cx,cz,.17,r,r,h-.18,tint,18)
       for(let y of [.18,.49,.89,1.20])tube(cx,cz,y,r+.009,r+.009,.034,0x434e5b,18)
       tube(cx+.122,cz,h,.044,.044,.023,black)
      }
     }else{
      for(let i=0;i<3;i++)for(let a=0;a<2;a++)for(let j=0;j<2;j++){
       const l=(h-.18)/3-.008,xx=x+.012+a*w/2,zz=z+.012+j*d/2,y=.18+(l+.008)*i,ww=w*.5-.022,dd=d*.5-.022
       const tint=[0xb98954,0xcfa266,0xb77a41,0xd6a764][(rnd()*4)|0]
       box(xx,zz,y,ww,dd,l,tint)
       box(xx+ww*.45,zz-.003,y+l*.73,ww*.1,dd+.006,l*.277,0xe1bd85)
       for(const at of [xx-.002,xx+ww+.002])wall(at,zz+.07,at,zz+.28,y+.1,.15,LABEL)
       for(const at of [zz-.002,zz+dd+.002])wall(xx+.072,at,xx+.265,at,y+.101,.15,LABEL)
      }
     }
   }else if(what==='cargo'){
     box(x,z,.02,w,d,h-.02,0x244f74,.95,0x376693)
     panels(r=>{
       for(let i=0;i<7;i++){r(.08+i*.123,.157,.155+i*.123,.71,0x18354d);r(.08+i*.123,.157,.14+i*.123,.71,0x356288,.006)}
       for(const j of [.065,.721,.915])r(0,j,1,j+.047,black,.01)
       for(const j of [.02,.92])r(j,.02,j+.06,.98,steel,.012)
       for(const j of [.17,.74]){r(j,.64,j+.09,.854,silver,.015);r(j+.012,.71,j+.078,.825,black,.02)}
       r(.35,.51,.63,.61,amber,.015);r(.58,.22,.86,.38,LABEL,.015)
     })
   }else if(what==='cone'){
     box(x,z,0,w,d,.076,black)
     for(const [a,b,c] of [[0,.24,orange],[.24,.40,white],[.40,.61,orange],[.61,.77,white],[.77,1,orange]])
       tube(ox,oz,.076+a*(h-.076),w*(.407-a*.318),w*(.407-b*.318),(h-.076)*(b-a),c,18)
     tube(ox,oz,h,.037,.037,.003,black)
   }else if(what==='barrier'){
     for(const k of [.099,.852]){box(x+w*k,z,.015,.127,d,.095,black);box(x+w*k,oz-.04,.08,.082,.08,h-.08,ZINC)}
     box(x,oz-.074,.39,w,.148,.384,white)
     for(const at of [oz-.077,oz+.077]){
       wall(x,at,x+w,at,.408,.348,white)
       for(let i=0;i<6;i++){
         const xx=x+.012+i*.30
         face([[xx,at-.003,.409],[xx+.14,at-.003,.409],[xx+.28,at-.003,.754],[xx+.14,at-.003,.754]],orange)
         face([[xx,at+.003,.409],[xx+.14,at+.003,.409],[xx+.28,at+.003,.754],[xx+.14,at+.003,.754]],orange)
       }
     }
   }else if(what==='rack'){
     for(let j=0;j<4;j++){
       const y=.086+j*.532
       box(x,z,y,w,d,.092,0xe87724,1,steel)
       if(j<3)for(let a=0;a<4;a++){
         const t=[0x435873,0xc59158,0x99632d,0x2c5070][(rnd()*4)|0],xx=x+.105+a*.453
         box(xx,z+.08,y+.095,.423,.84,.337,t)
         for(const at of [z+.075,z+.925])wall(xx+.103,at,xx+.242,at,y+.223,.075,LABEL)
       }
     }
     for(const X of [x,x+w-.072])for(const Z of [z,z+d-.072])box(X,Z,0,.072,.072,h,0x23507d)
   }else if(what==='plant'){
     tube(ox,oz,0,.235,.311,.445,white)
     tube(ox,oz,.444,.292,.292,.02,0x382e23)
     for(let i=0;i<32;i++){
       const a=i*2.3999,dx=Math.cos(a),dz=Math.sin(a),k=rnd()
       face([[ox,oz,.44],[ox+dx*.19+dz*.079,oz+dz*.19-dx*.079,.697],[ox+dx*.41*k,oz+dz*.41*k,h-.37*k],[ox+dx*.19-dz*.079,oz+dz*.19+dx*.079,.697]],i%3?0x3d773d:0x649040,.86+rnd()*.35)
     }
   }else{
     box(x,z,0,w,d,h,o.kind==='no-go'?0xa23821:o.kind==='unknown'?0x685985:siding)
     if(o.kind==='no-go'||o.kind==='unknown')panels(r=>r(0,.8,1,1,WARNING))
   }
 }
 return faces
}
// All surfaces are convex, so each scanline needs one perspective-correct span.
function raster(scene,pose,altitude,faces){
 const {w,h,zbuf,pix,scan}=scene
 const focal=w*.517,cx=w*.5,cy=h*.416,c=Math.cos(pose.th),s=Math.sin(pose.th)
 zbuf.fill(0);pix.fill(color(0xa5bacc))
 function drawFace(f){
   const p=f.points,n=p.length
   let vertices=0,prev=0,minH=h,maxH=-1
   const tex=f.tex
   // Reuse projection and edge storage across faces and frames.
   const q=scene.clipped
   let u0,v0,x0,y0,d0
   for(let i=-1;i<n;i++){
     const pt=p[i<0?n-1:i]
     const dx=pt[0]-pose.x,dz=pt[1]-pose.z
     const x=-dx*s+dz*c,d=dx*c+dz*s,y=altitude-pt[2]
     const u=pt[3]||0,v=pt[4]||0
     if(i>=0){
       if((d0>=near)!==(d>=near)){
        const t=(near-d0)/(d-d0),j=vertices*5
        q[j]=cx+focal*(x0+(x-x0)*t)/near;q[j+1]=cy+focal*(y0+(y-y0)*t)/near
        q[j+2]=1/near;q[j+3]=(u0+(u-u0)*t)/near;q[j+4]=(v0+(v-v0)*t)/near
        vertices++
       }
       if(d>=near){
        const j=vertices*5,inv=1/d
        q[j]=cx+focal*x*inv;q[j+1]=cy+focal*y*inv;q[j+2]=inv;q[j+3]=u*inv;q[j+4]=v*inv
        vertices++
       }
     }
     x0=x;y0=y;u0=u;v0=v;d0=d
   }
   if(vertices<3)return
   let minX=w,maxX=-1
   for(let i=0;i<vertices*5;i+=5){
    minH=Math.min(minH,q[i+1]);maxH=Math.max(maxH,q[i+1])
    minX=Math.min(minX,q[i]);maxX=Math.max(maxX,q[i])
   }
   if(maxH<0||minH>=h||maxX<0||minX>=w)return
   const top=Math.max(0,Math.ceil(minH-.5)),bottom=Math.min(h,Math.ceil(maxH-.5))
   if(top>=bottom)return
   for(let i=top*8;i<bottom*8;i+=8){scan[i]=1e9;scan[i+4]=-1e9}
   prev=(vertices-1)*5
   for(let i=0;i<vertices*5;i+=5){
     let a=prev,b=i
     prev=i
     if(q[a+1]>q[b+1]){a=i;b=i===0?(vertices-1)*5:i-5}
     const start=Math.max(top,Math.ceil(q[a+1]-.5)),end=Math.min(bottom,Math.ceil(q[b+1]-.5))
     if(start>=end)continue
     const t=1/(q[b+1]-q[a+1]),dx=(q[b]-q[a])*t,dd=(q[b+2]-q[a+2])*t,du=(q[b+3]-q[a+3])*t,dv=(q[b+4]-q[a+4])*t
     const startOffset=start+.5-q[a+1]
     let x=q[a]+dx*startOffset,d=q[a+2]+dd*startOffset,u=q[a+3]+du*startOffset,v=q[a+4]+dv*startOffset
     for(let j=start*8;j<end*8;j+=8,x+=dx,d+=dd,u+=du,v+=dv){
       if(x<scan[j]){scan[j]=x;scan[j+1]=d;scan[j+2]=u;scan[j+3]=v}
       if(x>scan[j+4]){scan[j+4]=x;scan[j+5]=d;scan[j+6]=u;scan[j+7]=v}
     }
   }
   for(let row=top;row<bottom;row++){
     const j=row*8,x1=scan[j],x2=scan[j+4]
     const l=Math.max(0,Math.ceil(x1-.5)),r=Math.min(w,Math.ceil(x2-.5))
     if(l>=r)continue
     const dx=1/(x2-x1),dd=(scan[j+5]-scan[j+1])*dx
     const offset=l+.5-x1
     const end=row*w+r
     let depth=scan[j+1]+dd*offset
     if(tex){
       const du=(scan[j+6]-scan[j+2])*dx,dv=(scan[j+7]-scan[j+3])*dx
       let u=scan[j+2]+du*offset,v=scan[j+3]+dv*offset
       for(let k=row*w+l;k<end;k++,depth+=dd,u+=du,v+=dv){
         if(depth<=zbuf[k])continue
         zbuf[k]=depth
         const inv=1/depth
         const px=tex.pix[(v*tex.h*inv|0)*tex.w+(u*tex.w*inv|0)]
         pix[k]=px
       }
     }else{
       for(let k=row*w+l;k<end;k++,depth+=dd){
        if(depth>zbuf[k]){zbuf[k]=depth;pix[k]=f.c}
       }
     }
   }
 }
 for(const f of faces)drawFace(f)
 return drawFace
}
function markers(draw,route,goal){
 const stripe=color(0x55ebf2)
 for(let i=1;i<route.length;i++){
   const a=route[i-1],b=route[i],l=Math.hypot(b.x-a.x,b.z-a.z)
   if(l<1e-6)continue
   const dx=(a.z-b.z)*.044/l,dz=(b.x-a.x)*.044/l
   draw({c:stripe,points:[[a.x+dx,a.z+dz,.007],[b.x+dx,b.z+dz,.007],[b.x-dx,b.z-dz,.007],[a.x-dx,a.z-dz,.007]]})
 }
 const points=[]
 for(let i=0;i<24;i++){
   const a=i*TAU/24
   points.push([goal.x+.3*Math.cos(a),goal.z+.3*Math.sin(a),.005])
 }
 draw({c:color(0x38e393),points})
}
function init(canvas){
 const g=canvas.getContext('2d',{alpha:false}),w=canvas.width,h=canvas.height
 const frame=g.createImageData(w,h)
 const scene={g,w,h,frame,pix:new Uint32Array(frame.data.buffer),scan:new Float64Array(h*8),clipped:new Float64Array(256),zbuf:new Float32Array(w*h)}
 const shade=new Uint16Array(w*h)
 for(let i=0;i<w*h;i++){
   const u=(i%w)/w-.5,v=(i/w|0)/h-.5
   shade[i]=Math.round(256*(1-.57*(u*u+v*v)**1.38))
 }
 scene.shade=shade
 cache.set(canvas,scene)
 return scene
}
/**
 * Draw a synthetic forward-facing camera frame. Angle in radians in the X,Z
 * planning plane. The caller owns canvas dimensions and UI overlays.
 */
export function renderCamera(canvas,board,pose,extras=[],route=[]){
 if(!(canvas.width>0&&canvas.height>0&&Number.isFinite(pose?.x)&&Number.isFinite(pose?.z)&&Number.isFinite(pose?.th)))return
 let scene=cache.get(canvas)
 if(!scene||scene.w!==canvas.width||scene.h!==canvas.height)scene=init(canvas)
 const {world,goal}=board
 const key=[world.width,world.depth,world.floor?.flat().join(),goal.x,goal.z,...world.objects.map(o=>[o.x,o.z,o.w,o.d,o.h,o.note,o.kind].join(',')),...extras.map(e=>[e.x0,e.z0,e.x1,e.z1,e.h].join(','))].join('|')
 if(key!==scene.key){
   const objects=world.objects.concat(extras.map(e=>({x:e.x0,z:e.z0,w:e.x1-e.x0,d:e.z1-e.z0,h:e.h,note:'model/crate'})))
   scene.faces=sceneGeometry(world,objects,goal)
   scene.key=key
 }
 const altitude=board.bot==='pip'?.32:board.bot==='atlas'?1.11:.93
 const draw=raster(scene,pose,altitude,scene.faces)
 markers(draw,route||[],goal)
 const {shade,pix,zbuf}=scene
 // Peripheral falloff and atmospheric perspective.
 for(let i=0;i<pix.length;i++){
   const col=pix[i],fog=Math.min(54,1.65/(zbuf[i]+.02))|0,k=(shade[i]*(256-fog))>>8
   pix[i]=0xff000000|((((col&0xff00ff)*k+0xca00b0*fog)>>>8)&0xff00ff)|((((col&0xff00)*k+0xba00*fog)>>>8)&0xff00)
 }
 scene.g.putImageData(scene.frame,0,0)
}
