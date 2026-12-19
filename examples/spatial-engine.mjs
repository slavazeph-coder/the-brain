#!/usr/bin/env node
/**
 * Node 22.6+ local example. No credentials or server are required.
 * Runs an authored training floor through the shared engine and verifies each
 * exported artifact's bytes. Use --receipt to print the complete JSON receipt.
 */
import { createHash } from 'node:crypto';
import {
  runSpatialEngine, sampleSpatialEngineRequest, spatialEngineCapabilities, verifySpatialEngineReceipt,
} from '../brainsnn-r3f-app/public/world/spatial-engine.mjs';

const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== '--receipt')) {
  console.error('Usage: node examples/spatial-engine.mjs [--receipt]');
  process.exitCode = 2;
} else {
  try {
    const request = sampleSpatialEngineRequest();
    const result = runSpatialEngine(request);
    verifySpatialEngineReceipt(result, { request });
    for (const artifact of result.artifacts) {
      const bytes = Buffer.from(artifact.content, 'utf8');
      if (artifact.bytes !== bytes.length || artifact.sha256 !== createHash('sha256').update(bytes).digest('hex')) {
        throw new Error(`Artifact integrity check failed: ${artifact.name}`);
      }
    }
    if (args[0] === '--receipt') console.log(JSON.stringify(result, null, 2));
    else console.log(JSON.stringify({
      example: 'Authored training floor; no real capture or robot trial.',
      engine: spatialEngineCapabilities().engine,
      receiptId: result.receiptId,
      status: result.status,
      inputSha256: result.inputSha256,
      requestSha256: result.requestSha256,
      artifacts: result.artifacts.map(({ name, bytes, sha256, mediaType }) => ({ name, bytes, sha256, mediaType })),
      qualification: result.qualification,
    }, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
