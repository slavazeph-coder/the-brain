#!/usr/bin/env node
// Writes the XIO Connect pages (src/place/connectPages.js) and the packet downloads into public/connect/,
// and the ontology (src/place/ontology.js) into public/schemas/.
// The files are committed; src/place/connectPages.test.js and src/place/ontology.test.js fail when they drift.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderConnectDownloads, renderConnectPages, renderOntologyFile } from '../src/place/renderConnectPages.js';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const files = [
  ...renderConnectPages().map((page) => ({ file: page.file, text: page.html })),
  ...renderConnectDownloads(),
  renderOntologyFile(),
];
for (const { file, text } of files) {
  const target = join(publicDir, file);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
  console.log(`wrote public/${file}`);
}
