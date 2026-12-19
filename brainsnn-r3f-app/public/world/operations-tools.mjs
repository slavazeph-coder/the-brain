/** Pure, offline tools shared by the local Grace panel, CLI and stdio MCP. */
import {exampleScenario} from './operations-model.mjs';
import {createBundle,proposeGraceComparison,explainComparison,rankCandidates} from './operations-review.mjs';
import {sampleOperationsCrewRequest,runOperationsCrew,verifyOperationsCrewReceipt} from './operations-crew.mjs';

export function compactOperationsBundle(bundle) {
  return {schema:'brainsnn.operations-agent-result/v1',sourceText:bundle.sourceText,sourceSha256:bundle.sourceSha256,
    reportSha256:bundle.reportSha256,seeds:bundle.report.seeds,baseline:bundle.report.baseline,candidate:bundle.report.candidate,delta:bundle.report.delta,
    resources:bundle.report.candidateRuns.map(run=>({seed:run.seed,resources:run.resources})),explanation:explainComparison(bundle),graceHandoff:bundle.graceHandoff};
}

export function executeOperationsTool(name,args={}) {
  if(name==='brain_operations_crew_example')return sampleOperationsCrewRequest();
  if(name==='brain_operations_crew')return runOperationsCrew(args.request);
  if(name==='brain_operations_crew_verify')return verifyOperationsCrewReceipt(args.receipt,args.request?{request:args.request}:{});
  if(name==='brain_operations_example')return exampleScenario(args.kind??'warehouse');
  if(name==='brain_operations_compare') {
    const bundle=createBundle(args.baseline,args.candidate,{seeds:args.seeds});
    return args.includeTrace===true?bundle:compactOperationsBundle(bundle);
  }
  if(name==='brain_operations_propose') {
    const proposal=proposeGraceComparison(args.command,args.baseline),bundle=createBundle(args.baseline,proposal.candidate,{seeds:args.seeds});
    return {proposal,...compactOperationsBundle(bundle)};
  }
  if(name==='brain_operations_rank') {
    const ranked=rankCandidates(args.baseline,args.candidates,{seeds:args.seeds,minimumThroughput:args.minimumThroughput??0});
    return ranked;
  }
  throw Error('Unknown operations tool.');
}
