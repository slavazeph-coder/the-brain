import { json } from './worldProjectStore.js';
import { graceFingerprint } from './worldGraceStore.js';
import { SITE_CAMPAIGN_RECEIPT, verifySiteCampaign } from '../../public/world/site-campaign.mjs';

// A proposal opts in through a named, retained campaign input. A filename,
// an uploaded receipt or the caller's reported success can never stand in
// for the tenant's own completed run. Only compact planning metrics go out.
const campaignSource = row => /\.site-campaign\.json$/i.test(row?.name ?? '');
export async function graceSiteCampaigns(projects, principal, project, input) {
  const sources=new Map(project.sources.map(source=>[source.id,source]));
  const campaigns=[], blockers=[];
  for(const change of input.changes){
    const proposal=input.revisions.find(rev=>rev.id===change.proposed_revision_id);
    const selected=(proposal?.source_ids||[]).map(id=>sources.get(id)).filter(campaignSource);
    const block=code=>blockers.push({change_id:change.id,code});
    if(change.evidence_ids.some(id=>campaignSource(sources.get(input.evidence.find(e=>e.id===id)?.source_id)))) {
      block('campaign-is-not-confirmation');continue;
    }
    if(!selected.length)continue;
    if(selected.length!==1){block('campaign-ambiguous');continue;}
    if(!principal.scopes?.includes('processing:read')){block('campaign-read-scope-required');continue;}
    const source=selected[0];
    const found=await projects.store.pool.query(
      `SELECT response FROM brainsnn_world_idempotency
       WHERE tenant_id=$1 AND response->>'kind'='spatial-engine-run'
         AND response->'run'->>'project_id'=$2 AND response->'run'->'result'->>'schema'=$3
         AND response->'run'->'result'->>'inputSha256'=$4
         AND response->'run'->'source_ids' @> $5::jsonb
       ORDER BY created_at DESC,request_key LIMIT 1`,
      [principal.tenant_id,project.id,SITE_CAMPAIGN_RECEIPT,source.sha256,JSON.stringify([source.id])]);
    const run=found.rows.length?json(found.rows[0].response).run:null;
    if(!run||!run.sources?.some(s=>s.id===source.id&&s.sha256===source.sha256)||run.project_version>project.version){
      block('retained-campaign-required');continue;
    }
    const result=run.result;
    try{verifySiteCampaign(result);}catch{block('campaign-integrity');continue;}
    if(proposal.robot.width_m!==result.robot.width||proposal.robot.margin_m!==result.robot.margin||
      proposal.robot.model!==result.robot.name){
      block('campaign-robot-mismatch');continue;
    }
    const best=result.winner;
    if(result.status!=='ready'||!best?.meetsTarget||best.clearanceRequired){block('campaign-unresolved');continue;}
    campaigns.push({change_id:change.id,source_id:source.id,run_id:run.id,receipt_sha256:result.receiptSha256,
      simulation_only:true,physical_verified:false,policy:best.strategy,margin_m:best.marginM,
      speed_mps:best.speedMps,p95_seconds:best.p95Seconds,shifts:result.shiftsPerPolicy,
      trips_per_shift:result.settings.trips,target_minutes:result.settings.targetMinutes,scenarios:result.trialCount});
  }
  if(!campaigns.length)return {input,blockers};
  const {input_sha256:previous,...record}=input;
  const payload={...record,dispatch_simulations:campaigns};
  return {input:{...payload,input_sha256:graceFingerprint(payload)},blockers};
}
