// Reproduce the locally served CPU geometry kernel from the exact npm lock.
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(await readFile(resolve(root, 'node_modules/jsts/package.json'), 'utf8'));
if (version !== '2.12.1') throw new Error('The reviewed spatial kernel requires JSTS 2.12.1.');
const license = await readFile(resolve(root, 'public/world/spatial-kernel-license.txt'), 'utf8');
await build({
  absWorkingDir: root,
  stdin: { contents: `
    export const SPATIAL_KERNEL_VERSION = 'jsts-2.12.1-cpu';
    export { default as GeoJSONReader } from 'jsts/org/locationtech/jts/io/GeoJSONReader.js';
    export { default as GeoJSONWriter } from 'jsts/org/locationtech/jts/io/GeoJSONWriter.js';
    export { default as IsValidOp } from 'jsts/org/locationtech/jts/operation/valid/IsValidOp.js';
    export { default as BufferOp } from 'jsts/org/locationtech/jts/operation/buffer/BufferOp.js';
    export { default as OverlayOp } from 'jsts/org/locationtech/jts/operation/overlay/OverlayOp.js';
    export { default as UnaryUnionOp } from 'jsts/org/locationtech/jts/operation/union/UnaryUnionOp.js';
    export { default as RelateOp } from 'jsts/org/locationtech/jts/operation/relate/RelateOp.js';
  `, resolveDir: root, sourcefile: 'spatial-kernel-entry.mjs' },
  outfile: 'public/world/spatial-kernel.mjs', bundle: true, format: 'esm',
  target: ['es2020'], minify: true, legalComments: 'eof', logLevel: 'warning',
  banner: { js: `/*! JSTS ${version}, selected EDL-1.0 distribution\n${license.replaceAll('*/', '* /')}*/` },
});
