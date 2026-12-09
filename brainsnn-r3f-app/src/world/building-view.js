import {BRAND_3D,hexNumber,styleRenderer,styleScene,addLightRig,brandGrid} from '../lib/brand3d.js';

/**
 * The building-scale coordination study in 3D. It draws, as instances, exactly the parts that
 * public/world/building-coordination.mjs counts (buildingScene: straight lengths, fittings, terminals,
 * hangers and riser clamps), the synthetic structure, and the clash markers of one round. It computes
 * nothing about the design itself. Like src/lib/brand3d.js it takes the 3D library as an argument, so it never
 * imports three: src/world/twin-renderer.js passes its own copy, and three.js is fetched once, lazily.
 */
export function createBuildingView(THREE,OrbitControls,container,{building,structure,systems,onSelect=()=>{},onView=()=>{}}){
  const fx=building.footprint.x,fz=building.footprint.z,top=building.levels.at(-1).slabTop;
  const cx=(fx[0]+fx[1])/2,cz=(fz[0]+fz[1])/2,span=Math.max(fx[1]-fx[0],fz[1]-fz[0],top);
  const local=p=>[p[0]-cx,p[1],p[2]-cz];
  const renderer=new THREE.WebGLRenderer({antialias:true,alpha:false,powerPreference:'default',preserveDrawingBuffer:true});
  styleRenderer(renderer,THREE);renderer.localClippingEnabled=true;
  const canvas=renderer.domElement;canvas.tabIndex=0;
  canvas.setAttribute('aria-label','Synthetic 8-storey building with its pipes, ducts, cable trays, sprinkler heads, diffusers and hangers. Drag to orbit, scroll to zoom. Arrow keys orbit, 0 resets. The lists beside the view hold the same information as text.');
  container.append(canvas);
  const scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera(38,1,.05,span*40),controls=new OrbitControls(camera,canvas);
  controls.enableDamping=false;controls.screenSpacePanning=true;
  styleScene(scene,THREE,{span,fog:false});addLightRig(scene,THREE,{span});
  const grid=brandGrid(THREE,{size:span*2.2,divisions:22});grid.position.y=-.02;scene.add(grid);

  // Shared unit geometries; each instance scales them.
  const geo={
    box:new THREE.BoxGeometry(1,1,1),
    pipe:new THREE.CylinderGeometry(.5,.5,1,12,1,false),
    joint:new THREE.IcosahedronGeometry(.5,1),
    head:new THREE.ConeGeometry(.5,1,10),
    disc:new THREE.CylinderGeometry(.5,.5,1,14),
  };
  const clipPlanes=[];
  const mat=(color,o={})=>new THREE.MeshStandardMaterial({color,roughness:.5,metalness:.15,clippingPlanes:clipPlanes,...o});
  const materials={
    service:mat(0xffffff,{roughness:.42,metalness:.28}),
    tray:mat(0xffffff,{roughness:.6,metalness:.35}),
    steel:mat(0x9aabbc,{roughness:.35,metalness:.6}),
    plenum:mat(0xc4cdd7,{roughness:.4,metalness:.45}),
    face:mat(0xe9eef3,{roughness:.7,metalness:0}),
    head:mat(0xff6b5e,{roughness:.35,metalness:.4,emissive:0x5a1010,emissiveIntensity:.6}),
    concrete:mat(0x5d6e82,{roughness:.92,metalness:0}),
    core:mat(0x7b8ca0,{roughness:.9,metalness:0,transparent:true,opacity:.42,depthWrite:false}),
    plant:mat(0x8fa6bd,{roughness:.45,metalness:.5}),
    slab:mat(hexNumber(BRAND_3D.dark.ground),{roughness:.95,metalness:0,transparent:true,opacity:.16,depthWrite:false,side:THREE.DoubleSide}),
    floor:mat(0x1f2b3a,{roughness:.95,metalness:0}),
    ceiling:mat(0xcfe9ff,{roughness:1,metalness:0,transparent:true,opacity:.05,depthWrite:false,side:THREE.DoubleSide}),
    hard:new THREE.MeshBasicMaterial({color:hexNumber(BRAND_3D.danger),transparent:true,opacity:.92,depthTest:false,clippingPlanes:clipPlanes}),
    near:new THREE.MeshBasicMaterial({color:hexNumber(BRAND_3D.warn),transparent:true,opacity:.92,depthTest:false,clippingPlanes:clipPlanes}),
    edge:new THREE.LineBasicMaterial({color:hexNumber(BRAND_3D.dark.edge),transparent:true,opacity:.22,clippingPlanes:clipPlanes}),
  };
  const colour=new Map(Object.entries(systems).map(([k,s])=>[k,new THREE.Color(s.color)]));
  const selectedColour=new THREE.Color(BRAND_3D.selected).multiplyScalar(1.6);
  const root=new THREE.Group();scene.add(root);
  let data=null,issues=[],filter={systems:new Set(Object.keys(systems)),level:null,structure:true,hangers:true,clashes:true,cut:null};
  let highlighted=new Set(),meshes=[],drawn={},disposed=false,frame=0,down=null,applyingView=false;

  const m4=new THREE.Matrix4(),q=new THREE.Quaternion(),s3=new THREE.Vector3(),p3=new THREE.Vector3(),up=new THREE.Vector3(0,1,0),dir=new THREE.Vector3();
  function boxMatrix(min,max){p3.set((min[0]+max[0])/2-cx,(min[1]+max[1])/2,(min[2]+max[2])/2-cz);s3.set(Math.max(max[0]-min[0],.001),Math.max(max[1]-min[1],.001),Math.max(max[2]-min[2],.001));return m4.compose(p3,q.identity(),s3);}
  function centred(at,size){p3.set(at[0]-cx,at[1],at[2]-cz);s3.set(...size);return m4.compose(p3,q.identity(),s3);}
  function along(a,b,d){const A=local(a),B=local(b);dir.set(B[0]-A[0],B[1]-A[1],B[2]-A[2]);const len=Math.max(dir.length(),.001);dir.divideScalar(len);p3.set((A[0]+B[0])/2,(A[1]+B[1])/2,(A[2]+B[2])/2);q.setFromUnitVectors(up,dir);s3.set(d,len,d);return m4.compose(p3,q,s3);}
  // A rectangular length: width across, height vertical; on a riser or drop, width along x and height along z.
  function rect(seg){const [w,h]=[seg.w,seg.h],a=seg.a,b=seg.b,min=[0,1,2].map(k=>Math.min(a[k],b[k])),max=[0,1,2].map(k=>Math.max(a[k],b[k]));
    const half=seg.axis===0?[0,h/2,w/2]:seg.axis===2?[w/2,h/2,0]:[w/2,0,h/2];return boxMatrix(min.map((v,k)=>v-half[k]),max.map((v,k)=>v+half[k]));}

  function batch(name,geometry,material,items,place,{colourOf=null,order=0}={}){
    if(!items.length)return null;
    const mesh=new THREE.InstancedMesh(geometry,material,items.length);mesh.name=name;mesh.renderOrder=order;
    const ids=new Array(items.length);
    items.forEach((item,i)=>{mesh.setMatrixAt(i,place(item));ids[i]=item;if(colourOf)mesh.setColorAt(i,highlighted.has(item.id)?selectedColour:colourOf(item));});
    mesh.instanceMatrix.needsUpdate=true;if(mesh.instanceColor)mesh.instanceColor.needsUpdate=true;
    mesh.computeBoundingSphere();mesh.userData.items=ids;mesh.frustumCulled=false;root.add(mesh);meshes.push(mesh);drawn[name]=(drawn[name]||0)+items.length;return mesh;
  }
  function clear(){for(const m of meshes){root.remove(m);if(m.isInstancedMesh)m.dispose();else m.geometry?.dispose?.();}meshes=[];drawn={};}

  function rebuild(){
    clear();if(!data)return draw();
    const L=filter.level,levelOk=x=>L===null||x.level===L,sysOk=x=>filter.systems.has(x.sys);
    const keep=list=>list.filter(x=>levelOk(x)&&sysOk(x));
    const sc=c=>colour.get(c.sys);
    const segs=keep(data.segments),fits=keep(data.fittings),terms=keep(data.terminals),hangs=filter.hangers?keep(data.hangers):[];
    const round=s=>systems[s.sys].shape==='round';
    batch('pipe',geo.pipe,materials.service,segs.filter(round),s=>along(s.a,s.b,s.w),{colourOf:sc});
    batch('duct',geo.box,materials.service,segs.filter(s=>systems[s.sys].shape==='rect'),rect,{colourOf:sc});
    batch('tray',geo.box,materials.tray,segs.filter(s=>systems[s.sys].shape==='tray'),rect,{colourOf:sc});
    batch('pipe-fitting',geo.joint,materials.service,fits.filter(round),f=>centred(f.at,[f.d*1.18,f.d*1.18,f.d*1.18]),{colourOf:sc});
    // A rectangular fitting covers both sections where two lengths meet, which closes the outside corner of an elbow.
    batch('duct-fitting',geo.box,materials.service,fits.filter(f=>!round(f)),f=>centred(f.at,f.half.map(v=>Math.max(v*2,.04)*1.02)),{colourOf:sc});
    const heads=terms.filter(t=>t.type==='head'),diffusers=terms.filter(t=>t.type==='diffuser'),fixtures=terms.filter(t=>t.type==='fixture');
    batch('head',geo.head,materials.head,heads,t=>centred([t.at[0],t.at[1]+.03,t.at[2]],[.07,.06,.07]));
    batch('diffuser-plenum',geo.box,materials.plenum,diffusers,t=>centred([t.at[0],t.at[1]+.11,t.at[2]],[.6,.18,.6]));
    batch('diffuser-face',geo.box,materials.face,diffusers,t=>centred([t.at[0],t.at[1]+.008,t.at[2]],[.62,.016,.62]));
    batch('fixture',geo.disc,materials.service,fixtures,t=>centred([t.at[0],t.at[1]-.02,t.at[2]],[t.d*2,.04,t.d*2]),{colourOf:sc});
    batch('hanger',geo.box,materials.steel,hangs.filter(h=>h.to!==null),h=>boxMatrix([h.at[0]-.006,h.at[1],h.at[2]-.006],[h.at[0]+.006,Math.max(h.to,h.at[1]+.01),h.at[2]+.006]));
    batch('clamp',geo.box,materials.steel,hangs.filter(h=>h.to===null),h=>centred(h.at,[h.w+.08,.06,h.h+.08]));
    if(filter.clashes){
      // Markers are sized for the view: readable across the whole building, still local on one storey.
      const shown=issues.filter(i=>L===null||i.level===L),size=L===null?.8:.45;
      batch('clash',geo.joint,materials.hard,shown.filter(i=>i.hard),i=>centred(i.at,[size,size,size]),{order:10});
      batch('near-miss',geo.joint,materials.near,shown.filter(i=>!i.hard),i=>centred(i.at,[size*.85,size*.85,size*.85]),{order:10});
    }
    if(filter.structure){
      const st=structure.filter(s=>L===null||s.level===L);
      batch('concrete',geo.box,materials.concrete,st.filter(s=>s.type==='column'||s.type==='beam'),s=>boxMatrix(s.min,s.max));
      batch('core',geo.box,materials.core,st.filter(s=>s.type==='core'),s=>boxMatrix(s.min,s.max),{order:2});
      batch('plant',geo.box,materials.plant,st.filter(s=>s.type==='equipment'),s=>boxMatrix(s.min,s.max));
      const levels=building.levels.filter(l=>L===null||l.index===L);
      // Slabs over each storey; with one storey isolated, its floor is solid and the slab above is left off so the void shows.
      batch('slab',geo.box,materials.slab,L===null?levels:[],l=>boxMatrix([fx[0],l.soffit,fz[0]],[fx[1],l.slabTop,fz[1]]),{order:3});
      batch('floor',geo.box,materials.floor,L===null?[]:levels,l=>boxMatrix([fx[0],l.floor-.25,fz[0]],[fx[1],l.floor,fz[1]]));
      batch('ceiling',geo.box,materials.ceiling,L===null?[]:levels,l=>boxMatrix([fx[0],l.ceiling-.005,fz[0]],[fx[1],l.ceiling,fz[1]]),{order:4});
      const outline=new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(fx[1]-fx[0],1,fz[1]-fz[0])),materials.edge);
      for(const l of levels){const o=outline.clone();o.scale.y=(l.slabTop-l.soffit);o.position.set(0,(l.soffit+l.slabTop)/2,0);root.add(o);meshes.push(o);}
      outline.geometry.dispose();
    }
    draw();
  }

  function draw(){if(disposed||document.hidden)return;cancelAnimationFrame(frame);frame=requestAnimationFrame(()=>{if(!disposed)renderer.render(scene,camera);});}
  function getView(){const o=camera.position.clone().sub(controls.target),r=Math.max(o.length(),1e-6);return{yaw:Math.atan2(o.x,o.z),pitch:Math.asin(Math.max(-1,Math.min(1,o.y/r))),zoom:span*1.7/r,target:[controls.target.x+cx,controls.target.y,controls.target.z+cz]};}
  function setView(v){if(![v.yaw,v.pitch,v.zoom,...v.target].every(Number.isFinite)||v.zoom<=0)return;applyingView=true;try{const r=span*1.7/v.zoom;controls.target.set(v.target[0]-cx,v.target[1],v.target[2]-cz);camera.position.copy(controls.target).add(new THREE.Vector3(Math.sin(v.yaw)*Math.cos(v.pitch)*r,Math.sin(v.pitch)*r,Math.cos(v.yaw)*Math.cos(v.pitch)*r));camera.near=Math.max(r/2000,.02);camera.far=Math.max(span*40,r*10);camera.updateProjectionMatrix();controls.update();draw();}finally{applyingView=false;}}
  const focusY=()=>filter.level===null?top*.45:building.levels[filter.level].ceiling;
  // Pull back on narrow (portrait) stages so the whole footprint stays in frame.
  const fit=()=>Math.min(1,camera.aspect/1.35);
  function reset(){setView(filter.level===null?{yaw:.62,pitch:.38,zoom:fit(),target:[cx,focusY(),cz]}:{yaw:.55,pitch:.62,zoom:1.6*fit(),target:[cx,focusY(),cz]});onView(getView());}
  function plan(){setView({yaw:0,pitch:Math.PI/2-.0005,zoom:(filter.level===null?1.05:1.25)*fit(),target:[cx,focusY(),cz]});onView(getView());}
  function focus(at,zoom=9){const v=getView();setView({...v,pitch:Math.max(v.pitch,.45),target:at,zoom});onView(getView());}
  function resize(){if(disposed)return;const r=container.getBoundingClientRect();if(!r.width||!r.height)return;renderer.setSize(r.width,r.height,false);camera.aspect=r.width/r.height;camera.updateProjectionMatrix();draw();}
  function setCut(z){clipPlanes.length=0;if(Number.isFinite(z))clipPlanes.push(new THREE.Plane(new THREE.Vector3(0,0,-1),z-cz));Object.values(materials).forEach(m=>{m.clippingPlanes=clipPlanes.length?clipPlanes:null;m.needsUpdate=true;});}
  function changed(){draw();if(!applyingView)onView(getView());}
  function pointerDown(e){down=e.button===0?[e.clientX,e.clientY]:null;}
  function pointerUp(e){
    if(!down||Math.hypot(e.clientX-down[0],e.clientY-down[1])>5)return;down=null;
    const r=canvas.getBoundingClientRect(),ray=new THREE.Raycaster();ray.setFromCamera(new THREE.Vector2(2*(e.clientX-r.left)/r.width-1,1-2*(e.clientY-r.top)/r.height),camera);
    const pickable=meshes.filter(m=>m.isInstancedMesh&&!['slab','floor','ceiling','core','concrete','plant'].includes(m.name));
    const cutOk=h=>!clipPlanes.length||clipPlanes[0].distanceToPoint(h.point)>=0;
    const hit=ray.intersectObjects(pickable,false).filter(cutOk).sort((a,b)=>(b.object.renderOrder-a.object.renderOrder)||(a.distance-b.distance))[0];
    if(!hit)return;const item=hit.object.userData.items[hit.instanceId];
    onSelect(['clash','near-miss'].includes(hit.object.name)?{type:'issue',issue:item}:{type:'part',id:item.id,part:hit.object.name});
  }
  function key(e){if(e.key==='0'){e.preventDefault();reset();return;}if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key))return;e.preventDefault();const o=camera.position.clone().sub(controls.target),s=new THREE.Spherical().setFromVector3(o);if(e.key==='ArrowLeft')s.theta-=.12;if(e.key==='ArrowRight')s.theta+=.12;if(e.key==='ArrowUp')s.phi=Math.max(.02,s.phi-.12);if(e.key==='ArrowDown')s.phi=Math.min(Math.PI/2,s.phi+.12);camera.position.copy(controls.target).add(new THREE.Vector3().setFromSpherical(s));controls.update();draw();}
  const observer=new ResizeObserver(resize);observer.observe(container);controls.addEventListener('change',changed);
  canvas.addEventListener('pointerdown',pointerDown);canvas.addEventListener('pointerup',pointerUp);canvas.addEventListener('keydown',key);document.addEventListener('visibilitychange',draw);
  resize();reset();

  return {
    /** Parts from buildingScene() and the clash records of the round being shown. */
    show(sceneData,roundIssues=[]){data=sceneData;issues=roundIssues;rebuild();},
    setFilter(next={}){const prevLevel=filter.level;filter={...filter,...next};if(next.systems)filter.systems=new Set(next.systems);if('cut' in next)setCut(next.cut);rebuild();if(filter.level!==prevLevel)reset();},
    highlight(ids=[]){highlighted=new Set(ids);rebuild();},
    /** Instances drawn per part type; with no filter, lengths + fittings + terminals + hangers equal the component count. */
    stats(){const d={...drawn},count=k=>k.reduce((t,n)=>t+(d[n]||0),0);return{drawn:d,components:count(['pipe','duct','tray','pipe-fitting','duct-fitting','head','diffuser-plenum','fixture','hanger','clamp']),clashes:count(['clash','near-miss']),drawCalls:meshes.length};},
    reset,plan,focus,getView,setView,
    dispose(){disposed=true;cancelAnimationFrame(frame);observer.disconnect();controls.removeEventListener('change',changed);controls.dispose();canvas.removeEventListener('pointerdown',pointerDown);canvas.removeEventListener('pointerup',pointerUp);canvas.removeEventListener('keydown',key);document.removeEventListener('visibilitychange',draw);clear();Object.values(geo).forEach(g=>g.dispose());Object.values(materials).forEach(m=>m.dispose());grid.geometry.dispose();grid.material.dispose();renderer.dispose();renderer.forceContextLoss();canvas.remove();},
  };
}
