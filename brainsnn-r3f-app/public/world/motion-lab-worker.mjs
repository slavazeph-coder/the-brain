import * as armApi from './robot-arm.mjs';
import * as worldApi from './core.mjs';
import {makeMotionReceipt,motionSkillIndex} from './motion-lab-core.mjs';
import {campaignScenes} from './motion-lab-example.mjs';
self.onmessage=async ({data})=>{
  try {
    if(data?.type==='campaign') {
      const rows=[];for(const scene of campaignScenes()){rows.push(await makeMotionReceipt(JSON.stringify(scene),armApi,worldApi));self.postMessage({type:'progress',completed:rows.length,total:12});}
      const skillIndex=await motionSkillIndex(rows,armApi,worldApi);self.postMessage({type:'campaign',rows,skillIndex});
    }else if(data?.type==='plan')self.postMessage({type:'result',bundle:await makeMotionReceipt(data.sourceText,armApi,worldApi)});
    else throw Error('Unsupported request.');
  }catch(e){self.postMessage({type:'error',message:String(e?.message??e)});}
};
