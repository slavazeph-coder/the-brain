#!/usr/bin/env node
// Writes the XIO Connect pages (src/place/connectPages.js) and the packet downloads into public/connect/.
// The files are committed; src/place/connectPages.test.js fails when they drift.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderConnectDownloads, renderConnectPages } from '../src/place/renderConnectPages.js';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const files = [
  ...renderConnectPages().map((page) => ({ file: page.file, text: page.html })),
  ...renderConnectDownloads(),
];
for (const { file, text } of files) {
  const target = join(publicDir, file);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
  console.log(`wrote public/${file}`);
}
