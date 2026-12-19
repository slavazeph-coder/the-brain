import { pathToFileURL } from 'node:url';
import { createGraceProviders } from '../src/server/graceProviders.js';

// Use the server's catalog with a disabled transport. No ledger, client, or
// inference method is exposed to the offline planner.
function offlineCatalog(env) {
  return createGraceProviders({ env, fetchImpl: async () => { throw Error('NETWORK_FORBIDDEN'); } }).catalog();
}

export function readiness(env = {}) {
  const catalog = offlineCatalog(env);
  return {
    mode: 'no-spend', liveQualified: false,
    models: catalog.map(m => ({
      provider: m.provider, model: m.model, configured: m.configured === true,
      priceConfigured: m.priceConfigured === true, priceVersion: m.priceVersion,
      configurationError: m.configurationError ||
        (catalog.some(other => other !== m && other.model === m.model) ? 'AMBIGUOUS_MODEL' : null),
      availability: 'unverified',
    })),
  };
}

// The provider catalog has already validated rates to six decimal places.
// Round the complete attempt once, as in the native provider reservation.
function plannedCharge(inputTokens, outputTokens, model) {
  const inputRate = Math.max(model.priceMicrousdPerInputToken, model.priceMicrousdPerCachedInputToken,
    model.priceMicrousdPerCacheWriteInputToken, model.priceMicrousdPerLongCacheWriteInputToken);
  const scaled = rate => BigInt(Math.round(rate * 1_000_000));
  const units = BigInt(inputTokens) * scaled(inputRate) + BigInt(outputTokens) * scaled(model.priceMicrousdPerOutputToken);
  const charge = Number((units + 999_999n) / 1_000_000n);
  if (!Number.isSafeInteger(charge)) throw Error('INVALID_COST');
  return charge;
}

export function estimate({ inputTokens, outputTokens, modelIds, attempts, runs = 1 }, env = {}) {
  for (const n of [inputTokens, outputTokens, attempts, runs]) {
    if (!Number.isSafeInteger(n) || n < 1 || n > 1_000_000) throw Error('INVALID_QUANTITY');
  }
  if (attempts > 3 || !Array.isArray(modelIds) || !modelIds.length ||
      modelIds.length > 3 || new Set(modelIds).size !== modelIds.length) throw Error('INVALID_PLAN');
  const catalog = offlineCatalog(env);
  // Validate the complete model list, even if the attempt cap is shorter.
  const models = Array.from(modelIds, id => {
    const matches = catalog.filter(m => m.model === id);
    if (matches.length > 1) throw Error('AMBIGUOUS_MODEL');
    const m = matches[0];
    if (!m?.priceConfigured || m.configurationError) throw Error('UNREVIEWED_MODEL');
    return m;
  });
  const rows = Array.from({ length: attempts }, (_, i) => {
    // worldGraceService cycles the eligible list in policy order.
    const m = models[i % models.length];
    return { model: m.model, priceVersion: m.priceVersion, costMicrousd: plannedCharge(inputTokens, outputTokens, m) };
  });
  const perRunMicrousd = rows.reduce((sum, row) => sum + row.costMicrousd, 0);
  const totalMicrousd = perRunMicrousd * runs;
  if (!Number.isSafeInteger(totalMicrousd)) throw Error('INVALID_COST');
  return { mode: 'planning-only', rows, perRunMicrousd, totalMicrousd };
}

// Importing this module never reads process.env. Only an explicit invocation
// of the readiness command inspects the operator's server settings.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, ...extra] = process.argv.slice(2);
  if (command === 'readiness' && !extra.length) {
    try {
      process.stdout.write(JSON.stringify(readiness(process.env), null, 2) + '\n');
    } catch {
      process.stderr.write('Grace configuration could not be read. Check the server settings privately.\n');
      process.exitCode = 1;
    }
  } else {
    process.stderr.write('Usage: node scripts/grace-activation.mjs readiness\n');
    process.exitCode = 1;
  }
}
