import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import {dirname,resolve} from 'node:path';
await build({absWorkingDir:resolve(dirname(fileURLToPath(import.meta.url)),'..'),entryPoints:['src/world/twin-renderer.js'],outfile:'public/world/twin-renderer.js',bundle:true,format:'iife',target:['es2020'],minify:true,legalComments:'eof',logLevel:'warning'});

// Warehouse picking has independent cameras and instanced rack geometry.
// Load its renderer only after the operator opens the warehouse tab.
await build({
  absWorkingDir:resolve(dirname(fileURLToPath(import.meta.url)),'..'),
  entryPoints:['src/world/warehouse-renderer.js'], outfile:'public/world/vendor/warehouse-3d.js',
  bundle:true, format:'esm', target:['es2020'], minify:true, legalComments:'eof', logLevel:'warning'
});

// Only the standalone site rehearsal loads its 3D renderer.
await build({
  absWorkingDir:resolve(dirname(fileURLToPath(import.meta.url)),'..'),
  entryPoints:['src/world/site-rehearsal-renderer.js'], outfile:'public/world/vendor/site-rehearsal-3d.js',
  bundle:true, format:'esm', target:['es2020'], minify:true, legalComments:'eof', logLevel:'warning'
});

// Independent lazy chunk. The measurement tools also work without WebGL.
await build({
  absWorkingDir:resolve(dirname(fileURLToPath(import.meta.url)),'..'),
  entryPoints:['src/world/phone-room-renderer.js'], outfile:'public/world/vendor/phone-room-3d.js',
  bundle:true, format:'esm', target:['es2020'], minify:true, legalComments:'eof', logLevel:'warning'
});

// Loaded only on the interactive hotel room lesson.
await build({
  absWorkingDir:resolve(dirname(fileURLToPath(import.meta.url)),'..'),
  entryPoints:['src/world/room-lesson-view.js'], outfile:'public/world/vendor/room-lesson-3d.js',
  bundle:true, format:'esm', target:['es2020'], minify:true, legalComments:'eof', logLevel:'warning'
});
