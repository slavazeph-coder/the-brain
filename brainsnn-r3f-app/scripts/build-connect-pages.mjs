#!/usr/bin/env node
// Writes the XIO Connect pages (src/place/connectPages.js) into public/connect/.
// The files are committed; src/place/connectPages.test.js fails when they drift.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderConnectPages } from '../src/place/renderConnectPages.js';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
for (const page of renderConnectPages()) {
  const file = join(publicDir, page.file);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, page.html);
  console.log(`wrote public/${page.file}`);
}
