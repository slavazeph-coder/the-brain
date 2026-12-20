#!/usr/bin/env node
import { writeFile, mkdir } from 'node:fs/promises';
import { resolve, basename } from 'node:path';
import { runEngine, sampleSpatialEngineRequest, sampleOperationsCrewRequest, verifyEngineReceipt,
  samplePhoneRoom, solvePhoneRoom, verifyPhoneRoom, restorePhoneRoomInput, exportPhoneRoomBlender, exportPhoneRoomScene,
  sampleSiteCampaign, sampleSiteRehearsal, runSiteRehearsal, verifySiteRehearsal, spatialEngineHash, SPATIAL_ENGINE_LIMITS } from './index.mjs';

// Compact site and phone bundles contain one request, one bounded report and the JSON wrapper.
const bundleBytes = SPATIAL_ENGINE_LIMITS.requestBytes + SPATIAL_ENGINE_LIMITS.responseBytes + 1024;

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

async function readPhoneBundle(path, original) {
  const bundle = await readJSON(path, bundleBytes);
  if (!bundle?.input || !bundle.report || Object.keys(bundle).some(k=>!['input','report','editor'].includes(k)))
    throw Error('Expected a phone room bundle containing input and report.');
  restorePhoneRoomInput(bundle.input,bundle.editor);
  if (original && spatialEngineHash(await readJSON(original, SPATIAL_ENGINE_LIMITS.requestBytes)) !== spatialEngineHash(bundle.input))
    throw Error('The bundled room differs from the supplied input.');
  return { ...bundle, verification: verifyPhoneRoom(bundle.report, bundle.input) };
}

async function exportPhone(path, output) {
  if (!output) throw Error('An unused output directory is required.');
  const { input, report } = await readPhoneBundle(path);
  // Construct both exports before creating a destination. Only the SDK's
  // serializer may emit Python. No program is accepted from the bundle.
  const script = exportPhoneRoomBlender(report);
  const scene = exportPhoneRoomScene(report);
  const directory = resolve(output);
  await mkdir(directory, { recursive: false, mode: 0o700 });
  await writeFile(resolve(directory, 'room.py'), script, { flag: 'wx', mode: 0o600 });
  await save(resolve(directory, 'world.json'), report.world);
  await save(resolve(directory, 'scene.json'), scene);
  // Keep the original usable by solve-phone even at the exact byte limit.
  await writeFile(resolve(directory, 'input.json'), JSON.stringify(input), { flag: 'wx', mode: 0o600 });
  await save(resolve(directory, 'receipt.json'), report, 0);
  console.log('Exported a Blender script, editable scene, unreviewed World, input and receipt.');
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
  } else if (command === 'sample-phone') {
    await save(input, samplePhoneRoom());
    console.log('Wrote an authored phone room example with marked views.');
  } else if (command === 'solve-phone') {
    const marks = await readJSON(input, SPATIAL_ENGINE_LIMITS.requestBytes);
    const report = solvePhoneRoom(marks);
    verifyPhoneRoom(report, marks);
    await save(output, { input: marks, report }, 0);
    console.log(JSON.stringify({ reportSha256: report.reportSha256, cameras: report.cameras.length,
      areaM2: report.areaM2, warnings: report.warnings, physicalValidated: report.physicalValidated }));
  } else if (command === 'verify-phone') {
    console.log(JSON.stringify((await readPhoneBundle(input, output)).verification));
  } else if (command === 'export-phone') {
    await exportPhone(input, output);
  } else if (command === 'rehearse') {
    const scenario = await readJSON(input, SPATIAL_ENGINE_LIMITS.requestBytes);
    const report = runSiteRehearsal(scenario);
    verifySiteRehearsal(report, scenario);
    await save(output, { input: scenario, report }, 0);
    console.log(JSON.stringify({ decision: report.decision, reportSha256: report.reportSha256, simulationOnly: true }));
  } else if (command === 'verify-site') {
    const bundle = await readJSON(input, bundleBytes);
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
    throw Error('Usage: node cli.mjs sample|sample-operations|sample-site|sample-campaign|sample-phone REQUEST.json | run|rehearse|solve-phone REQUEST.json RESULT.json | verify|verify-site|verify-phone RESULT.json [REQUEST.json] | export|export-phone RESULT.json NEW_DIRECTORY');
  }
} catch (error) { console.error(error.message); process.exitCode = 1; }
