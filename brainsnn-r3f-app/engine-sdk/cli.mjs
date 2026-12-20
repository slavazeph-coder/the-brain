#!/usr/bin/env node
import { writeFile, mkdir } from 'node:fs/promises';
import { resolve, basename } from 'node:path';
import { runEngine, sampleSpatialEngineRequest, sampleOperationsCrewRequest, verifyEngineReceipt,
  sampleSiteCampaign, sampleSiteRehearsal, runSiteRehearsal, verifySiteRehearsal, spatialEngineHash, SPATIAL_ENGINE_LIMITS } from './index.mjs';

// Compact site bundles contain one request, one bounded report and the JSON wrapper.
const siteBundleBytes = SPATIAL_ENGINE_LIMITS.requestBytes + SPATIAL_ENGINE_LIMITS.responseBytes + 1024;

async function readJSON(path, limit) {
  if (!path) throw Error('A file path is required.');
  const handle = await import('node:fs/promises').then(fs => fs.open(path, 'r'));
  try {
    const size = (await handle.stat()).size;
    if (size < 1 || size > limit) throw Error(`Input must fit within ${limit} bytes.`);
    const bytes = Buffer.alloc(limit + 1); let count = 0;
    while (count <= limit) { const { bytesRead } = await handle.read(bytes, count, limit + 1 - count, null); if (!bytesRead) break; count += bytesRead; }
    if (count > limit) throw Error('The input grew beyond its byte limit.');
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, count)));
  } finally { await handle.close(); }
}
async function save(path, value, indent = 2) {
  if (!path) throw Error('An output file path is required.');
  await writeFile(path, JSON.stringify(value, null, indent) + '\n', { flag: 'wx', mode: 0o600 });
}
try {
  const [command, input, output] = process.argv.slice(2);
  if (command === 'sample') {
    await save(input, sampleSpatialEngineRequest());
    console.log('Wrote an authored engine request.');
  } else if (command === 'sample-operations') {
    await save(input, sampleOperationsCrewRequest());
    console.log('Wrote an authored Operations Crew request.');
  } else if (command === 'sample-campaign') {
    await save(input, sampleSiteCampaign());
    console.log('Wrote a dispatch campaign with a temporary pallet.');
  } else if (command === 'sample-site') {
    await save(input, sampleSiteRehearsal());
    console.log('Wrote an authored site rehearsal.');
  } else if (command === 'rehearse') {
    const scenario = await readJSON(input, SPATIAL_ENGINE_LIMITS.requestBytes);
    const report = runSiteRehearsal(scenario);
    verifySiteRehearsal(report, scenario);
    await save(output, { input: scenario, report }, 0);
    console.log(JSON.stringify({ decision: report.decision, reportSha256: report.reportSha256, simulationOnly: true }));
  } else if (command === 'verify-site') {
    const bundle = await readJSON(input, siteBundleBytes);
    if (!bundle?.input || !bundle.report || Object.keys(bundle).length !== 2)
      throw Error('Expected a site rehearsal bundle containing input and report.');
    if (output && spatialEngineHash(await readJSON(output, SPATIAL_ENGINE_LIMITS.requestBytes)) !== spatialEngineHash(bundle.input))
      throw Error('The bundled scenario differs from the supplied input.');
    console.log(JSON.stringify(verifySiteRehearsal(bundle.report, bundle.input)));
  } else if (command === 'run') {
    const request = await readJSON(input, 1024 * 1024), receipt = runEngine(request);
    verifyEngineReceipt(receipt, { request }); await save(output, receipt);
    console.log(JSON.stringify({ receiptId: receipt.receiptId, status: receipt.status, artifacts: receipt.artifacts.length, physicalValidated: false }));
  } else if (command === 'verify') {
    const receipt = await readJSON(input, 5 * 1024 * 1024), request = output ? await readJSON(output, 1024 * 1024) : undefined;
    console.log(JSON.stringify(verifyEngineReceipt(receipt, request ? { request } : {})));
  } else if (command === 'export') {
    const receipt = await readJSON(input, 5 * 1024 * 1024); verifyEngineReceipt(receipt);
    if (!output) throw Error('An unused output directory is required.');
    for (const file of receipt.artifacts) if (file.name !== basename(file.name) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/.test(file.name)) throw Error('Unsafe artifact filename.');
    const directory = resolve(output); await mkdir(directory, { recursive: false, mode: 0o700 });
    for (const file of receipt.artifacts) await writeFile(resolve(directory, file.name), file.content, { flag: 'wx', mode: 0o600 });
    await save(resolve(directory, 'engine-receipt.json'), receipt);
    console.log(`Exported ${receipt.artifacts.length} verified files.`);
  } else {
    throw Error('Usage: node cli.mjs sample|sample-operations|sample-site|sample-campaign REQUEST.json | run|rehearse REQUEST.json RESULT.json | verify|verify-site RESULT.json [REQUEST.json] | export RESULT.json NEW_DIRECTORY');
  }
} catch (error) { console.error(error.message); process.exitCode = 1; }
