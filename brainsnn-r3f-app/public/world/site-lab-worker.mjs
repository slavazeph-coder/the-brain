import { runSiteCampaign } from './site-campaign.mjs';
import { simulateSiteLoad } from './site-loads.mjs';
import { reconstructSiteCapture } from './site-capture.mjs';
import { prepareSiteRobot, compareSiteRobotTelemetry } from './site-robot-bridge.mjs';

import { createSiteStereoSequence } from './site-stereo.mjs';
async function stereo(world,rig,frames){
  const sequence=await createSiteStereoSequence(rig,frames);
  return {report:reconstructSiteCapture(world,sequence),sequence};
}
self.onmessage=async({data:{task,args}})=>{
  const operations={stereo,dispatch:runSiteCampaign,payload:simulateSiteLoad,reconstruct:reconstructSiteCapture,
    bridge:prepareSiteRobot,compare:compareSiteRobotTelemetry};
  try {
    if(!Object.hasOwn(operations,task))throw Error('Unknown experiment.');
    self.postMessage({result:await operations[task](...args)});
  } catch(error) {
    self.postMessage({error:error.message||'Check the experiment input.'});
  }
};
