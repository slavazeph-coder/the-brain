import {createController,initialNeural} from './embodied-control.mjs';
import {createEmbodiedPhysics} from './embodied-physics.mjs';
import {normalizeTask,computeMetrics,makeStudy,validateEpisode} from './embodied-evidence.mjs';

let active=false,cancelled=false,loading;
const yieldTask=()=>new Promise(resolve=>setTimeout(resolve,0));
async function getRuntime(){
  if(!loading)loading=Promise.all([
    import('../arena/deformable/vendor/mujoco.js').then(({default:load})=>load()),
    fetch(new URL('./vendor/embodied-fixture.xml',import.meta.url)).then(async r=>{if(!r.ok||r.headers.get('content-type')?.includes('text/html'))throw Error('The gripper fixture is unavailable.');return r.text();}),
  ]).catch(error=>{loading=null;throw error;});
  return loading;
}
async function episode(mj,xml,task,kind,ablation,onProgress){
  const controller=createController(kind,task,{ablation}),env=await createEmbodiedPhysics(mj,xml,task),frames=[];let failure=null;
  try{
    let observation=env.reset(task.seed);frames.push({seq:0,tS:0,observation,neural:initialNeural(kind),action:{gripN:0}});
    for(let i=1;i<=Math.round(task.durationS/task.controlDtS);i++){
      if(i%5===1){await yieldTask();if(cancelled)throw Error('Cancelled by the user.');}
      const output=controller.step(observation,task.controlDtS);observation=env.step(output.gripN,task.controlDtS);
      frames.push({seq:i,tS:observation.tS,observation,neural:output.neural,action:{gripN:output.gripN}});
      if(i%10===0)onProgress(observation.tS/task.durationS);
    }
  }catch(error){failure={stage:cancelled?'cancelled':'control-loop',type:error.name??'Error',message:String(error.message??error).slice(0,500)};}
  const runtime={...env.metadata(),policyExecuted:frames.length>1};env.close();
  const result={schema:'brainsnn-embodied-episode/v1',origin:'simulated',runtime,task,controller:controller.metadata(),frames,status:failure?'failed':'completed',failure,evidence:{physics:runtime.physicsExecuted?'native-simulation':'not-executed',biological:false,physicalRobot:false,controllerLearning:'fixed-rule-adaptation'},metrics:computeMetrics(frames,task,runtime,!failure)};
  return validateEpisode(result);
}
self.onmessage=async({data})=>{
  if(data?.type==='cancel'){cancelled=true;return;}if(data?.type!=='run'||active)return;
  active=true;cancelled=false;const requestId=data.requestId;
  const send=message=>self.postMessage({...message,requestId});
  try{
    const task=normalizeTask(data.task),kinds=data.compare?['feedback','snn']:['snn'];
    send({type:'status',message:'Loading the native physics runtime…'});const[mj,xml]=await getRuntime(),episodes=[];
    for(let i=0;i<kinds.length&&!cancelled;i++){
      send({type:'status',message:`Running ${kinds[i]==='snn'?'spiking':'feedback'} controller ${i+1}/${kinds.length}…`});
      episodes.push(await episode(mj,xml,task,kinds[i],data.ablation??'none',fraction=>send({type:'progress',kind:kinds[i],fraction,index:i,total:kinds.length})));
    }
    if(!episodes.length){send({type:'cancelled'});return;}
    const record=makeStudy(episodes);record.protocol.requestedControllers=kinds;record.protocol.unattempted=kinds.length-episodes.length;
    send({type:'complete',record,cancelled});
  }catch(error){send({type:'error',message:String(error.message??error)});}finally{active=false;}
};
