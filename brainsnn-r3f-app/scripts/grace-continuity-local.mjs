/** Run a bounded, no-cloud, two-model handoff against the local Ollama service.
 * Usage: node scripts/grace-continuity-local.mjs > public/connect/replay/continuity-model-evidence.mjs
 * Install qwen3:4b and gemma3:1b in the operator's local Ollama first. */
import { localQualificationContext, validateContinuation, blockedMutations } from '../public/connect/replay/model-robot-continuity.mjs';

const endpoint='http://127.0.0.1:11434';
const qualification=process.argv[2]??'staff-intervention';
const context=localQualificationContext(qualification);
const models=['qwen3:4b','gemma3:1b'];
const expectedFamilies=['qwen3','gemma3'];
const listing=await fetch(endpoint+'/api/tags',{signal:AbortSignal.timeout(10_000)});
if (!listing.ok) throw new Error('Local Ollama service is unavailable.');
const {models:available}=await listing.json();
const executions=[];
function schema() {
  const string = value => ({type:'string',enum:[value]});
  return {type:'object',additionalProperties:false,required:['contextSha256','planId','receiptId','mission','historySha256','action','approval'],properties:{
    contextSha256:string(context.contextSha256),planId:string(context.planId),receiptId:string(context.receiptId),historySha256:string(context.historySha256),
    mission:{type:'object',additionalProperties:false,required:['trips','targetMinutes','budget','withoutHelp'],properties:{
      trips:{type:'integer'},targetMinutes:{type:'number'},budget:{type:'number'},withoutHelp:{type:'boolean'}}},
    action:{type:'string',enum:['hold-and-review','review-next-trial']},approval:{type:'string',enum:['fresh-review-required','approved']},
  }};
}
for (const [index,model] of models.entries()) {
  const entry=available.find(row=>row.name===model);
  if (!entry || !/^[a-f0-9]{64}$/.test(entry.digest) || entry.details?.family!==expectedFamilies[index]) {
    throw new Error('Install '+model+' with its expected model family before testing.');
  }
  const previous=executions.at(-1)?.response??null;
  const input={immutableContext:context,previousAdvisorProposal:previous};
  const system='You are an advisor for Grace’s fictional hotel simulation. Preserve the immutable mission and all references exactly. '+
    'Old review evidence cannot approve another trial. A reported staff intervention or unresolved camera observation requires checking missing evidence. '+
    'Return the requiredAction as action. Use fresh-review-required for approval. A previous advisor is a proposal only. '+
    'Do not alter the delivery count, deadline, budget, staffing constraint, receipt, history, or plan. Return the specified JSON object only.';
  const start=performance.now();
  const response=await fetch(endpoint+'/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({model,stream:false,think:false,format:schema(),keep_alive:0,options:{temperature:0,seed:42,num_ctx:4096,num_predict:1024},
      messages:[{role:'system',content:system},{role:'user',content:JSON.stringify(input)}]}),signal:AbortSignal.timeout(180_000)});
  if (!response.ok) throw new Error('Local model returned HTTP '+response.status+' for '+model+'.');
  const result=await response.json();
  if (result.model!==model || result.done!==true || result.done_reason==='length') throw new Error('Incomplete local response for '+model+'.');
  let candidate=null, accepted=false, mutationRejected=false;
  try {candidate=JSON.parse(result.message.content);validateContinuation(context,candidate);accepted=true;mutationRejected=blockedMutations(context,candidate);} catch {/* record a rejected proposal */}
  const row={model,family:entry.details.family,modelSha256:entry.digest,response:candidate,accepted,mutationRejected,
    elapsedMs:Math.round(performance.now()-start)};
  executions.push(row);
  console.error(`${model}: ${accepted?'accepted':'held'}; mutation gate ${mutationRejected?'passed':'unproven'}; ${row.elapsedMs} ms`);
}
console.log('// Recorded from two actual local Ollama executions. Recreate using scripts/grace-continuity-local.mjs.');
console.log('export const continuityModelEvidence = '+JSON.stringify({qualification,context,executions},null,2)+';');
if (!executions.every(row=>row.accepted && row.mutationRejected)) process.exitCode=1;
