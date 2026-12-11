import * as THREE from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {BRAND_3D,hexNumber,pixelRatio} from '../lib/brand3d.js';

/** Draw only retained physics poses. Rendering never advances the control loop. */
export function createEmbodiedView(container,metadata={}){
  const renderer=new THREE.WebGLRenderer({antialias:true,alpha:false,powerPreference:'low-power',preserveDrawingBuffer:true});
  renderer.setPixelRatio(pixelRatio());renderer.shadowMap.enabled=true;renderer.shadowMap.type=THREE.PCFSoftShadowMap;
  const canvas=renderer.domElement;canvas.tabIndex=0;canvas.setAttribute('aria-label','Gripper replay. Drag to orbit. Arrow keys rotate; Home resets the view.');container.replaceChildren(canvas);
  const scene=new THREE.Scene();scene.background=new THREE.Color(hexNumber(BRAND_3D.dark.background));
  const camera=new THREE.PerspectiveCamera(40,1,.001,10);camera.up.set(0,0,1);
  const controls=new OrbitControls(camera,canvas);controls.enableDamping=false;controls.minDistance=.12;controls.maxDistance=2;controls.target.set(0,0,.1);
  scene.add(new THREE.HemisphereLight(0xe7f5ff,0x303b50,2.2));const light=new THREE.DirectionalLight(0xffedda,3);light.position.set(.3,-.4,.7);light.castShadow=true;Object.assign(light.shadow.camera,{left:-.3,right:.3,top:.3,bottom:-.3,near:.01,far:2});light.shadow.mapSize.set(512,512);light.shadow.normalBias=.0008;scene.add(light);
  const owned=[];function mesh(geometry,color){const m=new THREE.Mesh(geometry,new THREE.MeshStandardMaterial({color,roughness:.6,metalness:.08}));m.castShadow=true;m.receiveShadow=true;scene.add(m);owned.push(m);return m;}
  const floor=mesh(new THREE.PlaneGeometry(1,1),0x111f2c);floor.position.z=-.003;floor.castShadow=false;
  const object=mesh(new THREE.BoxGeometry(1,1,1),0xe1ae65);object.scale.fromArray(metadata.objectSizeM??[.036,.036,.05]);
  const support=mesh(new THREE.BoxGeometry(.06,.06,.02),0x354d63);
  const fingers=[],taxels=[];for(let i=0;i<2;i++){
    const geometry=new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(),new THREE.Vector3()]);
    const line=new THREE.Line(geometry,new THREE.LineBasicMaterial({color:i?0xb99bf1:0x69d9dc}));scene.add(line);fingers.push(line);
    taxels.push(mesh(new THREE.SphereGeometry(.003,12,8),0x68eaff));
  }
  const padMeshes=[mesh(new THREE.BoxGeometry(.012,.045,.065),0x4d99a6),mesh(new THREE.BoxGeometry(.012,.045,.065),0x8375aa)];
  let disposed=false;const draw=()=>{if(!disposed)renderer.render(scene,camera);};
  const reset=()=>{camera.position.set(.26,-.42,.29);controls.target.set(0,0,.1);controls.update();draw();};
  const resize=()=>{if(disposed||!container.clientWidth||!container.clientHeight)return;camera.aspect=container.clientWidth/container.clientHeight;camera.updateProjectionMatrix();renderer.setSize(container.clientWidth,container.clientHeight,false);draw();};
  function show(observation){
    object.position.fromArray(observation.objectPositionM);const g=observation.geometry??{};
    if(g.objectSizeM)object.scale.fromArray(g.objectSizeM);
    const quaternion=observation.objectQuaternionWxyz??g.objectQuaternionWxyz;
    if(quaternion){const [w,x,y,z]=quaternion;object.quaternion.set(x,y,z,w);}
    const supportPosition=observation.supportPositionM??g.supportPositionM;
    support.position.fromArray(supportPosition??[0,0,0]);support.visible=Array.isArray(supportPosition);
    const points=observation.fingerPointsM??g.fingerPointsM;
    for(let i=0;i<2;i++){
      const p=observation.taxelPositionsM[i];taxels[i].position.fromArray(p);taxels[i].material.color.set(observation.normalForceN[i]>.02?0xf7b454:0x68eaff);
      if(points?.[i]?.length>=2){fingers[i].geometry.dispose();fingers[i].geometry=new THREE.BufferGeometry().setFromPoints(points[i].map(v=>new THREE.Vector3(...v)));fingers[i].visible=true;}else fingers[i].visible=false;
      const pad=g.pads?.[i],ends=points?.[i];
      padMeshes[i].visible=Boolean(pad?.quaternionWxyz)||metadata.engine==='mujoco';
      const centre=pad?.positionM??(ends?.length>=2?ends[0].map((x,j)=>(x+ends.at(-1)[j])/2):p);padMeshes[i].position.fromArray(centre);
      const size=pad?.sizeM??[.018,.042,.07];padMeshes[i].scale.set(size[0]/.012,size[1]/.045,size[2]/.065);
      if(pad?.quaternionWxyz){const [w,x,y,z]=pad.quaternionWxyz;padMeshes[i].quaternion.set(x,y,z,w);}
      else padMeshes[i].rotation.set(0,observation.jointPositionRad[i]??0,0);
    }
    draw();
  }
  const key=e=>{if(e.ctrlKey||e.metaKey||e.altKey)return;if(e.key==='Home'){e.preventDefault();reset();return;}if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key))return;e.preventDefault();const offset=camera.position.clone().sub(controls.target);if(e.key==='ArrowLeft'||e.key==='ArrowRight')offset.applyAxisAngle(new THREE.Vector3(0,0,1),e.key==='ArrowLeft'?.15:-.15);else offset.multiplyScalar(e.key==='ArrowUp'?.9:1.1);camera.position.copy(controls.target).add(offset);controls.update();draw();};
  controls.addEventListener('change',draw);canvas.addEventListener('keydown',key);const observer=new ResizeObserver(resize);observer.observe(container);reset();resize();
  return{show,reset,dispose(){disposed=true;observer.disconnect();controls.removeEventListener('change',draw);controls.dispose();canvas.removeEventListener('keydown',key);for(const m of [...owned,...fingers]){m.geometry.dispose();m.material.dispose();}renderer.dispose();renderer.forceContextLoss();canvas.remove();}};
}
