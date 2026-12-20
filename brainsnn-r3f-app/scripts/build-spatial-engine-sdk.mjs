import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { zipSync } from 'fflate';

const root = fileURLToPath(new URL('../', import.meta.url));
const result = await build({ entryPoints: [join(root, 'engine-sdk/index.mjs')], bundle: true,
  format: 'esm', platform: 'neutral', target: 'es2022', write: false, legalComments: 'inline' });
const files = { 'index.mjs': result.outputFiles[0].contents };
for (const name of ['cli.mjs', 'example.mjs', 'README.md', 'package.json']) files[name] = readFileSync(join(root, 'engine-sdk', name));
files['openapi.json'] = readFileSync(join(root, 'public/world/spatial-engine.openapi.json'));
const manifest = { schema: 'brainsnn.engine-sdk-package.v1', version: JSON.parse(new TextDecoder().decode(files['package.json'])).version, files: Object.entries(files).map(([name, bytes]) => ({
  name, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
})) };
files['manifest.json'] = new TextEncoder().encode(JSON.stringify(manifest, null, 2) + '\n');
writeFileSync(join(root, 'public/world/BrainSNN-Engine-SDK.zip'), zipSync(files, { level: 9, mtime: new Date(2020, 0, 1) }));
console.log(`Built BrainSNN Engine SDK: ${manifest.files.length} checked files.`);
