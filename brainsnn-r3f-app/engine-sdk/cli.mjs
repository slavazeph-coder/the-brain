#!/usr/bin/env node
import { writeFile, mkdir } from 'node:fs/promises';
import { resolve, basename } from 'node:path';
import { runEngine, sampleSpatialEngineRequest, sampleOperationsCrewRequest, verifyEngineReceipt } from './index.mjs';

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
async function save(path, value) {
  if (!path) throw Error('An output file path is required.');
  await writeFile(path, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
}
try {
  const [command, input, output] = process.argv.slice(2);
  if (command === 'sample') {
    await save(input, sampleSpatialEngineRequest());
    console.log('Wrote an authored engine request.');
  } else if (command === 'sample-operations') {
    await save(input, sampleOperationsCrewRequest());
    console.log('Wrote an authored Operations Crew request.');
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
    throw Error('Usage: node cli.mjs sample|sample-operations REQUEST.json | run REQUEST.json RESULT.json | verify RESULT.json [REQUEST.json] | export RESULT.json NEW_DIRECTORY');
  }
} catch (error) { console.error(error.message); process.exitCode = 1; }
