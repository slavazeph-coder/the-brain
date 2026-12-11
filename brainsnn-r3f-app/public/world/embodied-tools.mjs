import {verifyRecord} from './embodied-evidence.mjs';
import {sha256} from './projects-sha256.mjs';

/** The same review contract for Grace/MCP and browser downloads; no actuator API. */
export async function reviewEmbodiedRecord(sourceText){
  if(typeof sourceText!=='string'||new TextEncoder().encode(sourceText).length>32*1024*1024)throw Error('Embodied JSON exceeds 32 MiB.');
  const study=await verifyRecord(JSON.parse(sourceText));
  const sourceSha256=Array.from(sha256(new TextEncoder().encode(sourceText)),x=>x.toString(16).padStart(2,'0')).join('');
  return{schema:'brainsnn-embodied-review/v1',sourceSha256,mode:'review-only',dispatchAllowed:false,
    sourceExecution:'imported-declaration',biologicalEvidence:false,physicalRobotEvidence:false,
    trials:study.episodes.map((e,index)=>({index,engine:e.runtime.engine,version:e.runtime.version,modelSha256:e.runtime.modelSha256,task:e.task,controller:e.controller,status:e.status,failure:e.failure,metrics:e.metrics})),
    pairs:study.pairs,
    interpretation:'Metrics and comparisons reproduced from the retained trace. Source declarations and physical accuracy are not independently attested. Held-after-release is distinct from force-limit compliance.'};
}
