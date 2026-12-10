import {createBundle,reopenStudy,validateObservations,rankCandidates,proposeGraceComparison,explainComparison} from './operations-review.mjs';
self.onmessage=({data})=>{
  try {
    if(data.type==='observations')self.postMessage({ok:true,observations:validateObservations(data.observations,data.bundle,data.options)});
    else if(data.type==='rank')self.postMessage({ok:true,ranking:rankCandidates(data.baseline,data.candidates,data.options)});
    else if(data.type==='grace') {
      const proposal=proposeGraceComparison(data.text,data.baseline),bundle=createBundle(data.baseline,proposal.candidate,{seeds:data.seeds});
      self.postMessage({ok:true,bundle,proposal,explanation:explainComparison(bundle)});
    }else if(data.type==='reopen')self.postMessage({ok:true,bundle:reopenStudy(data.bundle)});
    else if(data.type==='compare')self.postMessage({ok:true,bundle:createBundle(data.baseline,data.candidate,{seeds:data.seeds})});
    else throw Error('Unknown operations request.');
  }catch(error){self.postMessage({ok:false,error:String(error.message||error)});}
};
