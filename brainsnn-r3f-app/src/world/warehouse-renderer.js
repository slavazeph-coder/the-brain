// Built as an on-demand module for Industrial planning. The 2D workbench
// continues to work if this module or WebGL is unavailable.
import * as T from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {binColour,statusColour} from '../../public/world/warehouse-view.mjs';

export function warehouse3D(host,select,onLoss) {
  const renderer=new T.WebGLRenderer({antialias:true,alpha:true,powerPreference:'low-power'});
  const canvas=renderer.domElement,overlay=document.createElement('canvas'),ctx=overlay.getContext('2d');
  const scene=new T.Scene(),camera=new T.PerspectiveCamera(37,1,.08,2400);
  const roof=new T.Group(),base=new T.Group(),lines=new T.Group(),cart=new T.Group();
  scene.add(base,lines,cart,roof);roof.visible=false;
  const light=new T.DirectionalLight(0xfff2df,2.12);
  light.position.set(-18,38,14);
  scene.add(light,new T.HemisphereLight(0xf6faff,0xb7c5da,1.85));
  const cube=new T.BoxGeometry(),wheel=new T.CylinderGeometry(.31,.31,.2,18).rotateZ(Math.PI/2);
  const flat=new T.MeshStandardMaterial({roughness:.82,metalness:.08});
  const paint=new T.MeshBasicMaterial();
  const dummy=new T.Object3D(), batches=new Map();
  function part(geo,mat,x,y,z,w,h,d,color,id) {
    const key=geo===wheel?'tyres':mat===paint?'paint':'boxes';
    if(!batches.has(key)) batches.set(key,{geo,mat,list:[]});
    dummy.position.set(x,y,z);dummy.scale.set(w,h,d);dummy.updateMatrix();
    batches.get(key).list.push({matrix:dummy.matrix.clone(),color,id});
  }
  function box(x,y,z,w,h,d,color,id){part(cube,flat,x,y,z,w,h,d,color,id);}
  function mark(x,y,z,w,h,d,color,id){part(cube,paint,x,y,z,w,h,d,color,id);}
  function flush(group){
    for(const {geo,mat,list} of batches.values()) {
      const mesh=new T.InstancedMesh(geo,mat,list.length);
      const ids=[];
      list.forEach(({matrix,color,id},i)=>{
        mesh.setMatrixAt(i,matrix);mesh.setColorAt(i,new T.Color(color));ids.push(id);
      });
      mesh.userData.ids=ids;
      group.add(mesh);
    }
    batches.clear();
  }
  function clear(group){for(const mesh of group.children)mesh.dispose();group.clear();}
  function pallet(x,y,z,w,d,id) {
    box(x,y+.07,z,w,.13,d,'#a37d50',id);
    for(const dz of [-.32,.32]) box(x,y+.07,z+dz*d,w+.015,.064,d*.22,'#47362c',id);
  }
  function forklift(x,z,status) {
    const amber=status==='down'?'#bd5943':'#efac28',iron='#243142';
    mark(x,.022,z,1.7,.02,2.85,'#596572');
    box(x,.62,z,1.22,.51,2,amber);
    box(x,1,z+.68,1.27,.45,.61,amber);
    box(x,.8,z+.998,1.12,.12,.05,iron);
    box(x,1.14,z+.17,.64,.59,.34,iron);
    for(const dx of [-.58,.58]) {
      for(const dz of [-.65,.65]) {
        part(wheel,flat,x+dx,.34,z+dz,1,1,1,'#1a2330');
        part(wheel,flat,x+dx*1.04,.34,z+dz,1,.5,.5,'#a5b3ba');
      }
      for(const dz of [-.42,.48])box(x+dx,1.51,z+dz,.066,1.51,.072,iron);
      box(x+dx*.69,1.31,z-1.03,.11,2.39,.11,iron);
      box(x+dx*.69,.19,z-1.49,.11,.07,.96,iron);
    }
    box(x,2.28,z,1.29,.1,1.17,iron);
    mark(x,2.41,z,.28,.16,.22,statusColour[status]);
    if(status==='busy') {
      pallet(x,.19,z-1.6,1.17,1.15);
      box(x,.77,z-1.6,1.15,.94,1.07,'#bd936b');
      box(x,.79,z-1.6,.08,.96,1.08,'#e5d3ae');
    }
  }
  function hall(s,layer) {
    clear(base);
    const {cx,cz,width,depth,north,south,east,west}=s;
    box(cx,-.21,cz,width,.4,depth,'#a5aeb6');
    box(cx,-.54,cz,width+.12,.28,depth+.12,'#455363');
    for(let x=west+2;x<east;x+=3) mark(x,.002,cz,.022,.006,depth,'#8996a2');
    for(let z=north+2;z<south;z+=3) mark(cx,.002,z,width,.006,.022,'#8996a2');
    // Corrugated north wall, clerestory windows, and two loading bays.
    box(cx,2.82,north,width,5.65,.28,'#c9d3dc');
    box(cx,5.7,north,width+.1,.2,.39,'#395373');
    for(let x=west+.25;x<east;x+=.48)box(x,2.79,north+.15,.035,5.58,.04,'#90a1b0');
    for(let x=west+1;x<east-1;x+=3.1) {
      box(x,4.91,north+.19,2.61,.82,.06,'#435c76');
      mark(x,4.91,north+.24,2.42,.69,.05,'#dbf4ff');
      box(x,4.91,north+.28,.062,.77,.03,'#576577');
    }
    for(const x of [west+.1,east-.1]) {
      box(x,.34,cz,.21,.69,depth,'#52657c');
      for(let z=north;z<south;z+=5) box(x,.51,z,.27,1.03,.25,'#fdbe36');
    }
    const pos=id=>s.nodes.get(id);
    for (const e of s.data.edges) {
      const p=pos(e.a),q=pos(e.b),x=(p.x+q.x)/2,z=(p.z+q.z)/2;
      const w=Math.abs(p.x-q.x),d=Math.abs(p.z-q.z);
      mark(x,.008,z,w||2.15,.007,d||2.15,'#8e9da6');
      if(d) for(const dx of [-1.08,1.08])mark(x+dx,.016,z,.056,.012,d,'#ffd66a');
      if(w) for(const dz of [-1.06,1.06])for(let step=.22;step<w;step+=.78)mark(x-w/2+step,.015,z+dz,.42,.012,.06,'#ffe8a3');
    }
    for(const [id,color] of [[s.data.start,'#3985d3'],[s.data.finish,'#078f82']]) {
      const {x,z}=pos(id);
      mark(x,.021,z,3.55,.01,3.46,color);
      for(const dx of [-1.66,1.66])mark(x+dx,.03,z,.07,.01,3.4,'#e9eff4');
    }
    // Dock props belong only to the authored floor.
    if(s.data.revision==='example-1'){
      for(const x of [10,24]){
        box(x,.23,32,7.55,.42,4.32,'#5a6571');
        box(x,.46,32,7.5,.09,4.24,'#8999aa');
        for(let i=0;i<6;i++){
          const u=x-2.86+1.14*i;
          pallet(u,.53,31.34,1.06,1.12);
          box(u,1.12,31.34,1.01,1.06,1.03,i%2?'#c99e77':'#dec699');
          box(u,1.14,31.34,.065,1.07,1.04,'#f2e3c2');
          box(u,1.37,31.87,.28,.18,.03,'#faf9ee');
        }
        box(x,.94,33.3,6.6,.16,.94,'#425368');
        for(let i=0;i<32;i++)box(x-3.1+i*.2,1.05,33.3,.13,.12,.86,'#c1c8ca');
        for(const dx of [-3,0,3])box(x+dx,.7,33.3,.18,.42,.66,'#27394e');
      }
      for(const x of [8.9,24.9]){
        box(x,1.98,north+.28,4.15,3.96,.22,'#354a61');
        box(x,1.83,north+.42,3.7,3.66,.19,'#95a2ad');
        for(let i=0;i<13;i++)box(x,.17+i*.28,north+.55,3.68,.052,.045,'#637689');
        for(const dx of [-2.1,2.1])box(x+dx,.46,north+.83,.2,.92,.22,'#f8ac1c');
      }
    }
    const cartons=['#b6875b','#cb9967','#d7b78c','#e1c59e','#bd916e','#e3d3ad','#66839b','#b49063'];
    s.racks.forEach((r,i)=>{
      const {x,z,id}=r,face=r.side==='left'?1:-1;
      const colour=binColour(r,layer);
      mark(x,.021,z,1.97,.02,2.47,'#67717e',id);
      for(const dx of [-.75,.75])for(const dz of [-1.17,1.17]){
        box(x+dx,2.22,z+dz,.082,4.44,.087,'#235283',id);
        box(x+dx,.14,z+dz,.135,.28,.136,'#ffb940',id);
      }
      for(let level=0;level<3;level++) {
        const h=level*1.4+.17;
        box(x,h,z,1.55,.12,2.35,'#aeb6b7',id);
        for(const dx of [-.78,.78])box(x+dx,h,z,.1,.16,2.37,r.qty>r.capacity?'#ea3443':'#f98133',id);
        if(level===1)mark(x+face*.845,h,z,.035,.13,.42,'#faf5ea',id);
        for(let j=0;j<2;j++) {
          const n=level*2+j,fill=Math.min(1,6*r.qty/r.capacity-n);
          if(fill<=0)continue;
          const v=z+(j-.5)*1.07;
          pallet(x,h+.06,v,1.36,1,id);
          const height=.95*fill,y=h+.21+height/2;
          box(x,y,v,1.29,height,.97,cartons[(n+i*3)%cartons.length],id);
          box(x,y,v,1.3,height+.01,.068,'#e6d0a1',id);
          if(height>.5) {
            box(x+face*.65,y+.1,v+.22,.015,.19,.28,'#fff8df',id);
            box(x,y,v,1.298,.018,.977,'#8a6b4b',id);
          }
        }
      }
      mark(x,4.39,z,1.61,.085,2.34,colour,id);
      mark(x,4.44,z,1.35,.015,2,'#233951',id);
      if(r.qty)mark(x,4.46,z+1-Math.min(1,r.qty/r.capacity),1.34,.025,2*Math.min(1,r.qty/r.capacity),colour,id);
      mark(x+face*.845,4.19,z,.07,.22,2.38,colour,id);
    });
    for(const unit of s.data.equipment){const {x,z}=pos(unit.node);forklift(x,z,unit.status);}
    flush(base);
    // The roof is only visible from the moving camera. Keep the overhead view open.
    clear(roof);
    box(cx,6.55,cz,width,.14,depth,'#95a4af');
    for(let z=north+1;z<south;z+=4) {
      box(cx,6.24,z,width,.35,.17,'#455769');
      for(const zone of s.zones) {
        box(zone.x,5.96,z,1.45,.18,.57,'#707d89');
        mark(zone.x,5.85,z,1.24,.06,.43,'#faffff');
      }
    }
    flush(roof);
  }

  function path({scene:s,route,selected,closures,index}) {
    clear(lines);
    const pos=id=>s.nodes.get(id);
    for(const e of s.data.edges) if(e.closed||closures.includes(e.id)) {
      const a=pos(e.a),b=pos(e.b),x=(a.x+b.x)/2,z=(a.z+b.z)/2;
      mark(x,.7,z,a.x===b.x?1.96:.18,.33,a.z===b.z?1.96:.18,'#ef3a43');
      mark(x,.34,z,.15,.68,.15,'#fff');
    }
    if(route) {
      const current=route.visits[index];
      for(let i=1;i<route.path.length;i++){
        const p=pos(route.path[i-1]),q=pos(route.path[i]);
        const dx=q.x-p.x,dz=q.z-p.z,w=Math.abs(dx),d=Math.abs(dz),x=p.x+dx/2,z=p.z+dz/2;
        const active=i>current.start && i<=current.end;
        mark(x,.048,z,w+.51,.015,d+.51,'#193d54');
        mark(x,.067+(active ? .01 : 0),z,w+.28,.008,d+.28,active?'#f8fb76':i<=current.start?'#648398':'#00f5da');
        for(let j=1;j<Math.hypot(dx,dz);j+=1.2) mark(p.x+Math.sign(dx)*j,.088,p.z+Math.sign(dz)*j,w ? .19 : .085,.01,d ? .19 : .085,'#285774');
      }
    }
    const bin=s.racks.find(b=>b.id===selected);
    if(bin) for(const dx of [-.83,.83]) for(const dz of [-1.2,1.2])mark(bin.x+dx,2.31,bin.z+dz,.073,4.62,.073,'#fff674');
    flush(lines);
  }

  box(0,.41,0,.77,.66,.92,'#1087b1');
  for(const x of [-.33,.33])for(const z of [-.31,.31])box(x,.18,z,.18,.36,.25,'#0d283d');
  mark(0,.8,0,.82,.11,.98,'#f6ff90');
  box(0,.99,0,.48,.28,.48,'#bb8851');flush(cart);
  const controls=new OrbitControls(camera,canvas);
  controls.maxPolarAngle=Math.PI*.485;controls.enablePan=true;controls.minDistance=.5;
  const temp=new T.Vector3();
  let state,pose,walk=false,span=40,points=[],dead=false;
  host.replaceChildren(canvas,overlay);
  overlay.style.cssText='position:absolute;inset:0;pointer-events:none';
  function render(){
    if(!state||dead||!host.clientWidth)return;
    renderer.render(scene,camera);
    const w=host.clientWidth,h=host.clientHeight;
    ctx.clearRect(0,0,w,h);
    points=[];
    function tag(text,x,y,z,bg,fg='#fff',id=null,size=11){
      temp.set(x,y,z).project(camera);
      if(temp.z>1 || temp.z< -1)return;
      const u=(1+temp.x)*w/2;let v=(1-temp.y)*h/2;
      ctx.font='bold '+size+'px system-ui';ctx.textBaseline='middle';ctx.textAlign='center';
      const a=ctx.measureText(text).width+14,b=size+10;
      if(u<a/2||u>w-a/2||v<b/2||v>h-b/2)return;
      const overlaps=()=>points.some(p=>Math.abs(p.u-u)<(p.a+a)/2 && Math.abs(p.v-v)<(p.b+b)/2);
      if(overlaps() && id && !walk){
        const anchor=v;
        for(const shift of [-1,1,-2,2]) {
          v=anchor+(b+2)*shift;
          if(!overlaps()&&v>b/2&&v<h-b/2)break;
        }
        if(overlaps()||v<b/2||v>h-b/2)return;
        ctx.beginPath();ctx.moveTo(u,anchor);ctx.lineTo(u,v);ctx.strokeStyle='#a6e9f1';ctx.stroke();
      }
      if(overlaps())return;
      ctx.beginPath();ctx.roundRect(u-a/2,v-b/2,a,b,5);ctx.fillStyle=bg;ctx.fill();
      ctx.fillStyle=fg;ctx.fillText(text,u,v+1);points.push({u,v,a,b,id});
    }
    const {scene:s,route,index,selected}=state;
    if(walk){
      for(const r of s.racks) if(Math.hypot(r.x-camera.position.x,r.z-camera.position.z)<8)tag(r.id,r.x+(r.side==='left' ? .88 : -.88),2.1,r.z,'#0a1a2cea','#fff',r.id,13);
      return;
    }
    // A projected trace keeps paths behind the tall racks legible.
    if(route) {
      const line=new Path2D();
      const projected=route.path.map(id=>{
        const n=s.nodes.get(id);
        temp.set(n.x,.2,n.z).project(camera);
        return {x:(1+temp.x)*w/2,y:(1-temp.y)*h/2,depth:temp.z};
      });
      if(projected.every(p=>Math.abs(p.depth)<1)) {
        projected.forEach((p,i)=>i?line.lineTo(p.x,p.y):line.moveTo(p.x,p.y));
        ctx.lineJoin='round';ctx.lineCap='round';ctx.lineWidth=5;ctx.strokeStyle='#153949bb';ctx.stroke(line);
        ctx.lineWidth=2.6;ctx.strokeStyle='#57fbdc';ctx.stroke(line);
        for(let i=1;i<projected.length;i++){
          const a=projected[i-1],b=projected[i];
          if(Math.hypot(a.x-b.x,a.y-b.y)<46)continue;
          ctx.save();ctx.translate((a.x+b.x)/2,(a.y+b.y)/2);ctx.rotate(Math.atan2(b.y-a.y,b.x-a.x));
          ctx.beginPath();ctx.moveTo(-3,-4);ctx.lineTo(4,0);ctx.lineTo(-3,4);ctx.closePath();
          ctx.fillStyle='#fff';ctx.fill();ctx.restore();
        }
      }
    }
    const chosen=s.racks.find(b=>b.id===selected);
    const small=w<560;
    if(chosen)tag(chosen.id+'   '+Math.round(chosen.qty/chosen.capacity*100)+'%',chosen.x,5.25,chosen.z,'#f9fb8f','#142032',chosen.id,small?10:12);
    route?.visits.forEach((v,i)=>{
      if(v.pack || v.bin===selected)return;
      const r=s.racks.find(b=>b.id===v.bin);
      tag((i+1)+(small?'':'  '+r.id),r.x,5.15,r.z,i===index?'#f9fb8f':'#0b2734ed',i===index?'#112030':'#79f4e2',r.id,small?10:11);
    });
    for(const b of s.racks) if(b.qty>b.capacity)tag(b.id+' !',b.x,5.25,b.z,'#c63142','#fff',b.id);
    for(const e of s.data.equipment){
      const n=s.nodes.get(e.node);
      tag(e.id+(small?'':'  ·  '+e.status),n.x,3.18,n.z,'#142231ee',statusColour[e.status],null,10);
    }
    for(const n of s.zones)tag((small?'':'Zone ')+n.name,n.x,.28,n.z+2.5,'#172638d9','#fff',null,11);
    for(const [id,txt] of [[s.data.start,'Start'],[s.data.finish,'Pack']]){
      const n=s.nodes.get(id);tag(txt,n.x,.65,n.z,'#112035','#f9fffa');
    }
  }
  function fit(){
    if(!state)return;
    const {cx,cz,width,depth}=state.scene;
    span=Math.max(width,depth,6);
    const dist=span*Math.max(1.93,2.19/camera.aspect);
    camera.position.set(cx+.38*dist,.4+.71*dist,cz+.60*dist);
    controls.target.set(cx,.4,cz);
    controls.maxDistance=span*6;controls.update();render();
  }
  function resize(){
    const w=host.clientWidth,h=host.clientHeight;
    if(!w||!h||dead)return;
    const k=Math.min(devicePixelRatio||1,1.7);
    renderer.setPixelRatio(k);renderer.setSize(w,h,false);
    overlay.width=w*k;overlay.height=h*k;ctx.scale(k,k);
    camera.aspect=w/h;camera.updateProjectionMatrix();
    if(!walk)fit();else render();
  }
  const hit=new T.Raycaster();
  let start;
  canvas.onpointerdown=e=>{start=[e.clientX,e.clientY];};
  canvas.onclick=e=>{
    if(!start||Math.hypot(e.clientX-start[0],e.clientY-start[1])>5)return;
    const tag=points.find(p=>p.id&&Math.abs(p.u-e.offsetX)<p.a/2&&Math.abs(p.v-e.offsetY)<p.b/2);
    if(tag)return select(tag.id);
    hit.setFromCamera({x:2*e.offsetX/canvas.clientWidth-1,y:1-2*e.offsetY/canvas.clientHeight},camera);
    const first=hit.intersectObjects(base.children)[0];
    const id=first?.object.userData.ids[first.instanceId];
    if(id)select(id);
  };
  canvas.addEventListener('webglcontextlost',onLoss);
  controls.addEventListener('change',render);
  const observer=new ResizeObserver(resize);observer.observe(host);
  return {
    update(next) {
      const reset=state?.scene!==next.scene;
      if(reset||state.layer!==next.layer)hall(next.scene,next.layer);
      state=next;path(state);if(reset)resize();else render();
    },
    move(next,follow) {
      pose=next;
      roof.visible=!!(follow&&pose);cart.visible=!!pose&&!follow;
      if(pose){cart.position.set(pose.x,0,pose.z);cart.rotation.y=Math.atan2(pose.dx,pose.dz);}
      if(follow&&pose){
        walk=true;controls.enabled=false;
        camera.fov=78;camera.updateProjectionMatrix();
        camera.position.set(pose.x,1.64,pose.z);
        camera.lookAt(pose.x+pose.dx*4,1.55,pose.z+pose.dz*4);
      } else if(walk){
        walk=false;controls.enabled=true;camera.fov=37;camera.updateProjectionMatrix();fit();
      }
      render();
    },
    reset:fit,
    destroy(){dead=true;observer.disconnect();controls.dispose();canvas.removeEventListener('webglcontextlost',onLoss);
      [roof,base,lines,cart].forEach(clear);[cube,wheel,flat,paint].forEach(m=>m.dispose());renderer.dispose();canvas.remove();overlay.remove();}
  };
}
