import {createGraceProviders} from '../src/server/graceProviders.js';

// Deliberately no database, HTTP client, mutation or generate capability exposed.
export function readiness(env = {}) {
  const providers = createGraceProviders({env, fetchImpl: async () => {throw new Error('NETWORK_FORBIDDEN');}});
  return {mode:'no-spend', liveQualified:false, models:providers.catalog().map(m => ({
    provider:m.provider, model:m.model, configured:m.configured === true,
    priceConfigured:m.priceConfigured === true, priceVersion:m.priceVersion,
    availability:'unverified'
  }))};
}
export function estimate({inputTokens, outputTokens, modelIds, attempts, runs=1}, env={}) {
  for (const n of [inputTokens,outputTokens,attempts,runs]) {
    if (!Number.isSafeInteger(n) || n < 1 || n > 1000000) throw new Error('INVALID_QUANTITY');
  }
  if (attempts > 3 || !Array.isArray(modelIds) || !modelIds.length || modelIds.length > 3 || new Set(modelIds).size !== modelIds.length) throw new Error('INVALID_PLAN');
  const catalog = createGraceProviders({env,fetchImpl:async()=>{throw new Error('NETWORK_FORBIDDEN');}}).catalog();
  const rows = Array.from({length:attempts}, (_,i)=>{
    const model = modelIds[Math.min(i,modelIds.length-1)];
    const m = catalog.find(x=>x.model===model);
    if (!m || !m.priceConfigured) throw new Error('UNREVIEWED_MODEL');
    const rate = Math.max(m.priceMicrousdPerInputToken,m.priceMicrousdPerCachedInputToken,m.priceMicrousdPerCacheWriteInputToken,m.priceMicrousdPerLongCacheWriteInputToken);
    const cost = Math.ceil(inputTokens*rate+outputTokens*m.priceMicrousdPerOutputToken);
    if (!Number.isSafeInteger(cost)) throw new Error('INVALID_COST');
    return {model,priceVersion:m.priceVersion,costMicrousd:cost};
  });
  const perRunMicrousd=rows.reduce((s,r)=>s+r.costMicrousd,0);
  const totalMicrousd=perRunMicrousd*runs;
  if (!Number.isSafeInteger(totalMicrousd)) throw new Error('INVALID_COST');
  return {mode:'planning-only',rows,perRunMicrousd,totalMicrousd};
}
