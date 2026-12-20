import * as T from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';

const v=(...xyz)=>new T.Vector3(...xyz);
const palette={steel:0xb4ced3,dark:0x213b4e,teal:0x209e9a,blue:0x276096,orange:0xeeb767,signal:0x53f9ce};
const yAxis=v(0,1,0);
function release(g) {
  const mats = new Set(), shapes=new Set();
  g.traverse(o=>{if(o.geometry)shapes.add(o.geometry);if(o.material)mats.add(o.material);});
  for(const m of mats){m.map?.dispose();m.dispose();}
  for(const s of shapes)s.dispose();
  g.clear();
}
function material(color,metalness=.32,roughness=.5) {
  return new T.MeshStandardMaterial({color,metalness,roughness});
}
function solid(parent,geometry,mat,x,y,z){
  const mesh=new T.Mesh(geometry,mat?.isMaterial?mat:material(mat));
  mesh.position.set(x,y,z);mesh.castShadow=true;mesh.receiveShadow=true;parent.add(mesh);return mesh;
}
const box=(p,c,x,y,z,w,h,d)=>solid(p,new T.BoxGeometry(w,h,d),c,x,y,z);
const drum=(p,c,x,y,z,r,h)=>solid(p,new T.CylinderGeometry(r,r,h,32),c,x,y,z);
function rod(g,mat,a,b,r) {
  const delta=b.clone().sub(a), mid=a.clone().lerp(b,.5);
  if(delta.length()<1e-7)return;
  const m=drum(g,mat,mid.x,mid.y,mid.z,r,delta.length());
  m.quaternion.setFromUnitVectors(yAxis,delta.normalize());return m;
}
function unit(group,n,closed,selected) {
  const {steel,dark,blue,teal,orange,signal}=palette;
  const active=closed?0xeb755b:selected?signal:teal;
  const y=n.y;
  if(['tank','source','outlet','filter'].includes(n.type)){
    const r=n.type==='tank'?1:n.type==='filter'?.48:.70, h=r*2+.85;
    const base=.26;
    drum(group,dark,0,.11,0,r*1.06,.22);
    drum(group,steel,0,base+h/2,0,r,h);
    for(const t of [.04,.3,.75,.97]) drum(group,t===.75?blue:dark,0,base+h*t,0,r+.018,t===.75?.23:.04);
    const cap=solid(group,new T.SphereGeometry(r,32,12),steel,0,h+base,0);cap.scale.y=.32;
    drum(group,dark,0,h+base+r*.34,0,r*.3,.12);
    for(const x of [-.14,.14])box(group,orange,x,h*.5+.15,r+.1,.032,h+.38,.032);
    for(let i=.14;i<h+.26;i+=.28)box(group,orange,0,i,r+.1,.30,.025,.025);
    box(group,active,r*.54,base+h*.45,r*.86,.12,h*.34,.12);
  }else if(n.type==='pump'){
    box(group,dark,0,.14,0,1.73,.28,1);
    box(group,blue,0,y/2,0,1.1,y*.88,.66);
    const end=(x,r,h,c)=>{drum(group,c,x,y,0,r,h).rotation.z=Math.PI/2;};
    end(.15,.44,1.1,teal);end(-.45,.51,.26,blue);end(.68,.42,.16,steel);
    for(let i=0;i<12;i++)end(-.24+i*.07,.46,.028,dark);
    box(group,active,.26,y+.42,0,.28,.19,.38);
  }else if(n.type==='valve'){
    drum(group,dark,0,y/2,0,.105,y);
    drum(group,steel,0,.05,0,.34,.1);
    solid(group,new T.SphereGeometry(.234,18,12),active,0,y,0);
    drum(group,steel,0,y+.245,0,.055,.47);
    const ring=solid(group,new T.TorusGeometry(.285,.037,10,32),closed?0xff674e:orange,0,y+.47,0);
    ring.rotation.x=Math.PI/2;
    for(let i=0;i<3;i++)box(group,active,0,y+.47,0,.54,.04,.035).rotation.y=i*Math.PI/3;
  }else{
    box(group,dark,0,y/2,0,.16,y,.16);
    drum(group,steel,0,y+.08,0,.31,.24).rotation.x=Math.PI/2;
    drum(group,0xf3f5ed,0,y+.08,.135,.27,.04).rotation.x=Math.PI/2;
    box(group,dark,.03,y+.12,.173,.023,.29,.02).rotation.z=-.62;
  }
}
function badge(text,active) {
  const canvas=document.createElement('canvas');canvas.width=320;canvas.height=80;
  const c=canvas.getContext('2d'); c.fillStyle=active?'#76ffe4':'#0e2535';c.beginPath();c.roundRect(3,3,314,74,14);c.fill();
  c.strokeStyle=active?'#76ffe4':'#668298';c.lineWidth=3;c.stroke();
  c.fillStyle=active?'#031f26':'#f3f6fb';c.textAlign='center';c.textBaseline='middle';c.font='600 38px monospace';c.fillText(text,160,42,280);
  const texture=new T.CanvasTexture(canvas);texture.colorSpace=T.SRGBColorSpace;
  const sprite=new T.Sprite(new T.SpriteMaterial({map:texture,depthTest:false,transparent:true,sizeAttenuation:false}));
  sprite.scale.set(.115,.02875,1);sprite.renderOrder=10;return sprite;
}
function routeSampler(route) {
  const pts=route.map(p=>v(p.x,.025,p.z));
  const arc=[0];for(let i=1;i<pts.length;i++)arc.push(arc[i-1]+pts[i].distanceTo(pts[i-1]));
  return (target,t)=>{
    const at=t*arc.at(-1),i=Math.max(1,arc.findIndex(d=>d>=at));
    if(pts.length<2)target.copy(pts[0]);
    else target.lerpVectors(pts[i-1],pts[i],(at-arc[i-1])/Math.max(1e-8,arc[i]-arc[i-1]));
  };
}

