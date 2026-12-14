import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
// Loaded exclusively on the Object Studio page. Include the upstream MIT notices
// with the bundle even when the installed JS distribution omits them.
await build({
  absWorkingDir: root, entryPoints: ['src/world/object-studio.js', 'src/world/object-worker.js'],
  outdir: 'public/world/vendor',
  format: 'iife', target: 'es2022', bundle: true, minify: true, legalComments: 'eof',
  footer: {js: ['cannon-es', 'three'].map(pkg =>
    '/*!\n' + readFileSync(root + 'node_modules/' + pkg + '/LICENSE', 'utf8').replaceAll('*/', '* /') + '\n*/').join('\n')},
});
