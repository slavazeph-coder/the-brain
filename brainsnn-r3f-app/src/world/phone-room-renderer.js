import * as T from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';

export function roomViewer(host){
  const renderer=new T.WebGLRenderer({antialias:true,alpha:true,preserveDrawingBuffer:true});
  renderer.setPixelRatio(Math.min(devicePixelRatio,2));
  renderer.domElement.setAttribute('aria-label','Interactive model of the reconstructed room');
  host.append(renderer.domElement);
  const scene=new T.Scene(),model=new T.Group(),track=new T.Group(),camera=new T.PerspectiveCamera(43,1,.01,500);
  const controls=new OrbitControls(camera,renderer.domElement);
  const sky=new T.HemisphereLight(0xfff9ee,0x95b9cb,1.72),key=new T.DirectionalLight(0xffefd5,2.05);
  key.position.set(4,9,5);scene.add(model,track,sky,key);
  let report,mode='orbit',at=0,lines=false;
  function clear(group){
    group.traverse(o=>{o.geometry?.dispose();o.material?.dispose();});
    group.clear();
  }
  function make(entry){
    const {geometry:g}=entry;
    let shape;
    if(g.type==='box')shape=new T.BoxGeometry(...entry.size);
    else{
      const src=new T.BufferGeometry();
      src.setAttribute('position',new T.Float32BufferAttribute(g.vertices,3));
      src.setIndex(g.triangles);
      shape=src.toNonIndexed();shape.computeVertexNormals();src.dispose();
    }
    const mesh=new T.Mesh(shape,new T.MeshStandardMaterial({color:entry.material.color,
      roughness:entry.material.roughness,side:T.DoubleSide}));
    mesh.name=entry.name;mesh.userData={id:entry.id,source:entry.source};
    mesh.position.fromArray(entry.position);mesh.quaternion.fromArray(entry.rotation);
    const edge=new T.LineSegments(new T.EdgesGeometry(shape,25),
      new T.LineBasicMaterial({color:0x25424b,opacity:.45,transparent:true}));
    mesh.add(edge);model.add(mesh);
  }
  function home(){
    const box=new T.Box3().setFromObject(model),c=box.getCenter(new T.Vector3());
    const span=box.getSize(new T.Vector3()).length();
    camera.up.set(0,1,0);camera.fov=43;camera.position.copy(c).addScaledVector(new T.Vector3(.48,.83,1.04),span);
    controls.target.copy(c);controls.minDistance=.12;controls.maxDistance=span*5;controls.update();
  }
  function draw(){
    if(!report||!host.clientWidth||!host.clientHeight)return;
    const w=host.clientWidth,h=host.clientHeight;
    renderer.setSize(w,h,false);renderer.setViewport(0,0,w,h);
    camera.aspect=w/h;
    const c=report.cameras[at],m=c.cameraToWorld;
    const match=mode==='camera';
    controls.enabled=!match;
    if(match){
      const s=Math.min(w/c.width,h/c.height);
      renderer.setViewport((w-s*c.width)/2,(h-s*c.height)/2,c.width*s,c.height*s);
      camera.aspect=c.width/c.height;
      camera.fov=2*Math.atan(.5*c.height/c.focalPx)*180/Math.PI;
      const matrix=new T.Matrix4().set(m[0],-m[1],-m[2],m[3],m[4],-m[5],-m[6],m[7],m[8],-m[9],-m[10],m[11],0,0,0,1);
      matrix.decompose(camera.position,camera.quaternion,camera.scale);
    }
    renderer.toneMapping=T.ACESFilmicToneMapping;
    renderer.toneMappingExposure=match?2**c.exposureStops:1;
    camera.updateProjectionMatrix();
    const outline=report.room.outline;
    for(const mesh of model.children){
      mesh.visible=true;
      const wall=/^wall-(\d+)-/.exec(mesh.userData.id);
      if(wall){
        const a=outline[+wall[1]],b=outline[(+wall[1]+1)%outline.length];
        mesh.visible=(b.x-a.x)*(camera.position.z-a.z)-(b.z-a.z)*(camera.position.x-a.x)>=0;
      }
      mesh.material.wireframe=lines;
    }
    track.visible=!match;
    if(track.children.length)track.children[0].position.set(m[3],m[7],m[11]);
    renderer.render(scene,camera);
  }
  controls.addEventListener('change',draw);
  new ResizeObserver(draw).observe(host);
  return {
    update(r,studio,frame=0){
      clear(model);clear(track);report=r;at=frame;
      if(!r){renderer.clear();return;}
      for(const entry of studio.objects)make(entry);
      const points=r.cameras.map(({cameraToWorld:m})=>new T.Vector3(m[3],m[7],m[11]));
      track.add(new T.Mesh(new T.SphereGeometry(.07,16,12),new T.MeshBasicMaterial({color:0xffa567})));
      if(points.length>1)track.add(new T.Line(new T.BufferGeometry().setFromPoints(points),new T.LineBasicMaterial({color:0x74f7d6})));
      if(mode==='orbit')home();draw();
    },
    frame(i){at=i;draw();},
    view(next,wire){mode=next;lines=wire;if(report&&mode==='orbit')home();draw();},
    glb(){
      if(!report)throw Error('Solve a room first.');
      // A cutaway is for review only. Keep all wall segments in the GLB.
      const group=new T.Group();
      for(const o of model.children){
        const item=o.clone(false);item.visible=true;item.material=o.material.clone();item.material.wireframe=false;
        group.add(item);
      }
      group.userData={reportSha256:report.reportSha256,simulationOnly:true,physicalValidated:false};
      return new GLTFExporter().parseAsync(group,{binary:true}).finally(()=>group.children.forEach(o=>o.material.dispose()));
    }
  };
}