export function createSiteViewer(host,onSelect) {
  const renderer=new T.WebGLRenderer({antialias:true,alpha:false,powerPreference:'low-power',preserveDrawingBuffer:true});
  renderer.setPixelRatio(Math.min(devicePixelRatio,1.75));renderer.shadowMap.enabled=true;
  renderer.shadowMap.type=T.PCFSoftShadowMap;
  const canvas=renderer.domElement;canvas.tabIndex=0;canvas.setAttribute('aria-label','3D site. Drag to orbit, or use arrow keys in Walk mode.');host.append(canvas);
  const scene=new T.Scene(),camera=new T.PerspectiveCamera(42,1,.036,440);
  scene.background=new T.Color(0x091522);
  const controls=new OrbitControls(camera,canvas);controls.maxPolarAngle=Math.PI/2-.02;
  const key=new T.DirectionalLight(0xffedcf,2.5);key.castShadow=true;
  key.shadow.mapSize.set(1024,1024);key.shadow.normalBias=.018;
  scene.add(key,key.target,new T.HemisphereLight(0xe0efff,0x6886ac,2.05));
  const physical=new T.Group(),overlays=new T.Group();scene.add(physical,overlays);
  const ray=new T.Raycaster(),keys=new Set();
  let W,D,walk=false,yaw=0,pitch=0,gesture,dirty=true,raf,paused=false,body,route=[],drops=[],objects=[],time=0,last=0,moveBody;
  const resize=new ResizeObserver(()=>{
    const w=host.clientWidth,h=host.clientHeight; if(!w||!h)return;
    renderer.setSize(w,h,false);camera.aspect=w/h;camera.updateProjectionMatrix();dirty=true;
  });resize.observe(host);
  controls.addEventListener('change',()=>{dirty=true;});
  function aim() {camera.rotation.order='YXZ';camera.rotation.set(pitch,yaw,0);dirty=true;}
  function mode(which) {
    walk=which==='walk';controls.enabled=!walk;keys.clear();
    if(walk) {
      camera.position.set(W*.22,1.62,D*.78);yaw=-.65;pitch=-.09;aim();canvas.focus({preventScroll:true});
    }else{
      const fit=Math.max(D,W/Math.max(.55,camera.aspect)*.93);
      controls.target.set(W/2,.55,D*.49);
      camera.position.copy(controls.target).add(v(.5,1.06,1.17).multiplyScalar(fit*1.04));
      controls.update();
    }
    dirty=true;
  }
  function focus(tag){
    const p=objects.find(a=>a.userData.key===tag)?.position;if(!p)return;
    if(walk){
      yaw=Math.atan2(camera.position.x-p.x,camera.position.z-p.z);pitch=-.07;aim();
    } else {
      controls.target.copy(p).add(v(0,.95,0));camera.position.copy(controls.target).add(v(2.7,2.75,4.3));controls.update();dirty=true;
    }
  }
  function step(key,dt=.2) {
    if(!walk)return;
    if(key==='ArrowLeft'||key==='ArrowRight'){yaw+=dt*(key==='ArrowLeft'?1:-1)*1.6;aim();return;}
    const dir=['ArrowUp','w'].includes(key)?1:-1;
    const side=['a','d'].includes(key);
    const head=yaw+(side?Math.PI/2:0);
    const speed=(side?(key==='a'?1:-1):dir)*dt*3;
    camera.position.x=T.MathUtils.clamp(camera.position.x-speed*Math.sin(head),.05,W-.05);
    camera.position.z=T.MathUtils.clamp(camera.position.z-speed*Math.cos(head),.05,D-.05);dirty=true;
  }
  canvas.addEventListener('keydown',e=>{if(walk&&['w','a','s','d','ArrowDown','ArrowUp','ArrowLeft','ArrowRight'].includes(e.key)){keys.add(e.key);e.preventDefault();}});
  canvas.addEventListener('keyup',e=>keys.delete(e.key));canvas.addEventListener('blur',()=>keys.clear());
  canvas.addEventListener('pointerdown',e=>{gesture={x:e.clientX,y:e.clientY,yaw,pitch};if(walk)canvas.setPointerCapture(e.pointerId);});
  canvas.addEventListener('pointermove',e=>{if(walk&&gesture){yaw=gesture.yaw-(e.clientX-gesture.x)*.006;pitch=T.MathUtils.clamp(gesture.pitch-(e.clientY-gesture.y)*.006,-1.3,1.3);aim();}});
  canvas.addEventListener('pointercancel',()=>{gesture=null;});
  canvas.addEventListener('pointerup',e=>{
    const g=gesture;gesture=null;if(!g||Math.hypot(g.x-e.clientX,g.y-e.clientY)>5)return;
    const rect=canvas.getBoundingClientRect();
    ray.setFromCamera({x:2*(g.x-rect.left)/rect.width-1,y:1-2*(g.y-rect.top)/rect.height},camera);
    const hit=ray.intersectObjects(objects,true)[0];if(!hit)return;
    let o=hit.object;while(o&&!o.userData.key)o=o.parent;
    if(o)onSelect(o.userData.key);
  });
  function update(input,report,options={}) {
    const {world,process}=report, {selected,xray,isolate,light='day'}=options;
    const recenter=world.width!==W||world.depth!==D||options.reset;
    W=world.width;D=world.depth;
    release(physical);release(overlays);drops=[];objects=[];body=null;time=0;
    key.position.set(W*.22,Math.max(W,D)*.9,D);key.target.position.set(W*.5,0,D*.5);
    key.color.set(light==='dusk'?0xffa962:0xffedcf);key.intensity=light==='dusk'?1.7:2.5;
    const extent=Math.max(W,D);
    Object.assign(key.shadow.camera,{left:-extent,right:extent,top:extent,bottom:-extent,far:extent*4+20});key.shadow.camera.updateProjectionMatrix();
    const deck=material(light==='dusk'?0x293044:0x33495d,.08,.86);
    if(world.floor){
      const shape=new T.Shape(world.floor.map(([x,z])=>new T.Vector2(x,-z)));
      const m=solid(physical,new T.ShapeGeometry(shape),deck,0,-.01,0);m.rotation.x=-Math.PI/2;
    }else{
      box(physical,deck,W/2,-.12,D/2,W,.24,D);
      const grid=new T.GridHelper(1,Math.round(Math.max(W,D)),0x72879b,0x42596a);
      grid.scale.set(W,1,D);grid.position.set(W/2,.002,D/2);overlays.add(grid);
    }
    const linked=new Set(input.network?.nodes.map(n=>n.objectId).filter(Boolean));
    const add=(id,x,z)=>{
      const g=new T.Group();g.name=id;g.userData.key=id;g.position.set(x,0,z);physical.add(g);objects.push(g);return g;
    };
    const tag=(g,id,y)=>{
      const label=badge(id,id===selected);label.position.copy(g.position);label.position.y=y;overlays.add(label);
    };
    for(const n of input.network?.nodes||[]) {
      if(isolate&&n.tag!==selected)continue;
      const g=add(n.tag,n.x,n.z);unit(g,n,process.closed.includes(n.tag),n.tag===selected);
      const height=new T.Box3().setFromObject(g).max.y;
      if(selected===n.tag||(host.clientWidth>=630&&['valve','tank','outlet','source'].includes(n.type)))tag(g,n.tag,height+.44);
      if(n.tag===selected){
        const ring=solid(overlays,new T.RingGeometry(.84,.91,48),new T.MeshBasicMaterial({color:0x75ffdc,side:T.DoubleSide}),n.x,.019,n.z);
        ring.rotation.x=-Math.PI/2;
      }
    }
    for(const [i,o] of world.objects.entries()){
      if(linked.has(o.id)||isolate&&o.id!==selected)continue;
      const g=add(o.id,o.x+o.w/2,o.z+o.d/2);
      const staged=i>=input.world.objects.length;
      const asset=report.assets?.objects[i];
      const color=staged?0xf16f49:o.kind!=='obstacle'?0xb98850:asset?.material.color||0x688daf;
      const mat=material(color,asset?.material.metalness??.13,asset?.material.roughness??.63);
      const h=Math.max(.04,o.h);
      box(g,mat,0,h/2,0,o.w,h,o.d);
      if(asset&&input.attributes?.[o.id]?.material==='wood'){
        for(const x of [-.32,.32])box(g,palette.dark,x*o.w,h/2,0,.044,h+.02,o.d+.03);
      }
      if(staged||o.id===selected)tag(g,o.id,h+.34);
    }
    if(xray)for(const g of objects)g.traverse(o=>{if(o.material){o.material.transparent=true;o.material.opacity=.28;o.material.depthWrite=false;}});
    for(const edge of process?.edges||[]){
      if(isolate&&edge.from!==selected&&edge.to!==selected)continue;
      const points=edge.points.map(p=>v(...p));
      const line=new T.CurvePath();
      const color=edge.active?edge.highlighted?0x42ecd3:0x5da9fa:0x768393;
      const mat=material(color,.16,.3);mat.transparent=true;mat.opacity=edge.active?.62:.78;mat.depthWrite=false;
      for(let i=1;i<points.length;i++){
        const a=points[i-1],b=points[i];
        if(a.distanceTo(b)<1e-6) continue;
        rod(physical,mat,a,b,.104);line.add(new T.LineCurve3(a,b));
        if(i<points.length-1)solid(physical,new T.SphereGeometry(.112,14,9),mat,...b.toArray());
        if(a.distanceTo(b)>1.25)for(const u of [.23,.77]){
          const mid=a.clone().lerp(b,u),d=b.clone().sub(a).normalize().multiplyScalar(.03);
          rod(physical,palette.steel,mid.clone().sub(d),mid.clone().add(d),.143);
        }
      }
      if(edge.active && line.getLength()>0){
        const count=Math.min(8,Math.ceil(line.getLength()/1.4));
        for(let j=0;j<count;j++){
          const m=solid(overlays,new T.SphereGeometry(.075,10,8),new T.MeshBasicMaterial({color:0xffffff}),0,0,0);
          drops.push({m,line,offset:j/count});
        }
      }
    }
    route=report.current.route;
    if(!isolate && route.length) {
      const pts=route.map(p=>v(p.x,.04,p.z));
      const shape=new T.BufferGeometry().setFromPoints(pts);
      overlays.add(new T.Line(shape,new T.LineBasicMaterial({color:0x84ffe7})));
      const marker=new T.MeshBasicMaterial({color:0x88ffe4});
      for(let i=0;i<pts.length;i+=Math.max(1,Math.ceil(pts.length/120)))drum(overlays,marker,pts[i].x,.033,pts[i].z,.046,.018);
      body=new T.Group();overlays.add(body);
      const r=Math.min(input.robot.width,input.robot.depth)*.5;
      drum(body,palette.dark,0,.12,0,r,.21);drum(body,palette.signal,0,.25,0,r,.052);
      drum(body,0xe3eef4,0,.31,0,r*.96,.1);drum(body,0x243953,0,.4,0,r*.35,.10);
      moveBody=routeSampler(route);body.position.copy(pts[0]);drum(overlays,marker,pts.at(-1).x,.045,pts.at(-1).z,.19,.025);
    }
    if(recenter){
      if(host.clientHeight&&host.clientWidth){
        camera.aspect=host.clientWidth/host.clientHeight;
        camera.updateProjectionMatrix();
      }
      mode('orbit');
    }
    dirty=true;
  }
  function draw(now){
    raf=requestAnimationFrame(draw);
    const dt=Math.min(.07,(now-last)/1000);last=now;
    if(!W||document.hidden)return;
    for(const k of keys)step(k,dt);
    if(!paused){
      time+=dt;
      for(const d of drops)d.m.position.copy(d.line.getPoint((time*.7/d.line.getLength()+d.offset)%1));
      if(body)moveBody(body.position,(time/14)%1);
      if(body||drops.length)dirty=true;
    }
    if(dirty){renderer.render(scene,camera);dirty=false;}
  }
  raf=requestAnimationFrame(draw);
  return {update,mode,focus,step,pause(value){paused=value;},async glb(){
    const model=physical.clone();
    model.traverse(o=>{if(o.material){o.material=o.material.clone();o.material.transparent=false;o.material.depthWrite=true;o.material.opacity=1;}});
    try{return await new GLTFExporter().parseAsync(model,{binary:true});}
    finally{model.traverse(o=>o.material?.dispose());}
  },dispose(){cancelAnimationFrame(raf);resize.disconnect();controls.dispose();release(physical);release(overlays);renderer.dispose();canvas.remove();}};
}
