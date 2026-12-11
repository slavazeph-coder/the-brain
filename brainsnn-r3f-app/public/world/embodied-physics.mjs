import {normalizeTask} from './embodied-evidence.mjs';

const FRAME='embodied-fixture-z-up';
const xyz=(a,i)=>Array.from(a.subarray(i*3,i*3+3));
const sub=(a,b)=>a.map((v,i)=>v-b[i]);
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const pointVelocity=(v,p,o)=>{const r=cross(v.slice(0,3),sub(p,o));return v.slice(3).map((x,i)=>x+r[i]);};
export const textHash=async text=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))),x=>x.toString(16).padStart(2,'0')).join('');

export function configureModel(source,input){
  const c=normalizeTask(input);if(typeof source!=='string'||source.length>16384||!source.includes('brainsnn-compliant-grasp-v1'))throw Error('Unsupported gripper model.');
  const once=(text,pattern,value)=>{let count=0;const changed=text.replace(pattern,(match,a,b)=>{count++;return a+value+b;});if(count!==1)throw Error('The gripper model structure has changed.');return changed;};
  let xml=once(source,/(<geom\s+name="object_geom"[^>]*\bmass=")[^"]+("[^>]*>)/g,String(c.massKg));
  xml=once(xml,/(<geom\s+condim="3"\s+friction=")[^"]+("[^>]*>)/g,`${c.frictionBefore} 0.005 0.0001`);
  let motors=0;xml=xml.replace(/(<motor[^>]*\bctrlrange=")[^"]+("[^>]*>)/g,(m,a,b)=>{motors++;return a+`0 ${c.maxGripN}`+b;});if(motors!==2)throw Error('Expected two grip actuators.');
  return xml;
}

/** Same native fixture and sensor equations as robotics/embodied/physics.py. */
export async function createEmbodiedPhysics(mj,source,input){
  const config=normalizeTask(input),modelXml=configureModel(source,config);
  if(mj.mj_versionString()!=='4.0.1')throw Error('The MuJoCo runtime version needs qualification.');
  const model=mj.MjModel.from_xml_string(modelXml);let data,forceBuffer,velocityBuffer;
  try{data=new mj.MjData(model);forceBuffer=new mj.DoubleBuffer(6);velocityBuffer=new mj.DoubleBuffer(6);}catch(error){velocityBuffer?.delete();forceBuffer?.delete();data?.delete();model.delete();throw error;}
  const id=(kind,name)=>{const ref=model[kind](name);try{return ref.id;}finally{ref.delete();}};
  let closed=false;
  try{
    const pads=['left','right'].map(s=>id('geom',`${s}_pad`)),bodies=['left','right'].map(s=>id('body',`${s}_finger`));
    const objectBody=id('body','object'),objectGeom=id('geom','object_geom'),objectQ=model.jnt_qposadr[id('jnt','object_free')];
    const flex=['left','right'].map(s=>model.jnt_qposadr[id('jnt',`${s}_flex`)]),slides=['left','right'].map(s=>model.jnt_qposadr[id('jnt',`${s}_slide`)]);
    const support=model.body_mocapid[id('body','support')],sites=['left','right'].map(s=>['root','taxel','tip'].map(p=>id('site',`${s}_${p}`)));
    const dt=.001;let steps=0;
    const guard=()=>{if(closed)throw Error('Physics is closed.');};
    const friction=value=>{for(const geom of [...pads,objectGeom])model.geom_friction[geom*3]=value;};
    // XBODY reports velocity at xpos (body origin), which is the point from
    // which the contact offset below is measured. BODY would use inertial COM.
    const velocity=body=>{mj.mj_objectVelocity(model,data,mj.mjtObj.mjOBJ_XBODY.value,body,velocityBuffer.GetView(),0);return Array.from(velocityBuffer.GetView());};
    function observe(){
      const normal=[0,0],shear=[0,0],slip=[0,0];let contactCount=0;
      const objectV=velocity(objectBody),padV=bodies.map(velocity);
      for(let k=0;k<data.ncon;k++){
        const contact=data.contact.get(k);try{
          if(contact.geom1!==objectGeom&&contact.geom2!==objectGeom)continue;
          for(let i=0;i<2;i++){
            if(contact.geom1!==pads[i]&&contact.geom2!==pads[i])continue;
            // Output parameters must refer to WASM-owned memory, not a JS-only array.
            mj.mj_contactForce(model,data,k,forceBuffer.GetView());const wrench=Array.from(forceBuffer.GetView()),f=Math.max(0,wrench[0]);if(f<=1e-9)continue;
            normal[i]+=f;shear[i]+=Math.hypot(wrench[1],wrench[2]);
            const p=Array.from(contact.pos),relative=sub(pointVelocity(objectV,p,xyz(data.xpos,objectBody)),pointVelocity(padV[i],p,xyz(data.xpos,bodies[i])));
            const axis=Array.from(contact.frame).slice(0,3),dot=axis.reduce((n,v,j)=>n+v*relative[j],0);
            slip[i]+=f*Math.hypot(...relative.map((v,j)=>v-axis[j]*dot));contactCount++;
          }
        }finally{contact.delete();}
      }
      const fingerPointsM=sites.map(row=>row.map(index=>xyz(data.site_xpos,index)));
      return{tS:Number(data.time.toFixed(10)),frameId:FRAME,normalForceN:normal,shearForceN:shear,slipMps:slip.map((v,i)=>normal[i]>1e-9?v/normal[i]:0),jointPositionRad:flex.map(q=>data.qpos[q]),jointDisplacementM:slides.map(q=>data.qpos[q]),taxelPositionsM:fingerPointsM.map(points=>points[1]),fingerPointsM,objectPositionM:xyz(data.xpos,objectBody),objectQuaternionWxyz:Array.from(data.xquat.subarray(objectBody*4,objectBody*4+4)),objectVelocityMps:objectV.slice(3),objectVisible:config.visionEnabled,contactCount,supportPositionM:xyz(data.mocap_pos,support)};
    }
    function reset(seed=config.seed){guard();mj.mj_resetData(model,data);steps=0;data.qpos[objectQ]=((Math.imul(seed,1664525)+1013904223)>>>0)/2**32*.001-.0005;data.mocap_pos.set([0,0,.065],support*3);friction(config.frictionBefore);mj.mj_forward(model,data);return observe();}
    function step(gripN,interval=config.controlDtS){
      guard();if(typeof gripN!=='number'||!Number.isFinite(gripN)||gripN<0||gripN>config.maxGripN)throw Error('Grip command exceeds its declared bounds.');
      const count=Math.round(interval/dt);if(!Number.isFinite(interval)||interval<.005||interval>.05||Math.abs(count*dt-interval)>1e-10||data.time+interval>config.durationS+1e-8)throw Error('Invalid control interval.');
      data.ctrl.set([gripN,gripN]);for(let k=0;k<count;k++){
        const before=data.time;data.mocap_pos[support*3+2]=.065-.12*Math.max(0,Math.min(1,(before-.7)/.2));
        friction(before+1e-10>=config.disturbanceAtS?config.frictionAfter:config.frictionBefore);mj.mj_step(model,data);steps++;
        if(data.time<before+dt*.5||![...data.qpos,...data.qvel].every(Number.isFinite))throw Error('MuJoCo integration failed or reset its clock.');
      }mj.mj_forward(model,data);return observe();
    }
    const modelSha256=await textHash(modelXml);
    const metadata=()=>({engine:'mujoco',version:mj.mj_versionString(),backend:'single-thread WebAssembly',physicsExecuted:steps>0,taskId:'compliant-grasp',frameId:FRAME,axes:'right-handed Z-up',units:'metres',modelSha256,modelXml,integrationDtS:dt,supportWithdrawalS:[.7,.9],objectSizeM:[.036,.036,.05],contactModel:'MuJoCo frictional contact; compliant jaw hinge springs',sensorModel:'Ideal solver-derived normal/shear force; contact-point tangential relative speed; body-attached taxel sites',physicalRobot:false,calibratedHardware:false,biological:false});
    reset();return{config,reset,step,metadata,close(){if(closed)return;closed=true;forceBuffer.delete();velocityBuffer.delete();data.delete();model.delete();}};
  }catch(error){closed=true;forceBuffer.delete();velocityBuffer.delete();data.delete();model.delete();throw error;}
}
